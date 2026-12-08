"""The nightly schedule: parsing the published timetable, where "now" falls on it,
and the conflicts between it and the controller's state.

The fixture has the sheet's layout (a row per machine, a column per GMT start time from
the evening past midnight, the job that starts there in each cell) with made-up names:

    Machine Name,22:00,22:30,23:00,0:00,2:00,2:45
    mac-a (x64)  nightly-pde2e-applehv-mac-a- | nightly-microshift-darwin-amd64 | ... 2:00 nightly-ocp-darwin-amd64
    mac-b        0:00 pde2e-kubernetes-libkrun-mac-b- | 2:45 nightly-podman-desktop-mac-arm64-14-
    mac-c (x64)  (nothing)
    linux-a      22:30 nightly-microshift-linux-amd64 | 2:00 rhbpd-e2e
"""
import time
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

import schedule
import web

FIXTURE = Path(__file__).parent / "schedule.csv"
EVENING = 22 * 60          # 22:00 on the night's first day
MORNING = 24 * 60          # 00:00, the morning after
NIGHT = date(2026, 12, 6)  # the night tests look at, from the evening of Dec 6
LABELS = ["machine", "task-machine"]


def utc(day, hour, minute=0):
    return datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)


def stamp(day, hour, minute=0):
    return utc(day, hour, minute).strftime("%Y-%m-%dT%H:%M:%SZ")


def pr(name, machine=None, start=None, end=None, cond=None, reason=None, created=None, pending=False, **labels):
    """A web.get_pipelineruns() entry; start/end/created are (day, hour, minute)."""
    if machine:
        labels["machine"] = machine
    return {"name": name, "labels": labels, "spec_status": "PipelineRunPending" if pending else None,
            "created": stamp(*(created or start or (6, 12))), "start": stamp(*start) if start else None,
            "end": stamp(*end) if end else None, "cond_status": cond, "reason": reason, "message": None}


def prs(*runs):
    return {r["name"]: r for r in runs}


@pytest.fixture(autouse=True)
def fresh_caches():
    schedule._cache.update(at=0.0, sheet=None, tried=0.0, error=None)
    web._status_cache.update(at=0.0, data=None, prs=None)
    web._failures.clear()


@pytest.fixture
def sheet_text(monkeypatch):
    """Serve the fixture as the published sheet; returns the list of fetched URLs."""
    calls = []
    monkeypatch.setattr(schedule, "SCHEDULE_URL", "http://sheet/schedule.csv")
    monkeypatch.setattr(schedule, "http_get", lambda url: calls.append(url) or FIXTURE.read_text())
    return calls


def parsed():
    return schedule.parse_csv(FIXTURE.read_text())


def status(machines=None, pending=None):
    """A web.build_status() result: machines as {name: (status, holding run or None)}."""
    machines = machines if machines is not None else {}
    return {
        "machines": [
            {"name": name, "status": st, "held_by": {"run": run, "until": "run", "start": None} if run else None}
            for name, (st, run) in machines.items()
        ],
        "runs": [],
        "pending": [
            {"name": run, "created": None, "machines": [{"name": m, "status": None} for m in needs]}
            for run, needs in (pending or {}).items()
        ],
        "errors": [],
    }


# ---------------- parsing ----------------

def test_parses_the_nightly_timetable():
    sheet = parsed()
    # every machine in the sheet's order, the one without jobs too (it's free all night)
    assert sheet["machines"] == [
        {"machine": "mac-a", "hardware": "x64"}, {"machine": "mac-b", "hardware": ""},
        {"machine": "mac-c", "hardware": "x64"}, {"machine": "linux-a", "hardware": ""}]
    assert sheet["slots"] == [EVENING, EVENING + 30, EVENING + 60, MORNING, MORNING + 120, MORNING + 165]
    assert sheet["night_end"] == MORNING + 210
    assert [(j["machine"], j["job"], j["start_minute"], j["end_minute"]) for j in sheet["jobs"]] == [
        ("linux-a", "nightly-microshift-linux-amd64", EVENING + 30, EVENING + 60),
        ("linux-a", "rhbpd-e2e", MORNING + 120, MORNING + 165),
        ("mac-a", "nightly-pde2e-applehv-mac-a-", EVENING, EVENING + 30),
        ("mac-a", "nightly-microshift-darwin-amd64", EVENING + 30, EVENING + 60),
        ("mac-a", "nightly-ocp-darwin-amd64", MORNING + 120, MORNING + 165),
        ("mac-b", "pde2e-kubernetes-libkrun-mac-b-", MORNING, MORNING + 120),
        # the last slot (2:45) lasts as long as the one before it (2:00-2:45)
        ("mac-b", "nightly-podman-desktop-mac-arm64-14-", MORNING + 165, MORNING + 210),
    ]
    assert sheet["jobs"][2]["hardware"] == "x64"


