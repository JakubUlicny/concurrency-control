import { describe, expect, it } from "vitest";
import type { LogEntry, LogLevel } from "../../api/types";
import { countLevels, filterLogs, isSection, levelOf } from "../logs";

const entry = (level: string, message: string): LogEntry => ({ time: "2026-12-04 10:00:00,000", level, message });
const entries = [entry("INFO", "--- run-a ---"), entry("WARNING", "label missing"), entry("ERROR", "failed run-a"), entry("CRITICAL", "boom")];

describe("logs", () => {
  it("CRITICAL counts as ERROR", () => {
    expect(levelOf(entries[3]!)).toBe("ERROR");
    expect(countLevels(entries)).toEqual({ INFO: 1, WARNING: 1, ERROR: 2 });
  });
  it("filters by level and by text, case-insensitively", () => {
    const all = new Set<LogLevel>(["INFO", "WARNING", "ERROR"]);
    expect(filterLogs(entries, new Set<LogLevel>(["ERROR"]), "").map((e) => e.message)).toEqual(["failed run-a", "boom"]);
    expect(filterLogs(entries, all, "RUN-A").map((e) => e.message)).toEqual(["--- run-a ---", "failed run-a"]);
    expect(filterLogs(entries, all, "  ")).toHaveLength(4);
  });
  it("recognizes the controller's section headers", () => {
    expect(isSection(entry("INFO", "************** Monitor pending run **************"))).toBe(true);
    expect(isSection(entry("INFO", "--- run ---"))).toBe(false);
  });
});
