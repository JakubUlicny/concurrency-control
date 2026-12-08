"""Looking into the machines (probe.py), with SSH replaced: nothing here logs in anywhere."""
import pytest

import configmap
import control
import probe
import web

# ps -A -ww -o pid= -o args= on a Linux machine with our own session (4242's parent, 4100),
# a pipeline's session, someone logged in, and a crc VM
LINUX_PS = """self 4100
    1 /usr/lib/systemd/systemd --switched-root --system
    2 [kthreadd]
  812 sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups
 4099 sshd: ci [priv]
 4100 sshd: ci@notty
 4242 sh -c echo "self $PPID"; ps -A -ww -o pid= -o args=
 3001 sshd-session: ci@notty
 3002 bash -s
 2500 sshd: jakub@pts/0
 2600 /usr/libexec/qemu-kvm -name guest=crc,debug-threads=on
 2700 /home/ci/.crc/bin/crc daemon --watchdog
"""
MAC_IDLE = """self 501
  501 sshd: ci@notty
  502 zsh -c echo "self $PPID"
  600 /Applications/Podman Desktop.app/Contents/MacOS/Podman Desktop
  700 /usr/local/bin/crc daemon --watchdog
"""
WINDOWS_OUT = "\r\n".join([
    "self 50122",
    "proc 4 System",
    "proc 1888 sshd",
    "proc 2020 vmwp",
    "proc 2100 vmmemWSL",
    "proc 2200 explorer",
    "conn 50122",
    "conn 50300",
    "",
])


@pytest.fixture(autouse=True)
def fresh():
    probe._results.clear()


@pytest.fixture
def remote(monkeypatch):
    """What each machine answers; an Exception is raised instead, as when SSH fails."""
    answers, commands = {}, []

    def run_remote(machine, command):
        commands.append((machine, command))
        answer = answers[machine]
        if isinstance(answer, Exception):
            raise answer
        return answer
    monkeypatch.setattr(probe, "run_remote", run_remote)
    return answers, commands


def test_linux_pipeline_sessions_and_vms_are_found():
    sessions, vms = probe.parse_unix(LINUX_PS)
    # our own session and the interactive login don't count; crc's daemon isn't a VM
    assert sessions == 1
    assert vms == ["qemu-kvm"]


def test_an_idle_mac_is_free():
    assert probe.parse_unix(MAC_IDLE) == (0, [])


def test_sessions_are_unknown_when_our_own_doesnt_show():
    # e.g. an sshd that doesn't set its process title: then the others wouldn't show either
    assert probe.parse_unix("self 77\n  77 /usr/sbin/sshd -R\n 900 /opt/homebrew/bin/vfkit --cpus 4\n") == (None, ["vfkit"])


def test_windows_connections_and_vms_are_found():
    assert probe.parse_windows(WINDOWS_OUT) == (1, ["vmmemWSL", "vmwp"])
    assert probe.parse_windows("self 1\r\nproc 2 explorer\r\n") == (None, [])


@pytest.mark.parametrize("name,windows", [
    ("secret-windows-1-brno", True), ("secret-win10-podman-desktop", True), ("windows-azure", True),
    ("secret-mac-7-brno", False), ("secret-rhel-1-brno", False), ("darwin-box", False),
])
def test_windows_machines_are_told_by_name(name, windows):
    assert probe.is_windows(name) is windows


def test_the_process_list_can_be_changed(monkeypatch):
    monkeypatch.setattr(probe, "PROBE_PROCESSES", ["podman desktop", "qemu-*"])
    assert probe.parse_unix("self 1\n 1 sshd: ci@notty\n 5 qemu-img info x\n")[1] == ["qemu-img"]


def test_check_keeps_its_result_and_says_why(remote):
    answers, commands = remote
    answers["secret-rhel-1-brno"] = LINUX_PS
    answers["secret-windows-1-brno"] = WINDOWS_OUT
    rhel = probe.check("secret-rhel-1-brno")
    assert rhel["in_use"] is True and rhel["why"] == "1 pipeline SSH session; running: qemu-kvm"
    assert probe.last("secret-rhel-1-brno") == rhel
    probe.check("secret-windows-1-brno")
    assert commands[0][1] == probe.UNIX_SCRIPT
    assert commands[1][1].startswith("powershell -NoProfile -NonInteractive -EncodedCommand ")


def test_a_machine_that_cant_be_checked_is_unknown(remote):
    answers, _ = remote
    answers["secret-mac-2-brno"] = TimeoutError("timed out")
    result = probe.check("secret-mac-2-brno")
    assert result["in_use"] is None and "timed out" in result["error"]