def test_times_go_past_midnight_in_order():
    jobs = schedule.parse_csv("Machine Name,23:30,0:00,0:30\nm1,a,b,c\n")["jobs"]
    assert [j["start_minute"] for j in jobs] == [23 * 60 + 30, MORNING, MORNING + 30]


def test_the_header_is_found_below_a_title_row_and_odd_columns_are_ignored():
    text = ("Workloads schedule,Time slots (GMT),\n"
            "Machine Name,22:00,notes,22:30\n"
            "m1,job-a,ignored,job-b\n")
    jobs = schedule.parse_csv(text)["jobs"]
    assert [(j["job"], j["start_minute"], j["end_minute"]) for j in jobs] == [
        ("job-a", EVENING, EVENING + 30), ("job-b", EVENING + 30, EVENING + 60)]


def test_a_sheet_without_time_slots_is_an_error():
    with pytest.raises(ValueError, match="no row of time slots"):
        schedule.parse_csv("Machine,Start,End\nm1,a,b\n")


@pytest.mark.parametrize("cell,minute", [("22:00", 1320), ("0:00", 0), ("8:30", 510), ("24:00", None),
                                         ("8:60", None), ("x", None), ("", None)])
def test_slot_times(cell, minute):
    assert schedule.slot_minute(cell) == minute


# ---------------- fetching ----------------

@pytest.mark.parametrize("link,url", [
    # the normal link from the address bar, with and without a tab
    ("https://docs.google.com/spreadsheets/d/1AbC_d-9/edit?usp=sharing#gid=123",
     "https://docs.google.com/spreadsheets/d/1AbC_d-9/export?format=csv&gid=123"),
    ("https://docs.google.com/spreadsheets/d/1AbC_d-9/edit",
     "https://docs.google.com/spreadsheets/d/1AbC_d-9/export?format=csv"),
    # published to the web, as a web page or already as CSV
    ("https://docs.google.com/spreadsheets/d/e/2PACX-1vQ/pubhtml?gid=7&single=true",
     "https://docs.google.com/spreadsheets/d/e/2PACX-1vQ/pub?output=csv&single=true&gid=7"),
    ("https://docs.google.com/spreadsheets/d/e/2PACX-1vQ/pub?gid=7&single=true&output=csv",
     "https://docs.google.com/spreadsheets/d/e/2PACX-1vQ/pub?output=csv&single=true&gid=7"),
    ("file:///opt/schedule/schedule.csv", "file:///opt/schedule/schedule.csv"),
])
def test_sheet_links_become_csv_downloads(link, url):
    assert schedule.csv_url(link) == url


def test_a_sign_in_page_is_reported_clearly(tmp_path, monkeypatch):
    page = tmp_path / "login.html"
    page.write_text("<!DOCTYPE html><html><body>Sign in</body></html>")
    with pytest.raises(ValueError, match="instead of CSV"):
        schedule.http_get(page.as_uri())
    # for a Google Sheet link, the error says how to share it
    monkeypatch.setattr(schedule, "csv_url", lambda url: page.as_uri())
    with pytest.raises(ValueError, match="Anyone with the link"):
        schedule.http_get("https://docs.google.com/spreadsheets/d/1AbC/edit")


def test_a_csv_file_is_read(tmp_path):
    assert schedule.http_get(FIXTURE.as_uri()).startswith("Workloads schedule")

def test_without_a_source_nothing_is_fetched(monkeypatch):
    monkeypatch.setattr(schedule, "SCHEDULE_URL", None)
    assert schedule.get() == {"url_set": False, "source": None, "fetched_at": None, "sheet": None, "error": None}


def test_the_local_timesheet_is_the_default(tmp_path, monkeypatch):
    sheet = tmp_path / "timesheet.csv"
    monkeypatch.setattr(schedule, "LOCAL_SHEET", str(sheet))
    assert schedule.source_from_env(None) is None  # no file, no schedule
    sheet.write_text(FIXTURE.read_text())
    assert schedule.source_from_env(None) == "file://" + str(sheet)


