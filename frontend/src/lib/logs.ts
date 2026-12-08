import type { LogEntry, LogLevel } from "../api/types";

export const LEVELS: LogLevel[] = ["INFO", "WARNING", "ERROR"];

/** CRITICAL counts and filters as ERROR. */
export function levelOf(entry: LogEntry): LogLevel {
  return entry.level === "CRITICAL" ? "ERROR" : (entry.level as LogLevel);
}

export function countLevels(entries: LogEntry[]): Record<LogLevel, number> {
  const counts: Record<LogLevel, number> = { INFO: 0, WARNING: 0, ERROR: 0 };
  for (const e of entries) counts[levelOf(e)] = (counts[levelOf(e)] ?? 0) + 1;
  return counts;
}

export function filterLogs(entries: LogEntry[], levels: Set<LogLevel>, query: string): LogEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((e) => levels.has(levelOf(e)) && (!q || e.message.toLowerCase().includes(q)));
}

/** The controller marks each phase with "****** Monitor ... ******". */
export function isSection(entry: LogEntry): boolean {
  return /^\*{3,}/.test(entry.message);
}
