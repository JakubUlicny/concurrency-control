"""The dashboard's status and log endpoints, against stubbed configmap reads."""
import pytest

import configmap
import web


@pytest.fixture(autouse=True)
def fresh_cache():
    web._status_cache.update(at=0.0, data=None, prs=None)


@pytest.fixture
def cluster(monkeypatch):
    """Stub every cluster read web.py makes; tests change the dict to shape the answers."""
    data = {
        "machines": {"mac-1": "busy", "mac-2": "busy", "mac-3": "free", "rhel-1": "maintenance"},
        "runs": [("run-a", "mac-1")],
        "tasks": [("run-a", "mac-2")],
        "prs": {
            "run-a": {"name": "run-a", "created": "2026-12-04T01:00:00Z", "spec_status": None,
                      "labels": {}, "start": "2026-12-04T01:01:00Z", "reason": "Running"},
            "run-b": {"name": "run-b", "created": "2026-12-04T01:30:00Z", "spec_status": "PipelineRunPending",
                      "labels": {"machine": "mac-1", "task-machine": "mac-3"}, "start": None, "reason": None},
            "run-c": {"name": "run-c", "created": "2026-12-04T01:20:00Z", "spec_status": "PipelineRunPending",
                      "labels": {}, "start": None, "reason": None},
        },
    }
    monkeypatch.setattr(configmap, "get_all_machine_statuses", lambda: data["machines"])
    monkeypatch.setattr(configmap, "get_wait_finish_runs", lambda: data["runs"])
    monkeypatch.setattr(configmap, "get_wait_finish_task", lambda: data["tasks"])
    monkeypatch.setattr(web, "get_pipelineruns", lambda: data["prs"])
    return data


def test_status_joins_machines_runs_and_the_queue(cluster):
    body = web.app.test_client().get("/api/status").json
    assert body["errors"] == []
    held = {m["name"]: m["held_by"] for m in body["machines"]}
    assert held["mac-1"] == {"run": "run-a", "until": "run", "start": "2026-12-04T01:01:00Z"}
    assert held["mac-2"]["until"] == "task"
    assert held["mac-3"] is None
    assert body["runs"] == [{"name": "run-a", "start": "2026-12-04T01:01:00Z", "reason": "Running",
                             "machines": [{"name": "mac-1", "until": "run"}, {"name": "mac-2", "until": "task"}]}]
    # oldest first; a run without machine labels is listed with no machines
    assert [p["name"] for p in body["pending"]] == ["run-c", "run-b"]
    assert body["pending"][1]["machines"] == [{"name": "mac-1", "status": "busy"}, {"name": "mac-3", "status": "free"}]


def test_status_reports_what_it_couldnt_read(cluster, monkeypatch):
    cluster["machines"] = {}
    monkeypatch.setattr(web, "get_pipelineruns", lambda: None)

    def broken():  # `oc | jq` gives empty output when oc fails, and literal_eval raises
        raise SyntaxError("invalid syntax")
    monkeypatch.setattr(configmap, "get_wait_finish_runs", broken)

    resp = web.app.test_client().get("/api/status")
    assert resp.status_code == 200
    errors = " ".join(resp.json["errors"])
    assert "machine statuses" in errors and "running pipelines" in errors and "PipelineRuns" in errors


def test_unset_settings_are_named_and_not_queried(cluster, monkeypatch):
    monkeypatch.setattr(configmap, "MACHINE_STATUS_CM", None)
    monkeypatch.setattr(configmap, "PIPELINE_CM", None)
    called = []
    monkeypatch.setattr(configmap, "get_all_machine_statuses", lambda: called.append("cm") or {})
    body = web.app.test_client().get("/api/status").json
    assert called == []  # no `oc get cm None`
    assert "Not set: MACHINE_CM, PIPELINE_CM" in body["errors"][0]
    assert body["machines"] == [] and body["runs"] == []


def test_status_is_cached_between_viewers(cluster, monkeypatch):
    calls = []
    monkeypatch.setattr(configmap, "get_all_machine_statuses", lambda: calls.append(1) or cluster["machines"])
    client = web.app.test_client()
    client.get("/api/status")
    client.get("/api/status")
    assert len(calls) == 1