@pytest.mark.parametrize("value,url", [
    ("", None), ("  ", None),                                   # set but empty: off
    ("/opt/schedule/schedule.csv", "file:///opt/schedule/schedule.csv"),  # a plain path
    ("file:///x.csv", "file:///x.csv"),
    ("https://docs.google.com/spreadsheets/d/1AbC/edit", "https://docs.google.com/spreadsheets/d/1AbC/edit"),
])
def test_schedule_url_values(value, url):
    assert schedule.source_from_env(value) == url


@pytest.mark.parametrize("url,name", [
    ("file:///opt/timesheet.csv", "timesheet.csv"),
    ("https://docs.google.com/spreadsheets/d/1AbC/edit#gid=1", "the Google Sheet"),
    ("https://example.com/schedule.csv", "example.com"),
])
def test_source_names(url, name):
    assert schedule.source_name(url) == name


def test_the_repos_timesheet_parses():
    # the copy that ships in the image
    sheet = schedule.parse_csv(Path(schedule.LOCAL_SHEET).read_text())
    assert sheet["machines"] and sheet["jobs"]


def test_the_sheet_is_cached_within_the_ttl(sheet_text):
    schedule.get()
    schedule.get()
    assert sheet_text == ["http://sheet/schedule.csv"]


def test_the_last_good_sheet_stays_when_a_fetch_fails(sheet_text, monkeypatch):
    schedule.get()
    schedule._cache["at"] = time.time() - schedule.CACHE_SECONDS - 1  # older than the cache
    monkeypatch.setattr(schedule, "http_get", lambda url: (_ for _ in ()).throw(OSError("down")))
    data = schedule.get()
    assert len(data["sheet"]["jobs"]) == 7
    assert "down" in data["error"]


def test_a_failed_first_fetch_isnt_retried_on_every_request(monkeypatch):
    calls = []
    monkeypatch.setattr(schedule, "SCHEDULE_URL", "http://sheet/schedule.csv")
    monkeypatch.setattr(schedule, "http_get", lambda url: calls.append(url) or "not,a,schedule")
    schedule.get()
    data = schedule.get()
    assert len(calls) == 1
    assert data["sheet"] is None and "no row of time slots" in data["error"]


# ---------------- now ----------------

@pytest.mark.parametrize("moment,night", [
    (utc(6, 22), NIGHT),
    (utc(7, 2, 10), NIGHT),            # past midnight: still the night of the 6th
    (utc(7, 11, 59), NIGHT),
    (utc(7, 12), date(2026, 12, 7)),   # from noon on, it's the next night's afternoon
    (utc(6, 12), NIGHT),
])
def test_nights_run_noon_to_noon(moment, night):
    assert schedule.night_of(moment) == night


def test_minutes_on_the_nights_axis():
    assert schedule.minute_on(NIGHT, utc(6, 22)) == EVENING
    assert schedule.minute_on(NIGHT, utc(7, 1)) == MORNING + 60


def test_upcoming_finds_the_current_slot_and_the_next_job():
    up = schedule.upcoming(parsed(), MORNING + 30)  # 00:30
    assert up["mac-b"]["current"]["job"] == "pde2e-kubernetes-libkrun-mac-b-"
    assert up["mac-b"]["next"]["job"] == "nightly-podman-desktop-mac-arm64-14-"
    assert up["mac-a"]["current"] is None
    assert (up["mac-a"]["next"]["job"], up["mac-a"]["minutes_until"]) == ("nightly-ocp-darwin-amd64", 90)
    assert "mac-c" not in up  # no jobs at all


def test_after_a_machines_last_job_the_next_is_tomorrows_first():
    up = schedule.upcoming(parsed(), MORNING + 200)  # 03:20
    assert up["mac-a"]["next"]["job"] == "nightly-pde2e-applehv-mac-a-"
    assert up["mac-a"]["minutes_until"] == EVENING + 24 * 60 - (MORNING + 200)


def test_daytime_counts_down_to_tonight():
    up = schedule.upcoming(parsed(), 12 * 60)
    assert up["mac-a"]["next"]["start_minute"] == EVENING
    assert up["mac-a"]["minutes_until"] == 10 * 60


# ---------------- conflicts ----------------

