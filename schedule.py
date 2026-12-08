"""The QE group's nightly machine schedule: timesheet.csv, exported from a Google Sheet.

The sheet is a timetable that repeats every night: a row per machine, a column
per start time (GMT, e.g. 22:00, 22:30, ... past midnight to 08:30), and in each
cell the job that starts on that machine at that time. The sheet gives no end
times, so a job lasts until the sheet's next time slot.

By default the schedule is timesheet.csv next to this file (it's copied into
the image). To update it, export the sheet's tab as CSV over it. SCHEDULE_URL
reads it from somewhere else instead:
  * a path or file:// URL, e.g. a CSV mounted from a configmap;
  * the Google Sheet's normal link (.../spreadsheets/d/<id>/edit#gid=<tab>),
    when it's shared as "Anyone with the link: Viewer";
  * a published CSV link (File > Share > Publish to web > the tab > CSV).
SCHEDULE_URL="" turns the schedule off. The controller never signs in to Google.
The source is read again every CACHE_SECONDS; when a read fails, the last good
copy stays in use, marked with an error.

The sheet names machines its own way ("dev-platform-mac7"); the controller knows
them by their PipelineRun label / machine configmap key ("secret-mac-7-brno").
machine-names.csv next to this file pairs them up (MACHINE_NAMES: another path,
"" for none); a machine that isn't in it has the same name in both.

Parsing is ported from the machines-host-keys branch; conflicts() is new.
"""
import csv
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from log import logger

LOCAL_SHEET = os.path.join(os.path.dirname(os.path.abspath(__file__)), "timesheet.csv")


def source_from_env(value):
    """The URL to read: SCHEDULE_URL as given (a plain path becomes file://), the local
    timesheet.csv when it's unset, or None (off) when it's set to "" or there's no file."""
    if value is None:
        return "file://" + LOCAL_SHEET if os.path.exists(LOCAL_SHEET) else None
    value = value.strip()
    if not value:
        return None
    return value if "://" in value else "file://" + os.path.abspath(value)


SCHEDULE_URL = source_from_env(os.environ.get("SCHEDULE_URL"))
LOCAL_NAMES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "machine-names.csv")
CACHE_SECONDS = 300
RETRY_SECONDS = 60
FETCH_TIMEOUT = 10
DAY_MINUTES = 24 * 60
LAST_SLOT_MINUTES = 30  # the last column's length when the sheet has only one column
WARN_AHEAD_MINUTES = 60  # how far ahead a scheduled job counts as "starting soon"
NIGHT_SPLIT_HOUR = 12  # nights are counted noon to noon GMT, named by the evening's date
AXIS_MARGIN_BEFORE = 120  # how far before/after the sheet's night the timeline stretches for runs
AXIS_MARGIN_AFTER = 180
# the row for runs without a machine label (a label value can't have spaces, so no machine is called this)
NO_MACHINE = "no machine label"

TIME_RE = re.compile(r"^(\d{1,2}):([0-5]\d)$")
# a Google Sheet link: .../spreadsheets/d/<id>/edit?usp=sharing#gid=<tab>, or a
# published one: .../spreadsheets/d/e/<published id>/pubhtml
SHEET_LINK_RE = re.compile(r"^https://docs\.google\.com/spreadsheets/d/(e/)?([A-Za-z0-9_-]+)")
# "dev-platform-mac1 (x64)": the machine, then a note about its hardware
HARDWARE_RE = re.compile(r"^(.*?)\s*\(([^)]*)\)\s*$")

# sheet: the last good parse; at: when it was read; tried: the last attempt; error: why it failed
_cache = {"at": 0.0, "sheet": None, "tried": 0.0, "error": None}
_lock = threading.Lock()


# -------------------------------------------------------------- parsing

def slot_minute(cell):
    """Minutes after midnight for a time slot like "22:30" or "0:00", or None."""
    match = TIME_RE.match((cell or "").strip())
    if not match or int(match.group(1)) > 23:
        return None
    return int(match.group(1)) * 60 + int(match.group(2))


