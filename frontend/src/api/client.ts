import type { Logs, RunFailure, Schedule, Status } from "./types";

// Relative paths, so the dashboard also works behind a route with a path prefix.
async function getJSON<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: "no-store" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

export const api = {
  status: () => getJSON<Status>("api/status"),
  /** The current night, or the one whose evening is `night` ("2026-12-06"). */
  schedule: (night?: string) => getJSON<Schedule>(night ? `api/schedule?night=${encodeURIComponent(night)}` : "api/schedule"),
  runFailure: (name: string) => getJSON<RunFailure>(`api/runs/${encodeURIComponent(name)}/failure`),
  logs: () => getJSON<Logs>("api/logs"),
};