ONE_FORTY = MORNING + 100  # 01:40, 20 minutes before mac-a's and linux-a's 2:00 jobs


def kinds(found):
    return [(c["kind"], c["machine"]) for c in found]


def test_a_machine_held_by_another_run_before_its_slot_conflicts():
    found = schedule.conflicts(parsed(), status({"mac-a": ("busy", "adhoc-test-1")}), ONE_FORTY)
    assert found == [{"machine": "mac-a", "job": "nightly-ocp-darwin-amd64", "start_minute": MORNING + 120,
                      "minutes_until": 20, "kind": "held", "run": "adhoc-test-1"}]


def test_the_scheduled_run_itself_holding_the_machine_is_fine():
    # sheet cells are PipelineRun name prefixes
    st = status({"mac-a": ("busy", "nightly-ocp-darwin-amd64-x7k2p")})
    assert schedule.conflicts(parsed(), st, ONE_FORTY) == []


def test_a_machine_held_during_its_current_slot_conflicts():
    st = status({"mac-b": ("busy", "something-else")})
    found = schedule.conflicts(parsed(), st, MORNING + 10)  # mac-b's 0:00 slot is running
    assert kinds(found) == [("held", "mac-b")]
    assert found[0]["minutes_until"] == 0


def test_a_queued_run_that_could_take_the_slot_conflicts():
    st = status({"linux-a": ("free", None)}, pending={"adhoc-linux-2": ["linux-a"]})
    found = schedule.conflicts(parsed(), st, ONE_FORTY)
    assert found[0]["kind"] == "queued" and found[0]["run"] == "adhoc-linux-2"


def test_the_scheduled_run_waiting_in_the_queue_is_fine():
    st = status({"linux-a": ("free", None)}, pending={"rhbpd-e2e-abc12": ["linux-a"]})
    assert schedule.conflicts(parsed(), st, ONE_FORTY) == []


def test_a_machine_the_controller_wont_use_conflicts():
    found = schedule.conflicts(parsed(), status({"linux-a": ("maintenance", None)}), ONE_FORTY)
    assert kinds(found) == [("status", "linux-a")] and found[0]["status"] == "maintenance"


def test_slots_further_ahead_than_the_window_are_ignored():
    st = status({"mac-a": ("busy", "adhoc-test-1")})
    assert schedule.conflicts(parsed(), st, MORNING + 30) == []  # 90 minutes before 2:00
    assert schedule.conflicts(parsed(), st, MORNING + 30, ahead=90) != []


def test_machines_the_controller_doesnt_manage_are_skipped():
    assert schedule.conflicts(parsed(), status({}), ONE_FORTY) == []


# ---------------- history ----------------

@pytest.mark.parametrize("run,result", [
    (pr("r", cond="True", reason="Succeeded"), "succeeded"),
    (pr("r", cond="True", reason="Completed"), "succeeded"),
    (pr("r", cond="False", reason="Failed"), "failed"),
    (pr("r", cond="False", reason="PipelineRunTimeout"), "failed"),
    (pr("r", cond="False", reason="Cancelled"), "cancelled"),
    (pr("r", cond="False", reason="StoppedRunFinally"), "cancelled"),
    (pr("r", cond="Unknown", reason="Running", start=(6, 22)), "running"),
    (pr("r", pending=True), "pending"),
])
def test_run_results(run, result):
    assert schedule.run_result(run) == result


def match(runs, now=utc(7, 10)):
    return schedule.match_runs(parsed(), runs, LABELS, NIGHT, now)


def test_runs_fill_their_slots():
    results, unscheduled = match(prs(
        pr("nightly-ocp-darwin-amd64-x7k2p", "mac-a", start=(7, 2, 3), end=(7, 2, 40), cond="False", reason="Failed"),
        pr("nightly-pde2e-applehv-mac-a-q1", "mac-a", start=(6, 22, 1), end=(6, 22, 29), cond="True"),
    ))
    ocp = results["mac-a|{}".format(MORNING + 120)]
    assert ocp["name"] == "nightly-ocp-darwin-amd64-x7k2p" and ocp["result"] == "failed"
    assert (ocp["start_minute"], ocp["end_minute"]) == (MORNING + 123, MORNING + 160)
    assert results["mac-a|{}".format(EVENING)]["result"] == "succeeded"
    assert len(results) == 2 and unscheduled == []