def parse_csv(text):
    """The published sheet: {"machines": [{machine, hardware}] in the sheet's order (machines
    without any job too: they're free all night), "slots": [start minutes], "jobs": [{machine,
    hardware, job, start_minute, end_minute}] sorted by machine and start}.

    Minutes count from midnight of the evening the night starts, so a night that runs
    from 22:00 to 08:30 has slots from 1320 to past 1440 (midnight) and on. The header
    is the first row with at least two time slots; columns without a time are ignored.
    Raises ValueError when there's no such row."""
    rows = list(csv.reader(text.splitlines()))
    header_at = next((i for i, row in enumerate(rows)
                      if sum(slot_minute(cell) is not None for cell in row[1:]) >= 2), None)
    if header_at is None:
        raise ValueError("the sheet has no row of time slots (like 22:00, 22:30, ...)")

    columns = []  # (column index, start minute), in the sheet's order
    days_after = 0
    for index, cell in enumerate(rows[header_at][1:], start=1):
        minute = slot_minute(cell)
        if minute is None:
            continue
        minute += days_after * DAY_MINUTES
        if columns and minute <= columns[-1][1]:  # the times went past midnight
            days_after += 1
            minute += DAY_MINUTES
        columns.append((index, minute))
    # a job lasts until the next slot; the last one as long as the slot before it
    ends = [nxt for _, nxt in columns[1:]]
    last_length = columns[-1][1] - columns[-2][1] if len(columns) > 1 else LAST_SLOT_MINUTES
    ends.append(columns[-1][1] + last_length)

    machines, jobs = [], []
    for row in rows[header_at + 1:]:
        name = row[0].strip() if row else ""
        if not name:
            continue
        match = HARDWARE_RE.match(name)
        machine, hardware = (match.group(1), match.group(2).strip()) if match else (name, "")
        machines.append({"machine": machine, "hardware": hardware})
        for (index, start), end in zip(columns, ends):
            job = row[index].strip() if index < len(row) else ""
            if job:
                jobs.append({"machine": machine, "hardware": hardware, "job": job,
                             "start_minute": start, "end_minute": end})
    return {
        "machines": machines,
        "slots": [minute for _, minute in columns],
        "night_end": ends[-1],
        "jobs": sorted(jobs, key=lambda j: (j["machine"], j["start_minute"])),
    }


# ---------------------------------------------------------------- fetch

def csv_url(url):
    """The CSV download for a Google Sheet link; other URLs (file://, any CSV) as given."""
    m = SHEET_LINK_RE.match(url)
    if not m:
        return url
    gid = re.search(r"gid=(\d+)", url)
    if m.group(1):  # published: /pub?output=csv, keeping the tab
        base = "https://docs.google.com/spreadsheets/d/e/{}/pub?output=csv".format(m.group(2))
        return base + ("&single=true&gid=" + gid.group(1) if gid else "")
    base = "https://docs.google.com/spreadsheets/d/{}/export?format=csv".format(m.group(2))
    return base + ("&gid=" + gid.group(1) if gid else "")


def http_get(url):
    with urllib.request.urlopen(csv_url(url), timeout=FETCH_TIMEOUT) as resp:
        text = resp.read().decode("utf-8-sig")
    # a sheet that isn't shared redirects to Google's sign-in page, which is HTML
    if text.lstrip()[:1] == "<":
        if SHEET_LINK_RE.match(url):
            raise ValueError("Google sent a sign-in page instead of the sheet. Share it as "
                             "\"Anyone with the link: Viewer\" or publish the tab to the web as CSV")
        raise ValueError("got a web page instead of CSV")
    return text


