// What web.py's endpoints return. Keep in step with web.py and schedule.py.

// ---------------------------------------------------------------- /api/status

/** "run": held until the PipelineRun finishes; "task": a second machine held until LABEL_TASK finishes. */
export type HoldUntil = "run" | "task";

export interface HeldBy {
  run: string;
  until: HoldUntil;
  start: string | null; // ISO time the run started
}

/** What the controller found when it last looked into the machine over SSH (probe.py). */
export interface MachineCheck {
  checked_at: string;
  in_use: boolean | null; // null: couldn't tell (see error, or sessions null)
  sessions: number | null; // other pipeline SSH sessions; null when they can't be told
  vms: string[]; // test VM processes running
  why: string | null; // "1 pipeline SSH session; running: vfkit"
  error: string | null; // "couldn't check: ..."
}

export interface Machine {
  name: string;
  status: string; // "free" | "busy" | anything else someone set by hand
  held_by: HeldBy | null;
  check?: MachineCheck | null; // null until it's been looked into (never, when web.py runs alone)
}

export interface Run {
  name: string;
  machines: { name: string; until: HoldUntil }[];
  start: string | null;
  reason: string | null;
}

export interface PendingRun {
  name: string;
  created: string | null;
  machines: { name: string; status: string | null }[]; // what its labels ask for
  held?: string | null; // why the controller holds it although its machines are free: one looks in use
}

export interface Status {
  namespace: string;
  task_label: string;
  generated_at: string;
  machines: Machine[];
  runs: Run[];
  pending: PendingRun[];
  errors: string[];
  checks?: { on: boolean; interval: number; hold: boolean }; // looking into the machines over SSH
}

// -------------------------------------------------------------- /api/schedule

/**
 * Minutes count from midnight of the evening the night starts, so 01:00 is 1500.
 * machine is the controller's name for it (the PipelineRun label, as in Status); sheet_name the sheet's.
 */
export interface Job {
  machine: string;
  sheet_name: string;
  hardware: string;
  job: string; // a PipelineRun name prefix
  start_minute: number;
  end_minute: number;
  gmt_start?: number; // on a local day (lib/day.ts), the sheet's own GMT start minute
}

export interface SheetMachine {
  machine: string; // the controller's name (machine-names.csv maps the sheet's to it)
  sheet_name: string;
  hardware: string;
  managed: boolean | null; // null: the machine configmap couldn't be read
  on_sheet: boolean; // false: a machine the sheet doesn't have (the controller's, or one a run names), or NO_MACHINE
}

/** The row for runs without a machine label (schedule.NO_MACHINE in web.py). */
export const NO_MACHINE = "no machine label";

export interface Upcoming {
  current: Job | null;
  next: Job;
  minutes_until: number;
}

interface ConflictBase {
  machine: string;
  job: string;
  start_minute: number;
  minutes_until: number; // 0: the slot is now
}

export type Conflict =
  | (ConflictBase & { kind: "held"; run: string })
  | (ConflictBase & { kind: "queued"; run: string })
  | (ConflictBase & { kind: "status"; status: string });

/** How a PipelineRun ended (or that it hasn't), from its Succeeded condition. */
export type RunResult = "succeeded" | "failed" | "cancelled" | "running" | "pending";

/** A PipelineRun on a night; its minutes are on that night's axis. */
export interface RunInfo {
  name: string;
  result: RunResult;
  reason: string | null; // the condition's reason: Succeeded, Failed, PipelineRunTimeout, Cancelled, ...
  start: string | null; // ISO times
  end: string | null; // null while it runs; end_minute is then "now"
  start_minute: number;
  end_minute: number;
}

/** A run on one of the sheet's machines that didn't fill any of its slots. */
export interface UnscheduledRun {
  machine: string;
  run: RunInfo;
}

/** A night to look back at: the date of its evening (nights run noon to noon GMT). */
export interface NightOption {
  date: string; // "2026-12-06"
  runs: number;
}

export interface Schedule {
  url_set: boolean;
  source: string | null;
  fetched_at: number | null; // unix seconds
  error: string | null;
  machines: SheetMachine[];
  slots: number[];
  night_end?: number; // missing when there's no sheet
  jobs: Job[];
  now_minute: number | null;
  in_night: boolean;
  upcoming: Record<string, Upcoming>; // empty for a past night
  conflicts: Conflict[]; // empty for a past night
  night: string | null; // the night shown
  current_night: string | null;
  nights: NightOption[]; // newest first, the current one always
  runs_known: boolean; // false: the PipelineRuns couldn't be listed, so a slot without a run says nothing
  axis: { start: number; end: number } | null; // the night, stretched for runs outside it
  results: Record<string, RunInfo>; // slotKey(job) -> the run that filled the slot
  unscheduled: UnscheduledRun[];
  controller_only: string[]; // the controller's machines that aren't on the sheet
  names_error: string | null; // machine-names.csv couldn't be read
}

// ------------------------------------------------------ /api/runs/<name>/failure

export interface FailedTask {
  task: string; // the pipeline's task name
  reason: string | null;
  message: string | null;
}

export interface RunFailure {
  run: string;
  result: RunResult;
  reason: string | null;
  message: string | null; // the PipelineRun's own, e.g. "Tasks Completed: 3 (Failed: 1, ...)"
  tasks: FailedTask[];
  error: string | null;
}

// ------------------------------------------------------------------ /api/logs

export type LogLevel = "INFO" | "WARNING" | "ERROR";

export interface LogEntry {
  time: string; // "2026-12-04 13:43:01,100"
  level: string; // a LogLevel, or CRITICAL
  message: string;
}

export interface Logs {
  entries: LogEntry[];
  missing: LogLevel[];
}
