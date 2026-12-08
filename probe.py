"""Looks into the machines over SSH to see whether they're really free.

MACHINE_CM only says what the controller thinks: a run that didn't go through the
controller, or a test VM left over from a crashed run, doesn't show there. So every
PROBE_INTERVAL seconds the controller logs in to each machine (with the same mounted
credentials inform.py uses) and runs read-only commands that look for:
  - test VMs: processes matching PROBE_PROCESSES (vfkit, krunkit, qemu, Hyper-V's
    vmwp, WSL's vmmemWSL, podman's gvproxy, ...);
  - pipeline SSH sessions: other non-interactive SSH sessions, which is how the
    pipelines' tasks run their commands on the machine. On Linux and macOS these are
    told apart from people's interactive logins by sshd's process title
    ("sshd: user@notty"); Windows can't tell them apart, so there it's every other
    SSH connection.

The dashboard shows what was found next to the configmap's status. Before starting a
pending run, the controller checks its machines once more and holds the run while one
of them looks in use (PROBE_HOLD=0 turns holding off; the results are still shown).
A machine that can't be checked (no credentials, no answer) never holds a run.
"""
import base64
import fnmatch
import io
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from log import logger

MOUNT_DIR = "/opt"
PROBE_INTERVAL = int(os.environ.get("PROBE_INTERVAL", "300") or 0)  # seconds; 0: no background checks
PROBE_HOLD = os.environ.get("PROBE_HOLD", "1") != "0"
DEFAULT_PROCESSES = "vfkit,krunkit,qemu-system-*,qemu-kvm,hyperkit,gvproxy,vmwp,vmmemWSL"
PROBE_PROCESSES = [p.strip().lower() for p in os.environ.get("PROBE_PROCESSES", DEFAULT_PROCESSES).split(",") if p.strip()]
CONNECT_TIMEOUT = 10
COMMAND_TIMEOUT = 30
WORKERS = 8

# Linux and macOS: our own session's sshd is the shell's parent, so it can be left out
UNIX_SCRIPT = 'echo "self $PPID"; ps -A -ww -o pid= -o args='
# Windows: through -EncodedCommand, so it reads the same from cmd.exe, PowerShell or Git Bash.
# Our own connection is the one from the client port in SSH_CLIENT ("ip port server-port").
WINDOWS_SCRIPT = r"""
$ErrorActionPreference = 'SilentlyContinue'
$c = $env:SSH_CLIENT -split ' '
"self " + $c[1]
Get-Process | ForEach-Object { "proc " + $_.Id + " " + $_.ProcessName }
Get-NetTCPConnection -State Established -LocalPort $c[2] | ForEach-Object { "conn " + $_.RemotePort }
"""
SSHD_SESSION = re.compile(r"^sshd(?:-session)?: \S+@notty")

_results = {}  # machine -> its last check
_results_lock = threading.Lock()
_machine_locks = {}  # one check at a time per machine: a second one would count as a session
running = False  # whether this process checks the machines (the controller does; web.py alone doesn't)


def is_windows(machine):
    """The controller's machines say so in their name: secret-windows-1-brno, secret-win10-..."""
    return re.search(r"(^|[-_])win", machine.lower()) is not None


def windows_command():
    encoded = base64.b64encode(WINDOWS_SCRIPT.encode("utf-16-le")).decode()
    return "powershell -NoProfile -NonInteractive -EncodedCommand " + encoded


def vm_matches(name):
    name = name.lower()
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in PROBE_PROCESSES)


def parse_unix(out):
    """(other pipeline SSH sessions or None when they can't be told, [test VM processes])."""
    self_pid, sessions, vms, own_seen = None, 0, set(), False
    lines = out.splitlines()
    for line in lines:
        if line.startswith("self "):
            self_pid = line.split()[1] if len(line.split()) > 1 else None
    for line in lines:
        parts = line.strip().split(None, 1)
        if len(parts) != 2 or not parts[0].isdigit():
            continue
        pid, args = parts
        if SSHD_SESSION.match(args):
            if pid == self_pid:
                own_seen = True
            else:
                sessions += 1
            continue
        program = os.path.basename(args.split()[0])
        if vm_matches(program):
            vms.add(program)
    # when our own session doesn't show the way we expect, the others wouldn't either
    return (sessions if own_seen else None), sorted(vms)


def parse_windows(out):
    self_port, ports, vms = None, [], set()
    for line in out.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2 and parts[0] == "self":
            self_port = parts[1]
        elif len(parts) >= 3 and parts[0] == "proc" and vm_matches(parts[2]):
            vms.add(parts[2])
        elif len(parts) >= 2 and parts[0] == "conn":
            ports.append(parts[1])
    if not self_port or self_port not in ports:
        return None, sorted(vms)
    return len(ports) - 1, sorted(vms)