def refresh_locked():
    """Reads the sheet again when the copy is old, keeping the last good one if that fails."""
    now = time.time()
    fresh = _cache["sheet"] is not None and now - _cache["at"] < CACHE_SECONDS
    retried_recently = _cache["error"] is not None and now - _cache["tried"] < RETRY_SECONDS
    if fresh or retried_recently:
        return
    _cache["tried"] = now
    try:
        sheet = parse_csv(http_get(SCHEDULE_URL))
    except Exception as e:
        _cache["error"] = "can't read the schedule: {}".format(e)
        if _cache["sheet"] is None:
            logger.warning(_cache["error"])
        else:
            logger.warning("{}; keeping the schedule read at {}".format(
                _cache["error"], time.strftime("%H:%M", time.localtime(_cache["at"]))))
        return
    _cache.update(at=time.time(), sheet=sheet, error=None)


def source_name(url):
    """A short name for where the schedule comes from, for the dashboard."""
    if url.startswith("file://"):
        return os.path.basename(url[len("file://"):])
    if SHEET_LINK_RE.match(url):
        return "the Google Sheet"
    return urllib.parse.urlsplit(url).netloc or url


def get():
    """The schedule as last read, or an empty one when there's no source."""
    if not SCHEDULE_URL:
        return {"url_set": False, "source": None, "fetched_at": None, "sheet": None, "error": None}
    with _lock:
        refresh_locked()
        return {"url_set": True, "source": source_name(SCHEDULE_URL), "fetched_at": _cache["at"] or None,
                "sheet": _cache["sheet"], "error": _cache["error"]}


# ------------------------------------------------------ now & conflicts

def night_of(moment):
    """The night a moment belongs to, as the date of its evening: nights run from noon GMT
    to the next noon, so 02:10 on Dec 7 is on the night of Dec 6, and 13:00 on Dec 7 is
    already the afternoon before the night of Dec 7."""
    return (moment.astimezone(timezone.utc) - timedelta(hours=NIGHT_SPLIT_HOUR)).date()


def night_midnight(night):
    """00:00 GMT on the night's evening date: minute 0 of the sheet's axis."""
    return datetime(night.year, night.month, night.day, tzinfo=timezone.utc)


