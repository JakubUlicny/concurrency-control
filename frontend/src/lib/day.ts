// The schedule as calendar days in the viewer's time zone, 00:00 to 24:00.
//
// web.py works in nights (the sheet's GMT timetable, named by the evening's date, with
// minutes counted from that evening's 00:00 GMT). A local day overlaps parts of up to two
// nights: in Brno (GMT+1) today's 00:00-09:30 is last night's morning and 23:00-24:00 is
// tonight's start. projectDay() moves the nights' jobs, runs and conflicts onto the day's
// axis, so the result is a Schedule like any other, its minutes counted from local midnight.
import { NO_MACHINE, type Job, type NightOption, type RunInfo, type Schedule, type SheetMachine } from "../api/types";

export const DAY_MINUTES = 24 * 60;
// a night holds everything from noon GMT on its evening to the next noon (schedule.night_of),
// on its own axis minutes 720 to 2160
const NIGHT_FROM = 12 * 60;
const NIGHT_TO = 36 * 60;

/** The local date of a moment, "2026-12-07". */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 00:00 local time on a day. */
export function localMidnight(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/** A date string n days later (calendar arithmetic, no time zone involved). */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Where a night's minute 0 (00:00 GMT on its evening) falls on a day's axis. */
export function nightShift(night: string, day: string): number {
  return Math.round((Date.parse(`${night}T00:00:00Z`) - localMidnight(day).getTime()) / 60_000);
}

/** Minutes since the day's local midnight. */
export function minuteOfDay(day: string, moment: Date): number {
  return Math.floor((moment.getTime() - localMidnight(day).getTime()) / 60_000);
}

function overlapsDay(night: string, day: string): boolean {
  const shift = nightShift(night, day);
  return shift + NIGHT_FROM < DAY_MINUTES && shift + NIGHT_TO > 0;
}

/** The nights (evening dates) that cover part of a local day, oldest first. */
export function nightsForDay(day: string): string[] {
  return [-2, -1, 0, 1].map((k) => addDays(day, k)).filter((night) => overlapsDay(night, day));
}

/** How far the day picker goes: back past what the cluster keeps (the sheet still shows), and ahead. */
export const DAYS_BACK = 90;
export const DAYS_AHEAD = 14;

export function dayBounds(today: string): { min: string; max: string } {
  return { min: addDays(today, -DAYS_BACK), max: addDays(today, DAYS_AHEAD) };
}

/** Whether a day is older than every night the cluster still has PipelineRuns from (nights is
 * Schedule.nights: tonight, and the nights that have runs). Such a day shows the sheet, no results. */
export function isTooOld(day: string, nights: NightOption[]): boolean {
  if (!nights.length) return false;
  const oldest = nights.map((n) => n.date).sort()[0]!;
  return nightsForDay(day).every((night) => night < oldest);
}

/** "Today · Mon, 7 Dec", "Yesterday · Sun, 6 Dec", "Fri, 4 Dec" (in the viewer's locale). */
export function dayLabel(day: string, today: string, locale?: string): string {
  const name = localMidnight(day).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
  if (day === today) return `Today · ${name}`;
  if (day === addDays(today, -1)) return `Yesterday · ${name}`;
  if (day === addDays(today, 1)) return `Tomorrow · ${name}`;
  return name;
}

/** A night that hasn't started yet: the sheet's jobs, nothing that ran. */
export function futureNight(current: Schedule, night: string): Schedule {
  return { ...current, night, results: {}, unscheduled: [], conflicts: [], now_minute: null, in_night: false, upcoming: {} };
}

const inDay = (start: number, end: number) => end > 0 && start < DAY_MINUTES;

/**
 * One local day out of the nights that touch it (each a web.py Schedule for that night).
 * `current` is the current night's (for the sheet, its source and the machines).
 * Jobs keep their GMT start as gmt_start, for showing the sheet's own time.
 */
export function projectDay(day: string, today: string, nights: Schedule[], current: Schedule, now: Date): Schedule {
  const jobs: Job[] = [];
  const slots = new Set<number>();
  const results: Schedule["results"] = {};
  const unscheduled: Schedule["unscheduled"] = [];
  const conflicts: Schedule["conflicts"] = [];

  for (const n of nights) {
    if (!n.night) continue;
    const shift = nightShift(n.night, day);
    const move = (run: RunInfo): RunInfo => ({ ...run, start_minute: run.start_minute + shift, end_minute: run.end_minute + shift });
    for (const job of n.jobs) {
      const start = job.start_minute + shift;
      const end = job.end_minute + shift;
      if (!inDay(start, end)) continue;
      jobs.push({ ...job, start_minute: start, end_minute: end, gmt_start: job.start_minute });
      const run = n.results[`${job.machine}|${job.start_minute}`];
      if (run) results[`${job.machine}|${start}`] = move(run);
    }
    for (const s of n.slots) if (s + shift >= 0 && s + shift < DAY_MINUTES) slots.add(s + shift);
    for (const u of n.unscheduled) {
      const run = move(u.run);
      if (inDay(run.start_minute, run.end_minute)) unscheduled.push({ ...u, run });
    }
    for (const c of n.conflicts) conflicts.push({ ...c, start_minute: c.start_minute + shift });
  }

  return {
    ...current,
    machines: dayMachines(current, nights),
    jobs: jobs.sort((a, b) => a.start_minute - b.start_minute),
    slots: [...slots].sort((a, b) => a - b),
    night_end: DAY_MINUTES,
    axis: { start: 0, end: DAY_MINUTES },
    now_minute: day === today ? minuteOfDay(day, now) : null,
    in_night: day === today,
    upcoming: {},
    conflicts,
    night: day,
    current_night: today,
    nights: [],
    runs_known: nights.every((n) => n.runs_known),
    results,
    unscheduled: unscheduled.sort((a, b) => a.run.start_minute - b.run.start_minute),
  };
}

/** The machine rows for a day: the current night's (the sheet's, then the controller's), plus the ones
 * only a night's runs name, after them by name, and the no-machine row last. */
function dayMachines(current: Schedule, nights: Schedule[]): SheetMachine[] {
  const known = new Set(current.machines.map((m) => m.machine));
  const more = new Map<string, SheetMachine>();
  for (const n of nights) for (const m of n.machines) if (!known.has(m.machine)) more.set(m.machine, m);
  const all = [...current.machines, ...more.values()];
  const onSheet = all.filter((m) => m.on_sheet);
  const rest = all.filter((m) => !m.on_sheet && m.machine !== NO_MACHINE).sort((a, b) => a.machine.localeCompare(b.machine));
  return [...onSheet, ...rest, ...all.filter((m) => m.machine === NO_MACHINE)];
}
