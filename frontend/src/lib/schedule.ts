import type { Conflict, Job, RunInfo, RunResult, Schedule } from "../api/types";
import { sameSlot } from "./conflicts";
import { clock, duration } from "./time";

/** "" is a scheduled job that's still ahead (or it's daytime and the whole night is). */
export type JobState = "conflict" | "now" | "past" | "";

export const STATE_LABEL: Record<JobState, string> = { conflict: "conflict", now: "now", past: "done", "": "" };

// ------------------------------------------------------------------- groups

/**
 * Jobs are colored by product, from their name; the first match wins. Each group's color is
 * fixed by its place in this list (tokens.css: --group-<key>), never by which jobs are on screen.
 * Three groups is what the categorical palette keeps safe for color-blind viewers when any two
 * can sit side by side; a fourth would need a different encoding, not just another color.
 */
export const JOB_GROUPS = [
  { key: "microshift", label: "MicroShift", match: /microshift/ },
  { key: "openshift", label: "OpenShift", match: /(^|-)ocp(-|$)/ },
  { key: "podman", label: "Podman Desktop", match: /podman-desktop|pde2e|rhbpd/ },
] as const;

export type JobGroupKey = (typeof JOB_GROUPS)[number]["key"] | "other";

export const GROUP_LABEL: Record<JobGroupKey, string> = {
  ...(Object.fromEntries(JOB_GROUPS.map((g) => [g.key, g.label])) as Record<(typeof JOB_GROUPS)[number]["key"], string>),
  other: "Other",
};

export function jobGroup(name: string): JobGroupKey {
  return JOB_GROUPS.find((g) => g.match.test(name))?.key ?? "other";
}

/** The groups that appear in the schedule, in the fixed order (for the legend). */
export function groupsInUse(schedule: Schedule): JobGroupKey[] {
  const used = new Set(schedule.jobs.map((j) => jobGroup(j.job)));
  return ([...JOB_GROUPS.map((g) => g.key), "other"] as JobGroupKey[]).filter((k) => used.has(k));
}

/** A night other than the current one: everything on it is over, and it has no conflicts. */
export function isPastNight(schedule: Schedule): boolean {
  // ISO dates compare as strings; a day ahead isn't past (its slots haven't come yet)
  return !!schedule.night && !!schedule.current_night && schedule.night < schedule.current_night;
}

export function jobState(schedule: Schedule, job: Job): JobState {
  if (schedule.conflicts.some((c) => sameSlot(c, job))) return "conflict";
  if (isPastNight(schedule)) return "past";
  const now = schedule.now_minute;
  if (now == null) return "";
  if (job.start_minute <= now && now < job.end_minute) return "now";
  if (job.end_minute <= now) return "past"; // also the morning after, once the night is over
  return "";
}

// ------------------------------------------------------------------- results

/** What happened in a slot: the result of the run that filled it, or "missed" once it's over without one. */
export type Outcome = RunResult | "missed";

/** Each outcome has its own symbol, so it never depends on color alone. */
export const OUTCOME: Record<Outcome, { icon: string; label: string }> = {
  succeeded: { icon: "✓", label: "passed" },
  failed: { icon: "✗", label: "failed" },
  cancelled: { icon: "⊘", label: "cancelled" },
  running: { icon: "▶", label: "running" },
  pending: { icon: "◷", label: "queued" },
  missed: { icon: "○", label: "no run found" },
};

export const OUTCOME_ORDER: Outcome[] = ["succeeded", "failed", "cancelled", "running", "pending", "missed"];

/** The key of schedule.results, as schedule.py builds it. */
export const slotKey = (job: Job) => `${job.machine}|${job.start_minute}`;

export function slotRun(schedule: Schedule, job: Job): RunInfo | null {
  return schedule.results[slotKey(job)] ?? null;
}

export function slotOutcome(schedule: Schedule, job: Job, state: JobState = jobState(schedule, job)): Outcome | null {
  const run = slotRun(schedule, job);
  if (run) return run.result;
  // without the PipelineRun list, a slot without a run proves nothing
  return state === "past" && schedule.runs_known ? "missed" : null;
}

