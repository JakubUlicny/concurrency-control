import json
import os
import re
import shlex
import threading
import time
from datetime import date, datetime, timezone

from flask import Flask, jsonify, request, send_from_directory

import configmap
import log
import probe
import runcmd
import schedule

# the dashboard, built from frontend/ (make frontend, or the image's build stage):
# index.html at /, its assets under /static/
WEB_DIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web_dist")
app = Flask(__name__, static_folder=WEB_DIST, static_url_path="/static")

NAMESPACE = os.environ.get("NAMESPACE", "")
LABEL_MACHINE_PR = os.environ.get("LABEL_MACHINE_PR")
LAEBL_MACHINE_TASK = os.environ.get("LAEBL_MACHINE_TASK")
LABEL_TASK = os.environ.get("LABEL_TASK", "")

# Every status request costs several `oc` calls, so share one result between
# viewers for a few seconds instead of hitting the cluster once per browser tab.
STATUS_CACHE_SECONDS = 5
_status_cache = {"at": 0.0, "data": None, "prs": None}
_status_lock = threading.Lock()

# a PipelineRun's name, as Kubernetes allows it; checked before it goes into an oc command
RUN_NAME_RE = re.compile(r"^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$")
# why finished runs failed doesn't change, so it's asked for once per run
_failures = {}
FAILURE_CACHE_SIZE = 500
MESSAGE_LIMIT = 600

LOG_FILES = {
    "INFO": os.path.join(log.LOG_FOLDER, "info.log"),
    "WARNING": os.path.join(log.LOG_FOLDER, "warning.log"),
    "ERROR": os.path.join(log.LOG_FOLDER, "error.log"),
}
LOG_LINE = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}) - ([A-Z]+) - (.*)$")


# ----------------------------------------------------------------- logs

def tail_lines(path, n, block=8192):
    """Last n lines of a file, read from the end (warning/error logs are never rotated)."""
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            pos = f.tell()
            data = b""
            while pos > 0 and data.count(b"\n") <= n:
                step = min(block, pos)
                pos -= step
                f.seek(pos)
                data = f.read(step) + data
    except FileNotFoundError:
        return None
    return data.decode("utf-8", "replace").splitlines()[-n:]


def parse_log_lines(lines, default_level):
    """Group raw lines into entries; lines without a timestamp continue the previous entry."""
    entries = []
    for line in lines:
        m = LOG_LINE.match(line)
        if m:
            entries.append({"time": m.group(1), "level": m.group(2), "lines": [m.group(3)]})
        elif entries:
            entries[-1]["lines"].append(line)
        else:
            # first line of the tail landed mid-entry
            entries.append({"time": "", "level": default_level, "lines": [line]})
    for e in entries:
        e["message"] = "\n".join(e.pop("lines")).strip("\n")
    return entries


def read_logs(limit=300):
    entries, missing = [], []
    for level, path in LOG_FILES.items():
        lines = tail_lines(path, limit * 2)
        if lines is None:
            missing.append(level)
            continue
        entries.extend(parse_log_lines(lines, level))
    # asctime strings sort chronologically; sort is stable so file order wins on ties
    entries.sort(key=lambda e: e["time"])
    return entries[-limit:], missing


def get_log_contents():
    try:
        with open(log.INFO_LOG_FILE, "r") as f:
            return "".join(f.readlines()[-100:])
    except FileNotFoundError:
        return "Log file not found."


# --------------------------------------------------------------- status

def get_pipelineruns():
    """name -> summary of every PipelineRun in the namespace, slimmed by jq."""
    cmd = (
        "oc get pipelinerun -o json | jq -c '[.items[] | {"
        "name: .metadata.name, created: .metadata.creationTimestamp, "
        "spec_status: (.spec.status // null), labels: (.metadata.labels // {}), "
        "start: (.status.startTime // null), end: (.status.completionTime // null), "
        "cond_status: ((.status.conditions // [])[0].status // null), "
        "reason: ((.status.conditions // [])[0].reason // null), "
        "message: ((.status.conditions // [])[0].message // null)}]'"
    )
    code, out, _ = runcmd.run_cmd(cmd)
    if code != 0:
        return None
    try:
        return {r["name"]: r for r in json.loads(out)}
    except (ValueError, TypeError, KeyError):
        return None


