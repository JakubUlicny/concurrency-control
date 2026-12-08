// Small, readable API responses for tests. Minutes as in schedule.py: 22:00 is 1320, 02:00 is 1560.
import type { Conflict, Job, Machine, RunInfo, Schedule, Status } from "../api/types";

export const EVENING = 22 * 60;
export const MORNING = 24 * 60;

export function job(machine: string, name: string, start: number, end: number, hardware = ""): Job {
  return { machine, sheet_name: machine, hardware, job: name, start_minute: start, end_minute: end };
}

export function machine(name: string, status: string, run?: string, until: "run" | "task" = "run"): Machine {
  return { name, status, held_by: run ? { run, until, start: "2026-12-04T01:00:00Z" } : null };
}

export function status(overrides: Partial<Status> = {}): Status {
  return {
    namespace: "ci", task_label: "e2e-windows", generated_at: "2026-12-04T01:40:00Z",
    machines: [], runs: [], pending: [], errors: [], ...overrides,
  };
}

/** A night from 22:00 to 03:30 with three machines; now is 01:40 unless given. */
export function schedule(overrides: Partial<Schedule> = {}): Schedule {
  const jobs = [
    job("mac-a", "nightly-pde2e-applehv-mac-a-", EVENING, EVENING + 30, "x64"),
    job("mac-a", "nightly-ocp-darwin-amd64", MORNING + 120, MORNING + 165, "x64"),
    job("mac-b", "pde2e-kubernetes-libkrun-mac-b-", MORNING, MORNING + 120),
  ];
  return {
    url_set: true, source: "timesheet.csv", fetched_at: 1_765_000_000, error: null,
    machines: [
      { machine: "mac-a", sheet_name: "mac-a", hardware: "x64", managed: true, on_sheet: true },
      { machine: "mac-b", sheet_name: "mac-b", hardware: "", managed: true, on_sheet: true },
      { machine: "mac-c", sheet_name: "mac-c", hardware: "", managed: false, on_sheet: true },
    ],
    slots: [EVENING, EVENING + 30, MORNING, MORNING + 120, MORNING + 165],
    night_end: MORNING + 210,
    jobs,
    now_minute: MORNING + 100,
    in_night: true,
    upcoming: {},
    conflicts: [],
    night: "2026-12-06",
    current_night: "2026-12-06",
    nights: [{ date: "2026-12-06", runs: 0 }],
    runs_known: true,
    axis: { start: EVENING, end: MORNING + 210 },
    results: {},
    unscheduled: [],
    controller_only: [],
    names_error: null,
    ...overrides,
  };
}

export const heldConflict: Conflict = {
  kind: "held", machine: "mac-a", job: "nightly-ocp-darwin-amd64", start_minute: MORNING + 120,
  minutes_until: 20, run: "adhoc-test-1",
};

/** A run on the night; times are schedule minutes. */
export function run(name: string, result: RunInfo["result"], start: number, end: number, reason: string | null = null): RunInfo {
  return { name, result, reason, start: "2026-12-06T22:00:00Z", end: result === "running" ? null : "2026-12-06T23:00:00Z", start_minute: start, end_minute: end };
}