// reasons that only repeat the result aren't worth showing
const PLAIN_REASONS = new Set(["Succeeded", "Completed", "Failed", "Running", "Started", "PipelineRunPending", "Cancelled"]);
const REASON_TEXT: Record<string, string> = { PipelineRunTimeout: "timed out", StoppedRunFinally: "stopped", CancelledRunFinally: "cancelled" };

/** Why a run ended, when it says more than its result: "timed out". */
export function runReason(run: RunInfo): string | null {
  const r = run.reason;
  return r && !PLAIN_REASONS.has(r) ? (REASON_TEXT[r] ?? r) : null;
}

/** When a run ran, on the day's clock: "ran 23:31–23:44 (13m)", "running since 02:25 (45m)", "queued since 03:05". */
export function runWhen(run: RunInfo): string {
  const took = duration(run.end_minute - run.start_minute);
  if (run.result === "pending") return `queued since ${clock(run.start_minute)}`;
  if (run.result === "running") return `running since ${clock(run.start_minute)} (${took})`;
  return `ran ${clock(run.start_minute)}–${clock(run.end_minute)} (${took})`;
}

/** Whether a run's failure is worth asking web.py about. */
export const hasFailure = (run: RunInfo | null) => run?.result === "failed" || run?.result === "cancelled";

/** The outcomes that appear on the night (for the legend). */
export function outcomesInUse(schedule: Schedule): Outcome[] {
  const used = new Set<Outcome>(schedule.unscheduled.map((u) => u.run.result));
  for (const job of schedule.jobs) {
    const o = slotOutcome(schedule, job);
    if (o) used.add(o);
  }
  return OUTCOME_ORDER.filter((o) => used.has(o));
}

/** Job indexes (into schedule.jobs) per machine, in start order. */
export function jobsByMachine(schedule: Schedule): Map<string, number[]> {
  const by = new Map<string, number[]>();
  schedule.jobs.forEach((job, i) => {
    const list = by.get(job.machine) ?? [];
    list.push(i);
    by.set(job.machine, list);
  });
  return by;
}

// ---------------------------------------------------------------------- list

/** A row of the list view: a slot on the sheet, or a run that wasn't on it. */
export type ListRow =
  | {
      kind: "slot"; key: string; start: number; end: number; job: Job; group: JobGroupKey;
      state: JobState; run: RunInfo | null; outcome: Outcome | null; conflicts: Conflict[];
    }
  | { kind: "extra"; key: string; start: number; end: number; run: RunInfo; group: JobGroupKey };

export interface ListMachine {
  machine: string;
  sheetName: string;
  onSheet: boolean;
  hardware: string;
  managed: boolean | null;
  rows: ListRow[]; // in time order, the extra runs among the slots
}

/** The list view's machines, in the sheet's order, and the ones with nothing all night (by sheet name). */
export function listMachines(schedule: Schedule): { machines: ListMachine[]; free: string[] } {
  const by = jobsByMachine(schedule);
  const machines: ListMachine[] = [];
  const free: string[] = [];
  for (const m of schedule.machines) {
    const slots = (by.get(m.machine) ?? []).map((i): ListRow => {
      const job = schedule.jobs[i]!;
      const state = jobState(schedule, job);
      return {
        kind: "slot", key: slotKey(job), start: job.start_minute, end: job.end_minute, job, group: jobGroup(job.job), state,
        run: slotRun(schedule, job), outcome: slotOutcome(schedule, job, state),
        conflicts: schedule.conflicts.filter((c) => sameSlot(c, job)),
      };
    });
    const extras = schedule.unscheduled
      .filter((u) => u.machine === m.machine)
      .map((u): ListRow => ({
        kind: "extra", key: `extra|${u.run.name}`, start: u.run.start_minute, end: u.run.end_minute, run: u.run,
        group: jobGroup(u.run.name),
      }));
    const rows = [...slots, ...extras].sort((a, b) => a.start - b.start || (a.kind === "slot" ? -1 : 1));
    if (rows.length) machines.push({ machine: m.machine, sheetName: m.sheet_name, onSheet: m.on_sheet, hardware: m.hardware, managed: m.managed, rows });
    else free.push(m.sheet_name);
  }
  return { machines, free };
}