def test_a_run_on_another_machine_doesnt_fill_the_slot():
    results, unscheduled = match(prs(pr("rhbpd-e2e-abc", "mac-a", start=(7, 2), cond="True", end=(7, 3))))
    assert results == {}
    assert [(u["machine"], u["run"]["name"]) for u in unscheduled] == [("mac-a", "rhbpd-e2e-abc")]


def test_the_same_job_on_two_machines_gets_a_run_each():
    sheet = parsed()
    first = next(j for j in sheet["jobs"] if j["machine"] == "mac-a")
    sheet["jobs"].append(dict(first, machine="mac-c", hardware="x64"))  # mac-a's 22:00 job on mac-c too
    runs = prs(pr("nightly-pde2e-applehv-mac-a-1", "mac-a", start=(6, 22, 2), cond="True", end=(6, 22, 20)),
               pr("nightly-pde2e-applehv-mac-a-2", "mac-c", start=(6, 22, 5), cond="True", end=(6, 22, 20)))
    results, _ = schedule.match_runs(sheet, runs, LABELS, NIGHT, utc(7, 10))
    assert results["mac-a|{}".format(EVENING)]["name"].endswith("-1")
    assert results["mac-c|{}".format(EVENING)]["name"].endswith("-2")


def test_the_run_closest_to_the_slot_wins_and_the_other_is_unscheduled():
    results, unscheduled = match(prs(
        pr("rhbpd-e2e-early", "linux-a", start=(6, 23), end=(6, 23, 30), cond="True"),
        pr("rhbpd-e2e-ontime", "linux-a", start=(7, 2, 1), end=(7, 2, 30), cond="True"),
    ))
    assert results["linux-a|{}".format(MORNING + 120)]["name"] == "rhbpd-e2e-ontime"
    assert [u["run"]["name"] for u in unscheduled] == ["rhbpd-e2e-early"]


def test_a_run_without_machine_labels_matches_on_its_name():
    results, unscheduled = match(prs(pr("rhbpd-e2e-nolabel", start=(7, 2, 1), cond="True", end=(7, 2, 9))))
    assert results["linux-a|{}".format(MORNING + 120)]["name"] == "rhbpd-e2e-nolabel"
    assert unscheduled == []


def test_unscheduled_runs_are_the_nights_on_the_sheets_machines():
    results, unscheduled = match(prs(
        pr("adhoc-1", "mac-b", start=(6, 23), end=(7, 0, 10), cond="False", reason="Failed"),
        pr("adhoc-daytime", "mac-b", start=(6, 15), end=(6, 16), cond="True"),       # the night's afternoon
        pr("adhoc-yesterday", "mac-b", start=(5, 23), end=(6, 0), cond="True"),      # another night
        pr("adhoc-elsewhere", "win-1", start=(6, 23), end=(7, 0), cond="True"),      # not on the sheet
        pr("adhoc-queued", "mac-b", created=(6, 23), pending=True),
        pr("adhoc-two", "mac-a", start=(7, 1), end=(7, 1, 30), cond="True", **{"task-machine": "linux-a"}),
    ))
    # the night is noon to noon: a run at 15:00 on the 6th is its afternoon
    assert [(u["machine"], u["run"]["name"]) for u in unscheduled] == [
        ("linux-a", "adhoc-two"), ("mac-a", "adhoc-two"), ("mac-b", "adhoc-daytime"), ("mac-b", "adhoc-1")]


def test_a_run_still_going_ends_now():
    now = utc(7, 2, 20)
    results, _ = match(prs(pr("rhbpd-e2e-live", "linux-a", start=(7, 2, 1), cond="Unknown", reason="Running")), now)
    run = results["linux-a|{}".format(MORNING + 120)]
    assert run["result"] == "running" and run["end"] is None and run["end_minute"] == MORNING + 140


def test_the_axis_stretches_to_full_hours_for_late_runs_within_a_margin():
    sheet = parsed()
    late = {"start_minute": MORNING + 200, "end_minute": MORNING + 250}  # until 04:10
    assert schedule.timeline_axis(sheet, {"x": late}, []) == {"start": EVENING, "end": MORNING + 300}
    way_late = {"start_minute": MORNING + 200, "end_minute": MORNING + 900}
    assert schedule.timeline_axis(sheet, {}, [{"run": way_late}])["end"] == MORNING + 210 + 180
    assert schedule.timeline_axis(sheet, {}, []) == {"start": EVENING, "end": MORNING + 210}


