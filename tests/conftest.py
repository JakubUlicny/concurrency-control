"""Shared test setup. Nothing here talks to a real cluster: running oc fails,
and the modules read their settings from the environment set below."""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TMP = Path(tempfile.mkdtemp(prefix="concurrency-control-tests-"))

# modules read these at import time; log.py would otherwise write to /var/log/app
os.environ.update({
    "LOG_FOLDER": str(TMP / "logs"),
    "KUBECONFIG": str(TMP / "kubeconfig"),
    "NAMESPACE": "ci",
    "MACHINE_CM": "machine-status",
    "PIPELINE_CM": "pipeline-wait",
    "LABEL_MACHINE_PR": "machine",
    "LAEBL_MACHINE_TASK": "task-machine",
    "LABEL_TASK": "build-installer",
})
# off by default, so tests never read the repo's timesheet.csv; tests set their own source
os.environ["SCHEDULE_URL"] = ""
os.environ["MACHINE_NAMES"] = ""  # nor the repo's machine-names.csv
(TMP / "kubeconfig").write_text("")
# an oc on PATH that always fails, in case a call slips past a stub
(TMP / "bin").mkdir()
(TMP / "bin" / "oc").write_text("#!/bin/sh\necho 'oc is disabled in tests' >&2\nexit 1\n")
(TMP / "bin" / "oc").chmod(0o755)
os.environ["PATH"] = str(TMP / "bin") + os.pathsep + os.environ["PATH"]
sys.path.insert(0, str(ROOT))
