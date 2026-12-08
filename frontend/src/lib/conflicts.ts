import type { Conflict } from "../api/types";
import { duration, yourTime } from "./time";

/** A sentence as pieces, so names render as code or bold and are never parsed as HTML. */
export type Piece = { text: string; as?: "code" | "strong" };

function when(c: Conflict): string {
  return c.minutes_until > 0
    ? ` at ${yourTime(c.start_minute)} (in ${duration(c.minutes_until)})`
    : ` now (from ${yourTime(c.start_minute)})`;
}

export function describeConflict(c: Conflict): Piece[] {
  const machine: Piece = { text: c.machine, as: "strong" };
  const job: Piece = { text: c.job, as: "code" };
  switch (c.kind) {
    case "held":
      return [machine, { text: " is held by " }, { text: c.run, as: "code" }, { text: ", but " }, job,
        { text: ` is scheduled on it${when(c)}.` }];
    case "queued":
      return [{ text: "Queued run " }, { text: c.run, as: "code" }, { text: " waits for " }, machine,
        { text: " and could take the slot of " }, job, { text: `${when(c)}.` }];
    case "status":
      return [machine, { text: ` is “${c.status}”, so the controller won’t start ` }, job,
        { text: `${when(c)}.` }];
  }
}

/** The conflict where the machine and the job are already given, as in a row of the schedule's list. */
export function shortConflict(c: Conflict): Piece[] {
  switch (c.kind) {
    case "held":
      return [{ text: "held by " }, { text: c.run, as: "code" }];
    case "queued":
      return [{ text: "could be taken by queued " }, { text: c.run, as: "code" }];
    case "status":
      return [{ text: `machine is “${c.status}”, won’t start` }];
  }
}

export function sameSlot(c: Conflict, job: { machine: string; start_minute: number }): boolean {
  return c.machine === job.machine && c.start_minute === job.start_minute;
}