def test_nights_lists_the_ones_with_runs_newest_first():
    runs = prs(pr("nightly-ocp-darwin-amd64-a", "mac-a", start=(6, 2)),           # night of the 5th
               pr("adhoc-x", "mac-b", start=(4, 23)),
               pr("adhoc-y", "mac-b", start=(4, 23, 30)),
               pr("elsewhere", "win-1", start=(3, 23)),
               pr("tomorrow", "mac-a", start=(7, 13)),
               pr("queued", "mac-a", pending=True))
    assert schedule.nights_with_runs(runs, NIGHT) == [
        {"date": "2026-12-06", "runs": 0}, {"date": "2026-12-05", "runs": 1}, {"date": "2026-12-04", "runs": 2},
        {"date": "2026-12-03", "runs": 1}]


# ---------------- machine names ----------------

def test_machine_names_file():
    text = ("# comment\nsheet name,controller name\n\n"
            "dev-platform-mac7 , secret-mac-7-brno\nrhel-brno,rhel-brno\n")
    assert schedule.parse_names(text) == {"dev-platform-mac7": "secret-mac-7-brno", "rhel-brno": "rhel-brno"}
    with pytest.raises(ValueError):
        schedule.parse_names("dev-platform-mac7\n")


@pytest.mark.parametrize("value,path", [(None, "local"), ("", None), ("/etc/names.csv", "/etc/names.csv")])
def test_machine_names_setting(value, path, monkeypatch):
    monkeypatch.setattr(schedule, "LOCAL_NAMES", "local")
    monkeypatch.setattr(schedule.os.path, "exists", lambda p: p == "local")
    assert schedule.names_path_from_env(value) == path


@pytest.fixture
def names_file(tmp_path, monkeypatch):
    path = tmp_path / "machine-names.csv"
    path.write_text("sheet name,controller name\nmac-a,secret-mac-a-brno\n")
    monkeypatch.setattr(schedule, "MACHINE_NAMES", str(path))
    schedule._names_cache.update(mtime=None, names={}, error=None)
    return path


def test_the_sheet_speaks_the_controllers_names(sheet_text, names_file):
    st = status({"secret-mac-a-brno": ("busy", "adhoc-test-1"), "secret-mac-z": ("free", None)})
    runs = prs(pr("nightly-pde2e-applehv-mac-a-1", "secret-mac-a-brno", start=(6, 22, 1), end=(6, 22, 20), cond="True"))
    data = schedule.overview(st, runs, LABELS, utc(7, 1, 40))
    mac_a = data["machines"][0]
    assert (mac_a["machine"], mac_a["sheet_name"], mac_a["managed"]) == ("secret-mac-a-brno", "mac-a", True)
    assert kinds(data["conflicts"]) == [("held", "secret-mac-a-brno")]  # as the machine cards name it
    assert "secret-mac-a-brno" in data["upcoming"]
    assert data["results"]["secret-mac-a-brno|{}".format(EVENING)]["name"] == "nightly-pde2e-applehv-mac-a-1"
    assert data["controller_only"] == ["secret-mac-z"]
    assert data["names_error"] is None
    # the controller's machine that isn't on the sheet gets a row of its own, after the sheet's
    assert [(m["machine"], m["on_sheet"]) for m in data["machines"]][-2:] == [("linux-a", True), ("secret-mac-z", False)]


def test_runs_on_machines_off_the_sheet_show_as_unscheduled(sheet_text):
    st = status({"mac-a": ("free", None), "mac-10": ("free", None)})
    runs = prs(pr("kde2e-mac10-nightly-202612062100", "mac-10", start=(6, 21), end=(6, 21, 40), cond="False", reason="Failed"))
    data = schedule.overview(st, runs, LABELS, utc(7, 1, 40))
    assert [(u["machine"], u["run"]["name"], u["run"]["result"]) for u in data["unscheduled"]] == [
        ("mac-10", "kde2e-mac10-nightly-202612062100", "failed")]