// ------------------------------------------------------------------- filter

/** What a row can be picked by: its outcome, a conflict, or being a run that wasn't on the sheet. */
export type FilterTag = Outcome | "conflict" | "extra";

export const FILTER_ORDER: FilterTag[] = ["conflict", "failed", "cancelled", "missed", "running", "pending", "succeeded", "extra"];

export const FILTER_LABEL: Record<FilterTag, { icon: string; label: string }> = {
  ...OUTCOME,
  conflict: { icon: "⚠︎", label: "conflicts" },
  extra: { icon: "┆", label: "not on the schedule" },
};

export interface ScheduleQuery {
  text: string; // words that must all appear in the job, run or machine name
  tags: ReadonlySet<FilterTag>; // any of these; none: everything
}

export const NO_QUERY: ScheduleQuery = { text: "", tags: new Set() };

export const isFiltering = (q: ScheduleQuery) => q.text.trim() !== "" || q.tags.size > 0;

export function rowTags(row: ListRow): FilterTag[] {
  if (row.kind === "extra") return ["extra", row.run.result];
  const tags: FilterTag[] = row.conflicts.length ? ["conflict"] : [];
  return row.outcome ? [...tags, row.outcome] : tags;
}

function rowText(machine: ListMachine, row: ListRow): string {
  const names = [machine.machine, machine.sheetName, row.kind === "slot" ? row.job.job : "", row.run?.name ?? ""];
  return names.join(" ").toLowerCase();
}

/** Whether a row of the machine passes the search words and the picked tags. */
export function rowMatchesText(machine: ListMachine, row: ListRow, text: string): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = rowText(machine, row);
  return words.every((w) => haystack.includes(w));
}

export function rowMatches(machine: ListMachine, row: ListRow, q: ScheduleQuery): boolean {
  return rowMatchesText(machine, row, q.text) && (q.tags.size === 0 || rowTags(row).some((t) => q.tags.has(t)));
}

/** The machines with only their matching rows (machines without any left out). */
export function filterMachines(machines: ListMachine[], q: ScheduleQuery): ListMachine[] {
  if (!isFiltering(q)) return machines;
  return machines.map((m) => ({ ...m, rows: m.rows.filter((r) => rowMatches(m, r, q)) })).filter((m) => m.rows.length > 0);
}