def minute_on(night, moment):
    """Where a moment falls on the night's axis (minutes since its evening's midnight,
    so 01:00 the morning after is 1500)."""
    return int((moment - night_midnight(night)).total_seconds() // 60)


def in_night(sheet, minute):
    return sheet["slots"][0] <= minute < sheet["night_end"]


def is_scheduled_run(run_name, job):
    """The sheet names jobs by their PipelineRun prefix ("nightly-ocp-darwin-amd64" for
    "nightly-ocp-darwin-amd64-x7k2p"), so a run belongs to a slot when it starts with the job."""
    return run_name.startswith(job)


def upcoming(sheet, now):
    """machine -> the job running in its slot now (or None) and its next job, with minutes until it.

    The night repeats, so after a machine's last job the next one is tomorrow's first."""
    by_machine = {}
    for job in sheet["jobs"]:
        by_machine.setdefault(job["machine"], []).append(job)
    out = {}
    for machine, jobs in by_machine.items():
        current = next((j for j in jobs if j["start_minute"] <= now < j["end_minute"]), None)
        ahead = [j for j in jobs if j["start_minute"] > now]
        if ahead:
            nxt, until = ahead[0], ahead[0]["start_minute"] - now
        else:
            nxt, until = jobs[0], jobs[0]["start_minute"] + DAY_MINUTES - now
        out[machine] = {"current": current, "next": nxt, "minutes_until": until}
    return out


def conflicts(sheet, status, now, ahead=WARN_AHEAD_MINUTES):
    """Warnings where the controller's state gets in the way of the schedule.

    status is web.build_status()'s result. A machine "has a slot" when one of its
    scheduled jobs is running now or starts within `ahead` minutes. Then it's a
    conflict when the machine
      * is held by a run that isn't that scheduled job,
      * has a queued run that isn't that job (the controller would start it
        whenever the machine frees up, and take the slot), or
      * has a status the controller won't schedule on (not free or busy).
    Machines the controller doesn't manage are skipped: overview() marks them."""
    machines = {m["name"]: m for m in status["machines"]}
    nexts = upcoming(sheet, now)
    found = []

    for machine, info in sorted(nexts.items()):
        job = info["current"] or (info["next"] if info["minutes_until"] <= ahead else None)
        if job is None:
            continue
        slot = {"machine": machine, "job": job["job"], "start_minute": job["start_minute"],
                "minutes_until": 0 if info["current"] else info["minutes_until"]}
        m = machines.get(machine)
        if m is None:
            continue
        holder = m.get("held_by")
        if holder and not is_scheduled_run(holder["run"], job["job"]):
            found.append(dict(slot, kind="held", run=holder["run"]))
        elif m["status"] not in ("free", "busy"):
            found.append(dict(slot, kind="status", status=m["status"]))
        for p in status["pending"]:
            if any(pm["name"] == machine for pm in p["machines"]) and not is_scheduled_run(p["name"], job["job"]):
                found.append(dict(slot, kind="queued", run=p["name"]))
    return found


# --------------------------------------------------------- machine names

def names_path_from_env(value):
    """The machine name map to read: MACHINE_NAMES as given, machine-names.csv when it's
    unset (if it exists), or None when it's set to ""."""
    if value is None:
        return LOCAL_NAMES if os.path.exists(LOCAL_NAMES) else None
    return value.strip() or None


MACHINE_NAMES = names_path_from_env(os.environ.get("MACHINE_NAMES"))
_names_cache = {"mtime": None, "names": {}, "error": None}


def parse_names(text):
    """sheet name -> controller name, from "sheet name,controller name" lines.
    Blank lines and lines starting with # are skipped; so is a header row."""
    names = {}
    for row in csv.reader(text.splitlines()):
        cells = [c.strip() for c in row]
        if not cells or not cells[0] or cells[0].startswith("#"):
            continue
        if len(cells) < 2 or not cells[1]:
            raise ValueError("expected \"sheet name,controller name\", got {!r}".format(",".join(row)))
        if cells[0].lower() == "sheet name":
            continue
        names[cells[0]] = cells[1]
    return names


def machine_names():
    """({sheet name: controller name}, error or None); read again when the file changes."""
    if not MACHINE_NAMES:
        return {}, None
    try:
        mtime = os.path.getmtime(MACHINE_NAMES)
        if mtime != _names_cache["mtime"]:
            with open(MACHINE_NAMES, encoding="utf-8-sig") as f:
                _names_cache.update(names=parse_names(f.read()), mtime=mtime, error=None)
    except (OSError, ValueError) as e:
        _names_cache.update(mtime=None, error="can't read the machine names ({}): {}".format(
            os.path.basename(MACHINE_NAMES), e))
    return _names_cache["names"], _names_cache["error"]


def with_controller_names(sheet, names):
    """The sheet with each machine under the controller's name; sheet_name keeps the sheet's."""
    def rename(item):
        return dict(item, machine=names.get(item["machine"], item["machine"]), sheet_name=item["machine"])
    return dict(sheet, machines=[rename(m) for m in sheet["machines"]], jobs=[rename(j) for j in sheet["jobs"]])


# -------------------------------------------------------------- history

def parse_time(value):
    """A Kubernetes timestamp ("2026-12-06T22:01:13Z") as an aware datetime, or None."""
    if not value:
        return None
    try:
        return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def run_result(pr):
    """succeeded, failed, cancelled, running or pending, from the PipelineRun's Succeeded
    condition (web.get_pipelineruns() keeps its status and reason)."""
    if pr.get("spec_status") == "PipelineRunPending":
        return "pending"
    cond, reason = pr.get("cond_status"), pr.get("reason") or ""
    if cond == "True":
        return "succeeded"
    if cond == "False":
        # Cancelled, CancelledRunningFinally, StoppedRunFinally, ...; a timeout is a failure
        return "cancelled" if ("Cancel" in reason or "Stopped" in reason) else "failed"
    return "running" if pr.get("start") else "pending"


def run_machines(pr, labels):
    """The machines a run asked for, from its machine labels (the pipeline's, then the task's)."""
    found = [pr.get("labels", {}).get(label) for label in labels if label]
    return [m for m in found if m]


def run_info(pr, night, now):
    """What the dashboard shows about one run, with its times on the night's axis. A run that
    hasn't finished ends "now" on the axis (end stays None)."""
    created, start, end = parse_time(pr.get("created")), parse_time(pr.get("start")), parse_time(pr.get("end"))
    began = start or created or now
    return {
        "name": pr["name"],
        "result": run_result(pr),
        "reason": pr.get("reason"),
        "start": pr.get("start"),
        "end": pr.get("end"),
        "start_minute": minute_on(night, began),
        "end_minute": max(minute_on(night, end or now), minute_on(night, began)),
    }


def runs_of_night(prs, night):
    """The night's PipelineRuns: the ones that started (or, queued, were created) on it."""
    out = []
    for pr in prs.values():
        moment = parse_time(pr.get("start")) or parse_time(pr.get("created"))
        if moment and night_of(moment) == night:
            out.append(pr)
    return out


def match_runs(sheet, prs, labels, night, now):
    """Which run filled each of the sheet's slots on the night, and the runs on the sheet's
    machines that weren't scheduled.

    A run fills a slot when its name starts with the slot's job and it ran on the slot's
    machine (a run without machine labels matches on the name alone). When several could,
    the run that started closest to the slot wins, pair by pair, so a job that's on the
    sheet twice gets one run each. Returns ({"machine|start_minute": run info}, [{machine,
    run}]): the unscheduled runs are all the night's other runs on the sheet's machines,
    daytime ones too (each run belongs to one night, noon to noon), and the night's runs
    without machine labels that filled no slot, under NO_MACHINE."""
    runs = runs_of_night(prs, night)
    info = {pr["name"]: run_info(pr, night, now) for pr in runs}
    machines_of = {pr["name"]: run_machines(pr, labels) for pr in runs}

    pairs = []
    for job in sheet["jobs"]:
        for pr in runs:
            ms = machines_of[pr["name"]]
            if is_scheduled_run(pr["name"], job["job"]) and (job["machine"] in ms or not ms):
                distance = abs(info[pr["name"]]["start_minute"] - job["start_minute"])
                pairs.append((distance, job["machine"], job["start_minute"], pr["name"]))
    pairs.sort()

    results, used_slots, used_runs = {}, set(), set()
    for _, machine, start, name in pairs:
        slot = "{}|{}".format(machine, start)
        if slot in used_slots or (name, machine) in used_runs or (name, None) in used_runs:
            continue
        used_slots.add(slot)
        used_runs.add((name, machine))
        if not machines_of[name]:
            used_runs.add((name, None))
        results[slot] = info[name]

    on_sheet = {m["machine"] for m in sheet["machines"]}
    unscheduled = []
    for pr in runs:
        run = info[pr["name"]]
        if run["result"] == "pending" or (pr["name"], None) in used_runs:
            continue  # queued runs are in the queue panel; they haven't used a machine yet
        if not machines_of[pr["name"]]:
            unscheduled.append({"machine": NO_MACHINE, "run": run})
        for machine in machines_of[pr["name"]]:
            if machine in on_sheet and (pr["name"], machine) not in used_runs:
                unscheduled.append({"machine": machine, "run": run})
    unscheduled.sort(key=lambda u: (u["machine"], u["run"]["start_minute"]))
    return results, unscheduled


def timeline_axis(sheet, results, unscheduled):
    """The minutes the timeline spans: the sheet's night, stretched (to full hours, within
    a margin) for runs that started early or ran late."""
    first, end = sheet["slots"][0], sheet["night_end"]
    runs = list(results.values()) + [u["run"] for u in unscheduled]
    start = min([first] + [r["start_minute"] for r in runs])
    stop = max([end] + [r["end_minute"] for r in runs])
    if start < first:
        start = max(start // 60 * 60, first - AXIS_MARGIN_BEFORE)
    if stop > end:
        stop = min(-(-stop // 60) * 60, end + AXIS_MARGIN_AFTER)
    return {"start": start, "end": stop}


def nights_with_runs(prs, current):
    """The nights there's something to look back at (newest first, tonight always included),
    with how many runs started on them. How far back this goes depends on how long the
    cluster keeps PipelineRuns."""
    counts = {current: 0}
    for pr in prs.values():
        moment = parse_time(pr.get("start"))
        if moment and night_of(moment) <= current:
            counts[night_of(moment)] = counts.get(night_of(moment), 0) + 1
    return [{"date": night.isoformat(), "runs": n} for night, n in sorted(counts.items(), reverse=True)]


# ------------------------------------------------------------- overview

EMPTY_NIGHT = {"machines": [], "slots": [], "night_end": None, "jobs": [], "now_minute": None,
               "in_night": False, "upcoming": {}, "conflicts": [], "night": None, "current_night": None,
               "nights": [], "runs_known": False, "axis": None, "results": {}, "unscheduled": [],
               "controller_only": [], "names_error": None}


def overview(status, prs, labels, now, night=None):
    """Everything the dashboard's schedule section needs, in one response.

    status is web.build_status()'s result; prs web.get_pipelineruns()' (None when the
    PipelineRuns couldn't be listed); labels the machine label names; now an aware datetime.
    Without night it's the current night, with its conflicts and what's next; a past night
    (a date) gets what ran on it instead, against today's sheet. Machines are named the
    controller's way throughout (see machine_names()), with the sheet's name alongside."""
    data = get()
    sheet = data.pop("sheet")
    current = night_of(now)
    names, names_error = machine_names()
    if not sheet:
        return dict(data, **dict(EMPTY_NIGHT, night=current.isoformat(), current_night=current.isoformat(),
                                 names_error=names_error))
    sheet = with_controller_names(sheet, names)
    night = night or current
    managed = {m["name"] for m in status["machines"]}
    on_sheet = {m["machine"] for m in sheet["machines"]}
    # the controller's other machines get rows too (after the sheet's), for the runs on them,
    # and so do machines only the night's runs name (ones the controller doesn't manage)
    ran_on = {m for pr in runs_of_night(prs or {}, night) if run_result(pr) != "pending"
              for m in run_machines(pr, labels)}
    sheet = dict(sheet, machines=[dict(m, on_sheet=True) for m in sheet["machines"]] + [
        {"machine": name, "sheet_name": name, "hardware": "", "on_sheet": False}
        for name in sorted((managed | ran_on) - on_sheet)])
    results, unscheduled = match_runs(sheet, prs or {}, labels, night, now)
    # managed is None when the machine configmap couldn't be read
    machines = [dict(m, managed=(m["machine"] in managed) if managed else None) for m in sheet["machines"]]
    if any(u["machine"] == NO_MACHINE for u in unscheduled):
        machines.append({"machine": NO_MACHINE, "sheet_name": NO_MACHINE, "hardware": "", "on_sheet": False,
                         "managed": None})
    out = dict(
        data,
        machines=machines,
        slots=sheet["slots"],
        night_end=sheet["night_end"],
        jobs=sheet["jobs"],
        night=night.isoformat(),
        current_night=current.isoformat(),
        nights=nights_with_runs(prs or {}, current),
        runs_known=prs is not None,
        axis=timeline_axis(sheet, results, unscheduled),
        results=results,
        unscheduled=unscheduled,
        # the controller's machines the sheet doesn't name: with "not managed" rows, a sign
        # that machine-names.csv is missing a pair
        controller_only=sorted(managed - on_sheet),
        names_error=names_error,
    )
    if night != current:
        return dict(out, now_minute=None, in_night=False, upcoming={}, conflicts=[])
    minute = minute_on(night, now)
    return dict(
        out,
        now_minute=minute,
        in_night=in_night(sheet, minute),
        upcoming=upcoming(sheet, minute),
        conflicts=conflicts(sheet, status, minute),
    )