def test_machines_only_the_runs_name_get_rows_too(sheet_text):
    st = status({"mac-a": ("free", None)})
    runs = prs(pr("pde2e-podman-stable-rhel-azure-1", "rhel-azure", start=(6, 23), end=(7, 0), cond="True"),
               pr("adhoc-queued", "win-azure", created=(6, 23), pending=True),        # hasn't used a machine yet
               pr("adhoc-yesterday", "old-azure", start=(5, 23), end=(6, 0), cond="True"))
    data = schedule.overview(st, runs, LABELS, utc(7, 1, 40))
    azure = data["machines"][-1]
    assert (azure["machine"], azure["on_sheet"], azure["managed"]) == ("rhel-azure", False, False)
    assert [m["machine"] for m in data["machines"]].count("win-azure") == 0
    assert [u["machine"] for u in data["unscheduled"]] == ["rhel-azure"]
    assert data["controller_only"] == []  # it isn't the controller's, so it's no sign of a missing name pair


def test_runs_without_a_machine_label_get_a_row_of_their_own(sheet_text):
    st = status({"mac-a": ("free", None)})
    runs = prs(pr("gha-workflow-results-upload-x1", start=(7, 6, 30), end=(7, 6, 31), cond="True"),
               pr("rhbpd-e2e-nolabel", start=(7, 2, 1), end=(7, 2, 9), cond="True"))       # fills its slot
    data = schedule.overview(st, runs, LABELS, utc(7, 10))
    last = data["machines"][-1]
    assert (last["machine"], last["on_sheet"], last["managed"]) == (schedule.NO_MACHINE, False, None)
    assert [(u["machine"], u["run"]["name"]) for u in data["unscheduled"]] == [
        (schedule.NO_MACHINE, "gha-workflow-results-upload-x1")]
    assert schedule.NO_MACHINE not in [m["machine"] for m in schedule.overview(st, {}, LABELS, utc(7, 10))["machines"]]


def test_a_broken_names_file_is_reported(sheet_text, names_file):
    names_file.write_text("just-one-column\n")
    data = schedule.overview(status({}), {}, LABELS, utc(7, 12))
    assert "machine-names.csv" in data["names_error"]
    assert data["machines"][0]["machine"] == "mac-a"


# ---------------- overview & endpoint ----------------

def test_overview_marks_unmanaged_machines_and_includes_everything(sheet_text):
    st = status({"mac-a": ("busy", "adhoc-test-1"), "mac-b": ("free", None)})
    data = schedule.overview(st, {}, LABELS, utc(7, 1, 40))  # 01:40 GMT
    assert data["url_set"] and data["error"] is None
    assert data["in_night"] and data["now_minute"] == ONE_FORTY
    assert data["night"] == data["current_night"] == "2026-12-06"
    assert {m["machine"]: m["managed"] for m in data["machines"]} == {
        "mac-a": True, "mac-b": True, "mac-c": False, "linux-a": False}
    assert kinds(data["conflicts"]) == [("held", "mac-a")]
    assert data["upcoming"]["mac-a"]["minutes_until"] == 20
    assert data["runs_known"] is True and data["results"] == {} and data["unscheduled"] == []


def test_overview_in_the_afternoon_counts_down_to_tonight(sheet_text):
    data = schedule.overview(status({}), {}, LABELS, utc(7, 12))
    assert data["night"] == "2026-12-07" and data["now_minute"] == 12 * 60 and not data["in_night"]
    assert data["upcoming"]["mac-a"]["minutes_until"] == 10 * 60


def test_overview_in_the_morning_after_counts_down_to_tonight(sheet_text):
    data = schedule.overview(status({}), {}, LABELS, utc(7, 10))
    assert data["night"] == "2026-12-06" and not data["in_night"]
    assert data["upcoming"]["mac-a"]["minutes_until"] == 12 * 60


def test_overview_of_a_past_night_has_its_runs_and_no_warnings(sheet_text):
    st = status({"mac-a": ("busy", "adhoc-test-1")})
    runs = prs(pr("rhbpd-e2e-1", "linux-a", start=(5, 2, 1), end=(5, 2, 30), cond="True"))
    data = schedule.overview(st, runs, LABELS, utc(7, 1, 40), night=date(2026, 12, 4))
    assert data["night"] == "2026-12-04" and data["current_night"] == "2026-12-06"
    assert data["now_minute"] is None and data["conflicts"] == [] and data["upcoming"] == {}
    assert data["results"]["linux-a|{}".format(MORNING + 120)]["name"] == "rhbpd-e2e-1"


def test_overview_says_unknown_when_the_machine_configmap_cant_be_read(sheet_text):
    data = schedule.overview(status({}), None, LABELS, utc(7, 12))
    assert {m["managed"] for m in data["machines"]} == {None}
    assert data["runs_known"] is False


