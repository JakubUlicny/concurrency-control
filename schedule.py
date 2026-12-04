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

Parsing is ported from the machines-host-keys branch; conflicts() is new.
"""
import csv
import os
import re
import threading
import time
import urllib.parse
import urllib.request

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
CACHE_SECONDS = 300
RETRY_SECONDS = 60
FETCH_TIMEOUT = 10
DAY_MINUTES = 24 * 60
LAST_SLOT_MINUTES = 30  # the last column's length when the sheet has only one column
WARN_AHEAD_MINUTES = 60  # how far ahead a scheduled job counts as "starting soon"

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

def night_minute(sheet, utc_minute):
    """Where utc_minute (0-1439) falls on the sheet's night axis, and whether it's inside the night.

    The axis counts from midnight of the evening the night starts, so 01:00 during
    a 22:00-08:30 night is 1500. Outside the night the clock time is returned as is:
    it's before tonight's first slot, so every job is still ahead."""
    first, last = sheet["slots"][0], sheet["night_end"]
    for candidate in (utc_minute, utc_minute + DAY_MINUTES):
        if first <= candidate < last:
            return candidate, True
    return utc_minute, False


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


def overview(status, utc_minute):
    """Everything the dashboard's schedule section needs, in one response."""
    data = get()
    sheet = data.pop("sheet")
    if not sheet:
        return dict(data, machines=[], slots=[], jobs=[], now_minute=None, in_night=False,
                    upcoming={}, conflicts=[])
    now, in_night = night_minute(sheet, utc_minute)
    managed = {m["name"] for m in status["machines"]}
    return dict(
        data,
        # managed is None when the machine configmap couldn't be read
        machines=[dict(m, managed=(m["machine"] in managed) if managed else None) for m in sheet["machines"]],
        slots=sheet["slots"],
        night_end=sheet["night_end"],
        jobs=sheet["jobs"],
        now_minute=now,
        in_night=in_night,
        upcoming=upcoming(sheet, now),
        conflicts=conflicts(sheet, status, now),
    )
