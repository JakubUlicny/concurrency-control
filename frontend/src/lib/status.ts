import type { Machine } from "../api/types";

/** The three looks a machine status gets: the controller only knows free and busy. */
export type StatusKind = "free" | "busy" | "other";

export function statusKind(status: string | null | undefined): StatusKind {
  return status === "free" || status === "busy" ? status : "other";
}

export function countStatuses(machines: Machine[]): Record<StatusKind, number> {
  const counts = { free: 0, busy: 0, other: 0 };
  for (const m of machines) counts[statusKind(m.status)]++;
  return counts;
}