def verdict(machine, sessions, vms, error=None):
    """A check's result. in_use is True or False, or None when it couldn't be told."""
    why = []
    if sessions:
        why.append("{} pipeline SSH session{}".format(sessions, "" if sessions == 1 else "s"))
    if vms:
        why.append("running: " + ", ".join(vms))
    if error:
        in_use = None
    elif why:
        in_use = True
    else:
        in_use = None if sessions is None else False
    return {
        "machine": machine,
        "checked_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "in_use": in_use,
        "sessions": sessions,
        "vms": vms,
        "why": "; ".join(why) or None,
        "error": error,
    }


# ------------------------------------------------------------------ SSH

def credentials(machine):
    """(host, user, private key file) from the secret mounted at /opt/<machine>, as inform.py reads it."""
    mount = os.path.join(MOUNT_DIR, machine)
    paths = {key: os.path.join(mount, key) for key in ("host", "username", "id_rsa")}
    missing = [key for key, path in paths.items() if not os.path.isfile(path)]
    if missing:
        raise RuntimeError("no {} mounted at {}".format(", ".join(missing), mount))
    with open(paths["host"]) as f:
        host = f.read().strip()
    with open(paths["username"]) as f:
        user = f.read().strip()
    return host, user, paths["id_rsa"]


def load_key(path):
    import paramiko
    with open(path) as f:
        text = f.read()
    for cls in (paramiko.Ed25519Key, paramiko.ECDSAKey, paramiko.RSAKey):
        try:
            return cls(file_obj=io.StringIO(text))
        except (paramiko.SSHException, ValueError):
            continue
    raise RuntimeError("the private key isn't one paramiko reads")


def run_remote(machine, command):
    """Logs in and runs one command; returns its output. Tests replace this."""
    import paramiko
    host, user, keypath = credentials(machine)
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())  # like inform.py
    try:
        client.connect(host, username=user, pkey=load_key(keypath), timeout=CONNECT_TIMEOUT,
                       banner_timeout=CONNECT_TIMEOUT, auth_timeout=CONNECT_TIMEOUT,
                       allow_agent=False, look_for_keys=False)
        _, stdout, _ = client.exec_command(command, timeout=COMMAND_TIMEOUT)
        out = stdout.read().decode(errors="replace")
        code = stdout.channel.recv_exit_status()
        if code != 0 and not out.strip():
            raise RuntimeError("the check exited with code {}".format(code))
        return out
    finally:
        client.close()


# ---------------------------------------------------------------- checks

def check(machine):
    """Looks into one machine now; the result is also kept for last()."""
    with _results_lock:
        lock = _machine_locks.setdefault(machine, threading.Lock())
    with lock:
        windows = is_windows(machine)
        try:
            out = run_remote(machine, windows_command() if windows else UNIX_SCRIPT)
            sessions, vms = (parse_windows if windows else parse_unix)(out)
            result = verdict(machine, sessions, vms)
        except Exception as e:  # no credentials, no answer, refused key, timeout
            result = verdict(machine, None, [], error="couldn't check: {}".format(e))
    with _results_lock:
        _results[machine] = result
    return result


def check_all(machines):
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        return list(pool.map(check, machines))


def last(machine):
    """The machine's latest check, or None when it hasn't been checked."""
    with _results_lock:
        return _results.get(machine)


def hold_reason(machines):
    """Why a run on these machines should wait (one of them looks in use), or None to go
    ahead. The machines are checked now, not from the last round."""
    if not PROBE_HOLD:
        return None
    for machine in machines:
        result = check(machine)
        if result["in_use"]:
            return "machine {} looks in use ({})".format(machine, result["why"])
        if result["error"]:
            logger.warning("{}: {}, starting the run anyway".format(machine, result["error"]))
    return None


def start_background(list_machines, interval=PROBE_INTERVAL):
    """Checks every machine list_machines() names, every interval seconds, in a daemon thread."""
    global running
    running = True
    def loop():
        while True:
            try:
                results = check_all(list_machines())
                busy = [r["machine"] for r in results if r["in_use"]]
                logger.info("checked {} machines, in use: {}".format(len(results), ", ".join(busy) or "none"))
            except Exception as e:
                logger.error("machine checks failed: {}".format(e))
            time.sleep(interval)
    thread = threading.Thread(target=loop, name="machine-checks", daemon=True)
    thread.start()
    return thread