def test_overview_without_a_sheet():
    data = schedule.overview(status({}), {}, LABELS, utc(7, 12))
    assert data["url_set"] is False and data["jobs"] == [] and data["conflicts"] == []
    assert data["nights"] == [] and data["results"] == {}


@pytest.fixture
def stub_state(monkeypatch):
    state = {"status": status({"mac-a": ("free", None)}), "prs": {}}
    monkeypatch.setattr(web, "cached_state", lambda: (state["status"], state["prs"]))
    return state


def test_endpoint_serves_the_schedule(sheet_text, stub_state):
    body = web.app.test_client().get("/api/schedule").json
    assert body["url_set"] is True and len(body["jobs"]) == 7 and len(body["machines"]) == 4
    assert body["now_minute"] is not None and body["night"] == body["current_night"]


def test_endpoint_serves_an_earlier_night(sheet_text, stub_state):
    body = web.app.test_client().get("/api/schedule?night=2026-12-01").json
    assert body["night"] == "2026-12-01" and body["conflicts"] == []


@pytest.mark.parametrize("night", ["yesterday", "2026-13-01", "2999-01-01"])
def test_endpoint_refuses_odd_nights(sheet_text, stub_state, night):
    assert web.app.test_client().get("/api/schedule?night=" + night).status_code == 400


def test_the_status_cache_keeps_the_pipelineruns_for_the_schedule(sheet_text, monkeypatch):
    monkeypatch.setattr(web, "get_pipelineruns", lambda: {})
    monkeypatch.setattr(web, "build_status", lambda runs: status({}))
    _, runs = web.cached_state()
    assert runs == {}


# ---------------- why a run failed ----------------

TASKRUNS = """[
  {"task": "provision", "start": "2026-12-07T02:01:00Z", "status": "True", "reason": "Succeeded", "message": "ok"},
  {"task": "e2e", "start": "2026-12-07T02:10:00Z", "status": "False", "reason": "Failed",
   "message": "\\"step-run\\" exited with code 1"},
  {"task": "cleanup", "start": "2026-12-07T02:05:00Z", "status": "False", "reason": "TaskRunTimeout", "message": "%s"}
]""" % ("x" * 2000)


@pytest.fixture
def oc_calls(stub_state, monkeypatch):
    calls = []
    monkeypatch.setattr(web.runcmd, "run_cmd", lambda cmd: calls.append(cmd) or (0, TASKRUNS, ""))
    stub_state["prs"] = prs(pr("rhbpd-e2e-1", "linux-a", start=(7, 2), end=(7, 2, 30), cond="False", reason="Failed"))
    return calls


def test_failure_lists_the_failed_tasks_in_order(oc_calls):
    body = web.app.test_client().get("/api/runs/rhbpd-e2e-1/failure").json
    assert body["result"] == "failed" and body["error"] is None
    assert [(t["task"], t["reason"]) for t in body["tasks"]] == [("cleanup", "TaskRunTimeout"), ("e2e", "Failed")]
    assert body["tasks"][1]["message"] == '"step-run" exited with code 1'
    assert len(body["tasks"][0]["message"]) <= web.MESSAGE_LIMIT + 1
    assert "tekton.dev/pipelineRun=rhbpd-e2e-1 " in oc_calls[0]


def test_failure_of_a_finished_run_is_asked_for_once(oc_calls):
    client = web.app.test_client()
    client.get("/api/runs/rhbpd-e2e-1/failure")
    client.get("/api/runs/rhbpd-e2e-1/failure")
    assert len(oc_calls) == 1


@pytest.mark.parametrize("name,code", [("Bad;rm -rf", 400), ("-flag", 400), ("not-in-namespace", 404)])
def test_failure_checks_the_run_name_before_any_oc_call(oc_calls, name, code):
    assert web.app.test_client().get("/api/runs/{}/failure".format(name)).status_code == code
    assert oc_calls == []


def test_failure_when_oc_fails(oc_calls, monkeypatch):
    monkeypatch.setattr(web.runcmd, "run_cmd", lambda cmd: (0, "", ""))  # oc failed, jq read nothing
    body = web.app.test_client().get("/api/runs/rhbpd-e2e-1/failure").json
    assert body["tasks"] == [] and "TaskRuns" in body["error"]
