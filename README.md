# concurrency-control

Keeps the QE team's shared test machines to one PipelineRun at a time, and shows
what's happening on a dashboard.

PipelineRuns that need a machine are created **pending**
(`spec.status: PipelineRunPending`) with the machine in a label. Every minute the
controller (`control.py`) looks at the pending runs, and when the machines a run
needs are free it marks them busy and starts the run. When the run finishes it
frees them again.

## How it works

The controller keeps its state in two ConfigMaps in its namespace:

| ConfigMap (setting) | What's in it |
|---|---|
| `MACHINE_CM` | one key per machine, value `free` or `busy` (anything else, e.g. `maintenance`, keeps runs off it) |
| `PIPELINE_CM` | which run holds which machine: `wait_finish_runs` and `wait_finish_task` |

A run names its machines in two labels:

- `LABEL_MACHINE_PR` (e.g. `tester`): the machine for the whole run. It's freed when
  the run finishes.
- `LAEBL_MACHINE_TASK` (e.g. `builder`, optional): a second machine. It's freed as
  soon as the task `LABEL_TASK` (e.g. `build-installer`) finishes. The setting really is
  spelled `LAEBL`.

When a run starts, the controller writes an "occupied by" message to the machine's
MOTD over SSH, and clears it when the machine is freed (`inform.py`).

Before starting a run, the controller also logs in to its machines and checks that
nothing is running there (`probe.py`): no test VM (vfkit, krunkit, qemu, Hyper-V,
WSL, gvproxy) and no other pipeline SSH session. A machine that looks in use keeps
the run pending; one that can't be checked doesn't. The same check runs on every
machine every `PROBE_INTERVAL` seconds for the dashboard.

A machine must be a key in `MACHINE_CM`, or runs that need it wait forever (the
dashboard's queue shows it as `missing`). Add a new machine with
`oc set data cm <MACHINE_CM> <machine>=free`. Also mount its SSH secret into the
Deployment at `/opt/<machine>/` (`host`, `username`, `id_rsa`).

## The live deployment

The controller runs as `deployment/concurrency-control` in the team's pipelines namespace
(`<namespace>` below) on the team's cluster (`<cluster-api-url>`), from the image `quay.io/crc-org/concurrency:v0.1` with
`imagePullPolicy: Always`. Its manifests aren't in this repo: the Deployment and the
ConfigMaps exist only on the cluster.

Because of `Always`, whatever is pushed to `:v0.1` goes live the next time the pod is
recreated (a crash, a node drain, an upgrade), not when someone chooses. So `make push`,
which pushes `:v0.1`, is effectively a deploy. To release on purpose, push a new tag
(`make push VERSION=v0.2`), then switch the Deployment to it with `oc set image`. To try
a build, push it to your own repository (`make push REGISTRY=quay.io/<you>`).

The Deployment has no Service or Route, so the dashboard isn't reachable from outside
the cluster. To open it, run `oc port-forward deploy/concurrency-control 8080:8080` and go
to http://localhost:8080. To give it a URL, run `oc expose deploy/concurrency-control
--port=8080`, then `oc create route edge concurrency-control --service=concurrency-control`.
The dashboard has no login, so anyone who can reach the Route can see it.

Its settings:

```
NAMESPACE=<namespace>
MACHINE_CM=machine-status-config
PIPELINE_CM=monitor-pipeline
LABEL_MACHINE_PR=tester
LAEBL_MACHINE_TASK=builder
LABEL_TASK=build-installer
```

## Settings

All environment variables.

| Variable | Default | What it does |
|---|---|---|
| `NAMESPACE` | | the namespace the controller works in |
| `MACHINE_CM` | | the machine status ConfigMap |
| `PIPELINE_CM` | | the ConfigMap with which run holds which machine |
| `LABEL_MACHINE_PR` | | the run's machine label |
| `LAEBL_MACHINE_TASK` | | the label for a second machine, held until `LABEL_TASK` finishes |
| `LABEL_TASK` | | the task that frees the second machine |
| `SCHEDULE_URL` | `timesheet.csv` | the schedule: a path, a Google Sheet link shared as "anyone with the link", or a published CSV link; `""` turns it off |
| `MACHINE_NAMES` | `machine-names.csv` | pairs the sheet's machine names with the controller's; `""` turns it off |
| `PROBE_INTERVAL` | `300` | seconds between machine checks over SSH; `0` turns the background checks off |
| `PROBE_HOLD` | `1` | `0`: show what the checks find, but don't hold runs |
| `PROBE_PROCESSES` | see `probe.py` | the processes that count as a running test VM, comma-separated, `*` allowed |
| `LOG_FOLDER` | `/var/log/app/` | where `info.log`, `warning.log` and `error.log` go |

## The dashboard

`web.py` serves the dashboard on port 8080 and a JSON API under `/api/`. `control.py`
starts it in a thread, so the deployed controller serves it too. It shows:

- the machines, with their status, the run holding them and what the last SSH check found;
- running and queued runs, and why a queued run waits;
- the schedule, one day at a time, as a timeline or a table: what ran in each slot (passed, failed
  with the failed tasks, cancelled), runs that weren't on the schedule, and warnings when
  a busy machine's slot is coming up;
- the controller's log.

### Run it on your laptop

It only reads (`oc get`), using your current `oc` login and project. It needs Python 3.9+
with Flask, Node 22, and pnpm.

```sh
oc login --web <cluster-api-url> && oc project <namespace>
make frontend   # builds the dashboard into web_dist/
NAMESPACE=<namespace> MACHINE_CM=machine-status-config PIPELINE_CM=monitor-pipeline \
LABEL_MACHINE_PR=tester LAEBL_MACHINE_TASK=builder LABEL_TASK=build-installer \
LOG_FOLDER=/tmp/cc-logs python3 web.py
# http://localhost:8080
```

Run on a laptop, it doesn't check the machines over SSH: only the pod has their keys.
"Failed to get configmap" in the log usually means your `oc` login has expired (tokens
last about a day): log in again.

To work on the frontend, run `web.py` as above and `cd frontend && pnpm dev`. That serves
the dashboard on port 5173 with live reload and forwards `/api` to port 8080.

### The schedule

The schedule is the QE team's schedule sheet, exported as CSV to `timesheet.csv`: a row per
machine, a column per start time (GMT). A run fills a slot when its name starts with the
cell's text and it ran on that machine. To update it, export the sheet's tab over
`timesheet.csv`, or point `SCHEDULE_URL` at the sheet.

The sheet calls machines `dev-platform-mac7`, while the runs' labels say
`secret-mac-7-brno`. `machine-names.csv` pairs them (`sheet name,controller name`). The
dashboard lists the names it can't pair under the schedule.

## Build and test

```sh
make test    # pytest and the frontend tests
make build   # podman build -t quay.io/crc-org/concurrency:v0.1 .
make push
```

The image builds the frontend in a Node stage, then copies the Python files,
`timesheet.csv`, `machine-names.csv` and the built dashboard into a UBI image with
`oc`, `tkn` and `jq`.

The tests never call a cluster or log in to a machine: `oc` and SSH are replaced with stubs.