def read_wait_list(getter):
    # `oc ... | jq` exits 0 with empty output when oc fails, which makes
    # configmap's literal_eval raise; treat that as "couldn't read".
    try:
        return getter()
    except (SyntaxError, ValueError):
        return None


def missing_settings():
    """Environment variables the dashboard can't work without, by name."""
    needed = {
        "MACHINE_CM": configmap.MACHINE_STATUS_CM,
        "PIPELINE_CM": configmap.PIPELINE_CM,
        "LABEL_MACHINE_PR": LABEL_MACHINE_PR,
    }
    return [name for name, value in needed.items() if not value]


def machine_labels():
    return [label for label in (LABEL_MACHINE_PR, LAEBL_MACHINE_TASK) if label]


def build_status(prs):
    """The controller's state; prs is get_pipelineruns()' result (None when it failed)."""
    errors = []
    unset = missing_settings()
    if unset:
        errors.append("Not set: {}. Start web.py with these environment variables "
                      "(the same values as the controller's deployment).".format(", ".join(unset)))

    # without the configmap name, `oc get cm None` would only log a confusing error
    machines = configmap.get_all_machine_statuses() if configmap.MACHINE_STATUS_CM else {}
    if not machines and configmap.MACHINE_STATUS_CM:
        errors.append("Couldn't read machine statuses from configmap {}".format(configmap.MACHINE_STATUS_CM))

    if configmap.PIPELINE_CM:
        wait_runs = read_wait_list(configmap.get_wait_finish_runs)
        wait_tasks = read_wait_list(configmap.get_wait_finish_task)
        if wait_runs is None or wait_tasks is None:
            errors.append("Couldn't read running pipelines from configmap {}".format(configmap.PIPELINE_CM))
    else:
        wait_runs = wait_tasks = []

    if prs is None:
        errors.append("Couldn't list PipelineRuns, so start times and the queue are missing")
        prs = {}

    # Join both wait lists by run: a run holds its pipeline machine until it
    # finishes, and an optional second machine until LABEL_TASK finishes.
    runs, holders = {}, {}
    for key, pairs in (("run", wait_runs or []), ("task", wait_tasks or [])):
        for run, machine in pairs:
            pr = prs.get(run, {})
            entry = runs.setdefault(run, {
                "name": run, "machines": [], "start": pr.get("start"), "reason": pr.get("reason"),
            })
            entry["machines"].append({"name": machine, "until": key})
            holders[machine] = {"run": run, "until": key, "start": pr.get("start")}

    pending = []
    for pr in prs.values():
        if pr.get("spec_status") != "PipelineRunPending":
            continue
        wanted = schedule.run_machines(pr, machine_labels())
        pending.append({
            "name": pr["name"],
            "created": pr.get("created"),
            "machines": [{"name": m, "status": machines.get(m)} for m in wanted],
            "held": hold_reason(wanted, machines),
        })
    pending.sort(key=lambda p: p["created"] or "")

    return {
        "namespace": NAMESPACE,
        "task_label": LABEL_TASK,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "machines": [
            {"name": name, "status": status, "held_by": holders.get(name), "check": probe.last(name)}
            for name, status in sorted(machines.items())
        ],
        # whether the machines are looked into over SSH, and whether that holds runs (probe.py)
        "checks": {"on": probe.running, "interval": probe.PROBE_INTERVAL, "hold": probe.PROBE_HOLD},
        "runs": sorted(runs.values(), key=lambda r: r["start"] or ""),
        "pending": pending,
        "errors": errors,
    }


def hold_reason(wanted, statuses):
    """Why the controller holds a pending run although the configmap has its machines free:
    the last check found one of them in use (probe.hold_reason, as the controller asks it)."""
    if not probe.PROBE_HOLD or not wanted or any(statuses.get(m) != "free" for m in wanted):
        return None
    for m in wanted:
        result = probe.last(m)
        if result and result["in_use"]:
            return "{} looks in use: {}".format(m, result["why"])
    return None


