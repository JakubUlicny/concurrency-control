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
from pathlib import Path

import pytest

import schedule
import web

FIXTURE = Path(__file__).parent / "schedule.csv"
EVENING = 22 * 60          # 22:00 on the night's first day
MORNING = 24 * 60          # 00:00, the morning after


@pytest.fixture(autouse=True)
def fresh_caches():
    schedule._cache.update(at=0.0, sheet=None, tried=0.0, error=None)
    web._status_cache.update(at=0.0, data=None)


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

@pytest.mark.parametrize("utc,expected", [
    ((22, 0), (EVENING, True)),
    ((23, 59), (EVENING + 119, True)),
    ((1, 0), (MORNING + 60, True)),        # past midnight: on the axis after 24:00
    ((3, 29), (MORNING + 209, True)),      # just before the night ends
    ((3, 30), (3 * 60 + 30, False)),       # the night is over; tonight is ahead
    ((12, 0), (12 * 60, False)),
])
def test_night_minute(utc, expected):
    assert schedule.night_minute(parsed(), utc[0] * 60 + utc[1]) == expected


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


# ---------------- overview & endpoint ----------------

def test_overview_marks_unmanaged_machines_and_includes_everything(sheet_text):
    st = status({"mac-a": ("busy", "adhoc-test-1"), "mac-b": ("free", None)})
    data = schedule.overview(st, 1 * 60 + 40)  # 01:40 GMT
    assert data["url_set"] and data["error"] is None
    assert data["in_night"] and data["now_minute"] == ONE_FORTY
    assert {m["machine"]: m["managed"] for m in data["machines"]} == {
        "mac-a": True, "mac-b": True, "mac-c": False, "linux-a": False}
    assert kinds(data["conflicts"]) == [("held", "mac-a")]
    assert data["upcoming"]["mac-a"]["minutes_until"] == 20


def test_overview_says_unknown_when_the_machine_configmap_cant_be_read(sheet_text):
    data = schedule.overview(status({}), 12 * 60)
    assert {m["managed"] for m in data["machines"]} == {None}


def test_overview_without_a_sheet():
    data = schedule.overview(status({}), 12 * 60)
    assert data["url_set"] is False and data["jobs"] == [] and data["conflicts"] == []


def test_endpoint_serves_the_schedule(sheet_text, monkeypatch):
    monkeypatch.setattr(web, "build_status", lambda: status({"mac-a": ("free", None)}))
    body = web.app.test_client().get("/api/schedule").json
    assert body["url_set"] is True and len(body["jobs"]) == 7 and len(body["machines"]) == 4
    assert body["now_minute"] is not None
