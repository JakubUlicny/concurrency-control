import { afterEach, describe, expect, it } from "vitest";
import { dayBounds, dayLabel, futureNight, isTooOld, nightsForDay, nightShift, projectDay } from "../day";
import { NO_MACHINE } from "../../api/types";
import { EVENING, heldConflict, MORNING, run, schedule } from "../../test/fixtures";

// The fixture's night runs 22:00-03:30 GMT. These tests change the zone (Node picks TZ up at once).
const zones: string[] = [];
function inZone(tz: string) {
  zones.push(process.env.TZ ?? "");
  process.env.TZ = tz;
}
afterEach(() => {
  while (zones.length) process.env.TZ = zones.pop()!;
});

describe("in Brno (GMT+1 in winter)", () => {
  it("a day has the morning of last night and the start of tonight", () => {
    inZone("Europe/Prague");
    expect(nightsForDay("2026-12-07")).toEqual(["2026-12-06", "2026-12-07"]);
    expect(nightShift("2026-12-06", "2026-12-07")).toBe(-23 * 60); // 22:00 GMT Dec 6 is 23:00 Dec 6
    expect(nightShift("2026-12-07", "2026-12-07")).toBe(60);
  });

  it("projects both nights onto the day's 00:00-24:00 axis", () => {
    inZone("Europe/Prague");
    const lastNight = schedule({
      results: { [`mac-b|${MORNING}`]: run("pde2e-kubernetes-libkrun-mac-b-1", "failed", MORNING + 1, MORNING + 50) },
      unscheduled: [{ machine: "mac-c", run: run("adhoc-1", "succeeded", MORNING + 10, MORNING + 40) }],
      conflicts: [heldConflict],
    });
    const tonight = futureNight(lastNight, "2026-12-07");
    const now = new Date("2026-12-07T01:40:00Z"); // 02:40 in Brno
    const day = projectDay("2026-12-07", "2026-12-07", [lastNight, tonight], lastNight, now);

    // mac-a's 22:00 GMT job of last night was on Dec 6 (23:00 Brno): left out; tonight's is at 23:00
    expect(day.jobs.map((j) => [j.machine, j.start_minute, j.gmt_start])).toEqual([
      ["mac-b", 60, MORNING], ["mac-a", 180, MORNING + 120], ["mac-a", 23 * 60, EVENING]]);
    expect(day.results["mac-b|60"]!.start_minute).toBe(61);
    expect(day.unscheduled[0]!.run.start_minute).toBe(70);
    expect(day.conflicts[0]!.start_minute).toBe(180); // still on its slot
    expect(day.now_minute).toBe(160);
    expect(day.axis).toEqual({ start: 0, end: 24 * 60 });
  });

  it("labels days, and knows which ones the cluster no longer has runs from", () => {
    inZone("Europe/Prague");
    const nights = [{ date: "2026-12-07", runs: 0 }, { date: "2026-12-06", runs: 3 }, { date: "2026-12-05", runs: 2 }];
    expect(isTooOld("2026-12-05", nights)).toBe(false); // its 23:00 on is the night of the 5th
    expect(isTooOld("2026-12-04", nights)).toBe(true);
    expect(dayBounds("2026-12-07")).toEqual({ min: "2026-09-08", max: "2026-12-21" });
    expect(dayLabel("2026-12-08", "2026-12-07", "en-GB")).toBe("Tomorrow · Tue 8 Dec");
    expect(dayLabel("2026-12-07", "2026-12-07", "en-GB")).toBe("Today · Mon 7 Dec");
    expect(dayLabel("2026-12-06", "2026-12-07", "en-GB")).toBe("Yesterday · Sun 6 Dec");
    expect(dayLabel("2026-12-04", "2026-12-07", "en-GB")).toBe("Fri 4 Dec");
  });
});

it("in Bangalore (GMT+5:30) the sheet's night sits on one morning", () => {
  inZone("Asia/Kolkata");
  // 22:00-03:30 GMT is 03:30-09:00 there; the evening's night covers the day from 17:30 on
  expect(nightsForDay("2026-12-07")).toEqual(["2026-12-06", "2026-12-07"]);
  const day = projectDay("2026-12-07", "2026-12-07", [schedule()], schedule(), new Date("2026-12-07T01:40:00Z"));
  expect(day.jobs.map((j) => j.start_minute)).toEqual([3 * 60 + 30, 5 * 60 + 30, 7 * 60 + 30]);
});

it("a night that hasn't started has the sheet's jobs and nothing that ran", () => {
  const s = futureNight(schedule({ results: { x: run("r", "failed", 0, 1) }, conflicts: [heldConflict] }), "2026-12-07");
  expect(s.night).toBe("2026-12-07");
  expect(s.results).toEqual({});
  expect(s.conflicts).toEqual([]);
  expect(s.jobs).toHaveLength(3);
});

it("a day has the machine rows of all its nights, the no-machine row last", () => {
  const off = (machine: string) => ({ machine, sheet_name: machine, hardware: "", managed: false, on_sheet: false });
  const base = schedule();
  const lastNight = schedule({ machines: [...base.machines, off(NO_MACHINE), off("windows-azure")] });
  const tonight = schedule({ night: "2026-12-07", machines: [...base.machines, off("rhel-azure")] });
  const day = projectDay("2026-12-07", "2026-12-07", [lastNight, tonight], tonight, new Date("2026-12-07T01:40:00Z"));
  expect(day.machines.map((m) => m.machine)).toEqual([
    ...base.machines.map((m) => m.machine), "rhel-azure", "windows-azure", NO_MACHINE]);
});