/** How many rows each tag would show, among the rows the search words leave (for the filter buttons). */
export function tagCounts(machines: ListMachine[], text: string): { tag: FilterTag; count: number }[] {
  const counts = new Map<FilterTag, number>();
  for (const m of machines) {
    for (const row of m.rows) {
      if (!rowMatchesText(m, row, text)) continue;
      for (const t of rowTags(row)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return FILTER_ORDER.filter((t) => counts.has(t)).map((tag) => ({ tag, count: counts.get(tag)! }));
}

/** Keys ("machine|row key") of the rows that match, for the timeline; null when nothing is filtered. */
export function matchingKeys(schedule: Schedule, q: ScheduleQuery): Set<string> | null {
  if (!isFiltering(q)) return null;
  const keys = new Set<string>();
  for (const m of filterMachines(listMachines(schedule).machines, q)) {
    for (const row of m.rows) keys.add(`${m.machine}|${row.key}`);
  }
  return keys;
}

// ------------------------------------------------------------------ timeline

export interface TimelineOptions {
  pxPerMinute: number; // the track's minimum width; it grows to fill the panel
  charPx: number; // width of one character of a bar's monospace label
}

export const TIMELINE: TimelineOptions = { pxPerMinute: 2.5, charPx: 6.7 }; // a full day is 3600px

export interface Bar {
  index: number; // into schedule.jobs
  job: Job;
  group: JobGroupKey;
  state: JobState;
  run: RunInfo | null; // the run that filled the slot
  outcome: Outcome | null;
  left: number; // % of the track
  width: number;
  /** Where the job's name goes: inside the bar, or right of it, in the free time before the next job. */
  label: { inside: true } | { inside: false; left: number; width: number };
}

/** A run that wasn't on the sheet, drawn at the times it actually ran, in a lane under the slots. */
export interface ExtraBar {
  key: string;
  machine: string;
  run: RunInfo;
  group: JobGroupKey;
  left: number;
  width: number;
  labelInside: boolean;
}

export interface TimelineRow {
  machine: string;
  sheetName: string;
  onSheet: boolean;
  hardware: string;
  managed: boolean | null;
  bars: Bar[];
  extras: ExtraBar[];
}

export interface Timeline {
  minWidthPx: number;
  ticks: { minute: number; left: number }[]; // full hours
  rows: TimelineRow[];
  now: number | null; // % of the track, when now is on it
}

export function layoutTimeline(schedule: Schedule, options: TimelineOptions = TIMELINE): Timeline | null {
  // the axis covers the sheet's night, and more when runs started early or ran late
  const first = schedule.axis?.start ?? schedule.slots[0];
  const end = schedule.axis?.end ?? schedule.night_end;
  if (first == null || end == null) return null;
  const span = end - first;
  const pct = (minute: number) => ((Math.min(Math.max(minute, first), end) - first) / span) * 100;

  const ticks = [];
  for (let t = Math.ceil(first / 60) * 60; t < end; t += 60) ticks.push({ minute: t, left: pct(t) });

  const by = jobsByMachine(schedule);
  const rows = schedule.machines.map((m): TimelineRow => {
    const indexes = by.get(m.machine) ?? [];
    const bars = indexes.map((index, k): Bar => {
      const job = schedule.jobs[index]!;
      const state = jobState(schedule, job);
      const outcome = slotOutcome(schedule, job, state);
      const nextStart = k + 1 < indexes.length ? schedule.jobs[indexes[k + 1]!]!.start_minute : end;
      // padding and color edge, the warning sign, the result's symbol
      const needPx = job.job.length * options.charPx + (state === "conflict" ? 34 : 20) + (outcome ? 14 : 0);
      const barPx = (job.end_minute - job.start_minute) * options.pxPerMinute;
      const roomPx = (nextStart - job.end_minute) * options.pxPerMinute - 10;
      // the usual Gantt layout: a name that doesn't fit its bar goes right of it, if there's room
      const outside = needPx > barPx && roomPx >= 48;
      return {
        index,
        job,
        group: jobGroup(job.job),
        state,
        run: slotRun(schedule, job),
        outcome,
        left: pct(job.start_minute),
        width: pct(job.end_minute) - pct(job.start_minute),
        label: outside
          ? { inside: false, left: pct(job.end_minute), width: pct(nextStart) - pct(job.end_minute) }
          : { inside: true },
      };
    });
    const extras = schedule.unscheduled
      .filter((u) => u.machine === m.machine)
      .map((u): ExtraBar => {
        const minutes = Math.max(u.run.end_minute - u.run.start_minute, 1);
        return {
          key: `${u.run.name}|${u.machine}`,
          machine: u.machine,
          run: u.run,
          group: jobGroup(u.run.name),
          left: pct(u.run.start_minute),
          width: Math.max(pct(u.run.end_minute) - pct(u.run.start_minute), 0.4), // a short run stays visible
          labelInside: minutes * options.pxPerMinute >= u.run.name.length * options.charPx + 24,
        };
      });
    return { machine: m.machine, sheetName: m.sheet_name, onSheet: m.on_sheet, hardware: m.hardware, managed: m.managed, bars, extras };
  });

  const nowMinute = schedule.now_minute;
  const now = !isPastNight(schedule) && nowMinute != null && nowMinute >= first && nowMinute <= end ? pct(nowMinute) : null;
  return { minWidthPx: Math.round(span * options.pxPerMinute), ticks, rows, now };
}