def write_logs(tmp_path, monkeypatch, info="", warning="", error=""):
    files = {}
    for level, text in (("INFO", info), ("WARNING", warning), ("ERROR", error)):
        if text is None:
            continue
        path = tmp_path / (level.lower() + ".log")
        path.write_text(text)
        files[level] = str(path)
    for level in ("INFO", "WARNING", "ERROR"):
        files.setdefault(level, str(tmp_path / "missing" / level))
    monkeypatch.setattr(web, "LOG_FILES", files)


def test_logs_merge_the_three_files_in_time_order(tmp_path, monkeypatch):
    write_logs(tmp_path, monkeypatch,
               info="2026-12-04 10:00:00,100 - INFO - first\n2026-12-04 10:00:02,000 - INFO - third\n",
               warning="2026-12-04 10:00:01,000 - WARNING - second\n",
               error="2026-12-04 10:00:03,000 - ERROR - fourth\n")
    body = web.app.test_client().get("/api/logs").json
    assert [(e["level"], e["message"]) for e in body["entries"]] == [
        ("INFO", "first"), ("WARNING", "second"), ("INFO", "third"), ("ERROR", "fourth")]
    assert body["missing"] == []


def test_multiline_messages_stay_one_entry(tmp_path, monkeypatch):
    # logger.info("\nWAIT_FINISH_RUNS:") and logger.info("\n\nsleep 1 minute\n")
    write_logs(tmp_path, monkeypatch, info=(
        "2026-12-04 10:00:00,000 - INFO - \nWAIT_FINISH_RUNS:\n"
        "2026-12-04 10:00:01,000 - INFO - \n\nsleep 1 minute\n\n"))
    entries = web.app.test_client().get("/api/logs").json["entries"]
    assert [e["message"] for e in entries] == ["WAIT_FINISH_RUNS:", "sleep 1 minute"]


def test_missing_log_files_are_reported(tmp_path, monkeypatch):
    write_logs(tmp_path, monkeypatch, info="2026-12-04 10:00:00,000 - INFO - hi\n", warning=None, error=None)
    body = web.app.test_client().get("/api/logs").json
    assert body["missing"] == ["WARNING", "ERROR"]


def test_logs_tail_only_the_last_entries(tmp_path, monkeypatch):
    lines = "".join("2026-12-04 10:{:02d}:{:02d},000 - INFO - line {}\n".format(i // 60, i % 60, i) for i in range(500))
    write_logs(tmp_path, monkeypatch, info=lines)
    entries = web.app.test_client().get("/api/logs?limit=10").json["entries"]
    assert len(entries) == 10 and entries[-1]["message"] == "line 499"


def test_tail_lines_reads_from_the_end(tmp_path):
    path = tmp_path / "big.log"
    path.write_text("".join("line {}\n".format(i) for i in range(10000)))
    assert web.tail_lines(str(path), 3, block=64) == ["line 9997", "line 9998", "line 9999"]
    assert web.tail_lines(str(tmp_path / "nope.log"), 3) is None


@pytest.fixture
def web_dist(tmp_path, monkeypatch):
    """A stand-in for the built dashboard (frontend/ isn't built in tests)."""
    monkeypatch.setattr(web, "WEB_DIST", str(tmp_path))
    monkeypatch.setattr(web.app, "static_folder", str(tmp_path))
    return tmp_path


def test_the_built_dashboard_is_served(web_dist):
    (web_dist / "index.html").write_text('<div id="app"></div><script src="/static/assets/app.js"></script>')
    (web_dist / "assets").mkdir()
    (web_dist / "assets" / "app.js").write_text("console.log('hi')")
    client = web.app.test_client()
    page = client.get("/")
    assert page.status_code == 200 and b'id="app"' in page.data
    assert "max-age=0" in page.headers.get("Cache-Control", "")
    assert client.get("/static/assets/app.js").data == b"console.log('hi')"


def test_an_unbuilt_dashboard_says_how_to_build_it(web_dist):
    resp = web.app.test_client().get("/")
    assert resp.status_code == 503 and b"make frontend" in resp.data


def test_a_failed_configmap_read_logs_ocs_reason(monkeypatch, caplog):
    monkeypatch.setattr(configmap.runcmd, "run_cmd", lambda cmd: (
        1, "", "error: You must be logged in to the server (Unauthorized)\n"))
    with caplog.at_level("ERROR", logger=configmap.logger.name):
        assert configmap.get_all_machine_statuses() == {}
    assert "Failed to get configmap machine-status: error: You must be logged in to the server (Unauthorized)" in caplog.text
