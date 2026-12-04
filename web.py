import json
import os
import re
import threading
import time
from datetime import datetime, timezone

from flask import Flask, jsonify, render_template, request

import configmap
import log
import runcmd
import schedule

app = Flask(__name__)

NAMESPACE = os.environ.get("NAMESPACE", "")
LABEL_MACHINE_PR = os.environ.get("LABEL_MACHINE_PR")
LAEBL_MACHINE_TASK = os.environ.get("LAEBL_MACHINE_TASK")
LABEL_TASK = os.environ.get("LABEL_TASK", "")

# Every status request costs several `oc` calls, so share one result between
# viewers for a few seconds instead of hitting the cluster once per browser tab.
STATUS_CACHE_SECONDS = 5
_status_cache = {"at": 0.0, "data": None}
_status_lock = threading.Lock()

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
        "start: (.status.startTime // null), "
        "reason: ((.status.conditions // [])[0].reason // null)}]'"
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


def build_status():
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

    prs = get_pipelineruns()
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
        wanted = [pr["labels"].get(label) for label in (LABEL_MACHINE_PR, LAEBL_MACHINE_TASK) if label]
        wanted = [m for m in wanted if m]
        pending.append({
            "name": pr["name"],
            "created": pr.get("created"),
            "machines": [{"name": m, "status": machines.get(m)} for m in wanted],
        })
    pending.sort(key=lambda p: p["created"] or "")

    return {
        "namespace": NAMESPACE,
        "task_label": LABEL_TASK,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "machines": [
            {"name": name, "status": status, "held_by": holders.get(name)}
            for name, status in sorted(machines.items())
        ],
        "runs": sorted(runs.values(), key=lambda r: r["start"] or ""),
        "pending": pending,
        "errors": errors,
    }


def cached_status():
    with _status_lock:
        now = time.monotonic()
        if _status_cache["data"] is None or now - _status_cache["at"] > STATUS_CACHE_SECONDS:
            _status_cache["data"] = build_status()
            _status_cache["at"] = now
        return _status_cache["data"]


# --------------------------------------------------------------- routes

@app.route("/")
def index():
    return render_template("status.html", namespace=NAMESPACE)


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
    now = datetime.now(timezone.utc)
    return jsonify(schedule.overview(cached_status(), now.hour * 60 + now.minute))


@app.route("/log")
def log_data():
    return jsonify(log=get_log_contents())


if __name__ == "__main__":
    for name in missing_settings():
        print("warning: {} isn't set, the dashboard can't read the cluster without it".format(name))
    app.run(host="0.0.0.0", port=8080)