def cached_state():
    """(status, PipelineRuns), shared between viewers for STATUS_CACHE_SECONDS."""
    with _status_lock:
        now = time.monotonic()
        if _status_cache["data"] is None or now - _status_cache["at"] > STATUS_CACHE_SECONDS:
            prs = get_pipelineruns()
            _status_cache.update(data=build_status(prs), prs=prs, at=now)
        return _status_cache["data"], _status_cache["prs"]


def cached_status():
    return cached_state()[0]


# ------------------------------------------------------------- failures

def get_failed_tasks(run):
    """The run's TaskRuns that failed: [{task, reason, message}], or None when oc failed.
    run must already be a checked PipelineRun name."""
    cmd = (
        "oc get taskrun -l tekton.dev/pipelineRun={} -o json | jq -c '[.items[] | {{"
        "task: (.metadata.labels[\"tekton.dev/pipelineTask\"] // .metadata.name), "
        "start: (.status.startTime // null), "
        "status: ((.status.conditions // [])[0].status // null), "
        "reason: ((.status.conditions // [])[0].reason // null), "
        "message: ((.status.conditions // [])[0].message // null)}}]'"
    ).format(shlex.quote(run))
    code, out, _ = runcmd.run_cmd(cmd)
    if code != 0:
        return None
    try:
        tasks = json.loads(out)
    except ValueError:  # oc failed: jq read nothing
        return None
    failed = [t for t in tasks if t.get("status") == "False"]
    failed.sort(key=lambda t: t.get("start") or "")
    return [{"task": t["task"], "reason": t.get("reason"), "message": shorten(t.get("message"))} for t in failed]


def shorten(text, limit=MESSAGE_LIMIT):
    if not text or len(text) <= limit:
        return text
    return text[:limit].rstrip() + "…"


def run_failure(name, pr):
    """Why a run didn't succeed: the run's own message and its failed tasks."""
    if name in _failures:
        return _failures[name]
    tasks = get_failed_tasks(name)
    body = {"run": name, "result": schedule.run_result(pr), "reason": pr.get("reason"),
            "message": shorten(pr.get("message")), "tasks": tasks or [],
            "error": None if tasks is not None else "Couldn't list the run's TaskRuns"}
    finished = pr.get("end") is not None
    if finished and tasks is not None:
        if len(_failures) >= FAILURE_CACHE_SIZE:
            _failures.pop(next(iter(_failures)))
        _failures[name] = body
    return body


# --------------------------------------------------------------- routes

@app.route("/")
def index():
    if not os.path.exists(os.path.join(WEB_DIST, "index.html")):
        return ("The dashboard isn't built: run `make frontend` (the API is at /api/status).\n",
                503, {"Content-Type": "text/plain; charset=utf-8"})
    # no-cache: a new build's index.html points at new asset names
    return send_from_directory(WEB_DIST, "index.html", max_age=0)


@app.route("/api/status")
def api_status():
    return jsonify(cached_status())


@app.route("/api/logs")
def api_logs():
    limit = min(max(request.args.get("limit", 300, type=int), 1), 2000)
    entries, missing = read_logs(limit)
    return jsonify(entries=entries, missing=missing)


@app.route("/api/schedule")
def api_schedule():
    """The current night; ?night=YYYY-MM-DD (the evening's date) for an earlier one."""
    night = None
    if request.args.get("night"):
        try:
            night = date.fromisoformat(request.args["night"])
        except ValueError:
            return jsonify(error="night must be a date like 2026-12-06"), 400
    status, prs = cached_state()
    now = datetime.now(timezone.utc)
    if night and night > schedule.night_of(now):
        return jsonify(error="that night hasn't happened yet"), 400
    return jsonify(schedule.overview(status, prs, machine_labels(), now, night))


@app.route("/api/runs/<name>/failure")
def api_run_failure(name):
    if not RUN_NAME_RE.match(name) or len(name) > 253:
        return jsonify(error="not a PipelineRun name"), 400
    _, prs = cached_state()
    pr = (prs or {}).get(name)
    if pr is None:
        return jsonify(error="no PipelineRun {} in the namespace".format(name)), 404
    return jsonify(run_failure(name, pr))


@app.route("/log")
def log_data():
    return jsonify(log=get_log_contents())


if __name__ == "__main__":
    for name in missing_settings():
        print("warning: {} isn't set, the dashboard can't read the cluster without it".format(name))
    app.run(host="0.0.0.0", port=8080)