def test_no_credentials_is_reported(monkeypatch, tmp_path):
    monkeypatch.setattr(probe, "MOUNT_DIR", str(tmp_path))
    result = probe.check("secret-mac-2-brno")
    assert result["in_use"] is None and "no host, username, id_rsa mounted" in result["error"]


def test_hold_reason_checks_now_and_holds_only_on_evidence(remote, monkeypatch):
    answers, commands = remote
    answers.update({"mac-free": MAC_IDLE, "mac-vm": "self 1\n 1 sshd: ci@notty\n 9 /usr/local/bin/krunkit\n",
                    "mac-gone": OSError("no route to host")})
    assert probe.hold_reason(["mac-free", "mac-vm"]) == "machine mac-vm looks in use (running: krunkit)"
    assert probe.hold_reason(["mac-free", "mac-gone"]) is None  # can't tell: the run goes ahead
    monkeypatch.setattr(probe, "PROBE_HOLD", False)
    commands.clear()
    assert probe.hold_reason(["mac-vm"]) is None and commands == []


# ------------------------------------------------------------- controller

@pytest.fixture
def controller(monkeypatch):
    """monitor_pending_run() with one pending run on mac-1 (+ mac-2 for its task), both free."""
    done = []
    monkeypatch.setattr(control, "get_pending_runs", lambda: ["run-p"])
    monkeypatch.setattr(control, "get_run_lable", lambda run, label: {"machine": "mac-1", "task-machine": "mac-2"}[label])
    monkeypatch.setattr(control, "LABEL_MACHINE_PR", "machine")
    monkeypatch.setattr(control, "LAEBL_MACHINE_TASK", "task-machine")
    monkeypatch.setattr(control, "get_machine_status", lambda m: "free")
    monkeypatch.setattr(control, "change_machine_status", lambda m, s: done.append(("status", m, s)))
    monkeypatch.setattr(control, "start_pending_run", lambda run: done.append(("start", run)))
    monkeypatch.setattr(control.inform, "set_inform_message", lambda m, run: None)
    monkeypatch.setattr(control.configmap, "append_wait_finish_run", lambda pair: None)
    monkeypatch.setattr(control.configmap, "append_wait_task", lambda pair: None)
    return done


def test_the_controller_holds_a_run_while_its_machine_looks_in_use(controller, monkeypatch):
    asked = []
    monkeypatch.setattr(probe, "hold_reason", lambda ms: asked.append(ms) or "machine mac-2 looks in use (running: vfkit)")
    control.monitor_pending_run()
    assert asked == [["mac-1", "mac-2"]]
    assert controller == []  # nothing set busy, nothing started


def test_the_controller_starts_a_run_when_its_machines_are_free(controller, monkeypatch):
    monkeypatch.setattr(probe, "hold_reason", lambda ms: None)
    control.monitor_pending_run()
    assert ("start", "run-p") in controller and ("status", "mac-1", "busy") in controller


# -------------------------------------------------------------- dashboard

def test_status_shows_the_checks_and_why_a_run_waits(remote, monkeypatch):
    web._status_cache.update(at=0.0, data=None, prs=None)
    answers, _ = remote
    answers.update({"mac-1": MAC_IDLE, "mac-3": "self 1\n 1 sshd: ci@notty\n 2 sshd: ci@notty\n"})
    probe.check_all(["mac-1", "mac-3"])
    monkeypatch.setattr(configmap, "get_all_machine_statuses", lambda: {"mac-1": "free", "mac-3": "free"})
    monkeypatch.setattr(configmap, "get_wait_finish_runs", lambda: [])
    monkeypatch.setattr(configmap, "get_wait_finish_task", lambda: [])
    monkeypatch.setattr(web, "get_pipelineruns", lambda: {"run-b": {
        "name": "run-b", "created": "2026-12-04T01:30:00Z", "spec_status": "PipelineRunPending",
        "labels": {"machine": "mac-1", "task-machine": "mac-3"}, "start": None, "reason": None}})
    body = web.app.test_client().get("/api/status").json
    checks = {m["name"]: m["check"] for m in body["machines"]}
    assert checks["mac-1"]["in_use"] is False
    assert checks["mac-3"]["why"] == "1 pipeline SSH session"
    assert body["pending"][0]["held"] == "mac-3 looks in use: 1 pipeline SSH session"
    assert body["checks"]["hold"] is True
