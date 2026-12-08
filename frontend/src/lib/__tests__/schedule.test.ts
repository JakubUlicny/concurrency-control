import { describe, expect, it } from "vitest";
import {
  groupsInUse, jobGroup, jobsByMachine, jobState, layoutTimeline, listMachines, outcomesInUse, tagCounts, filterMachines, matchingKeys, type FilterTag, slotKey, slotOutcome,
} from "../schedule";
import { EVENING, heldConflict, job, MORNING, run, schedule } from "../../test/fixtures";

describe("jobState", () => {
  const s = schedule(); // now 01:40
  it("is past, now or ahead during the night", () => {
    expect(jobState(s, s.jobs[0]!)).toBe("past"); // mac-a 22:00
    expect(jobState(s, s.jobs[2]!)).toBe("now"); // mac-b 0:00-2:00
    expect(jobState(s, s.jobs[1]!)).toBe(""); // mac-a 2:00
  });
  it("marks a conflicting slot first", () => {
    const withConflict = schedule({ conflicts: [heldConflict] });
    expect(jobState(withConflict, withConflict.jobs[1]!)).toBe("conflict");
  });
  it("in the daytime every job is ahead", () => {
    const day = schedule({ in_night: false, now_minute: 12 * 60 });
    expect(day.jobs.map((j) => jobState(day, j))).toEqual(["", "", ""]);
  });
});

it("jobsByMachine groups job indexes in order", () => {
  expect([...jobsByMachine(schedule()).entries()]).toEqual([["mac-a", [0, 1]], ["mac-b", [2]]]);
});

describe("layoutTimeline", () => {
  it("places bars, hour ticks and the now line in % of the night", () => {
    const t = layoutTimeline(schedule())!; // 22:00 to 03:30: 330 minutes
    expect(t.minWidthPx).toBe(825); // 2.5px a minute
    expect(t.ticks.map((x) => x.minute)).toEqual([EVENING, EVENING + 60, MORNING, MORNING + 60, MORNING + 120, MORNING + 180]);
    expect(t.rows.map((r) => r.machine)).toEqual(["mac-a", "mac-b", "mac-c"]); // the sheet's order, empty rows too
    const [first] = t.rows[0]!.bars;
    expect(first!.left).toBe(0);
    expect(first!.width).toBeCloseTo((30 / 330) * 100);
    expect(t.now).toBeCloseTo((220 / 330) * 100);
  });

  it("puts a long name right of its bar when there's free time after it", () => {
    const bars = layoutTimeline(schedule())!.rows[0]!.bars;
    // "nightly-pde2e-applehv-mac-a-" doesn't fit 30 minutes (90px); mac-a is free until 2:00
    expect(bars[0]!.label).toEqual({ inside: false, left: expect.closeTo((30 / 330) * 100), width: expect.closeTo((210 / 330) * 100) });
  });

  it("keeps the name inside when it fits, or when the next job follows right away", () => {
    const s = schedule({
      jobs: [job("m", "short", EVENING, EVENING + 30), job("m", "a-very-long-job-name-that-wont-fit", EVENING + 30, EVENING + 45),
        job("m", "n", EVENING + 45, EVENING + 60)],
      machines: [{ machine: "m", sheet_name: "m", hardware: "", managed: true, on_sheet: true }],
      runs_known: false, // no result symbols, just the names
    });
    const bars = layoutTimeline(s)!.rows[0]!.bars;
    expect(bars.map((b) => b.label.inside)).toEqual([true, true, true]);
  });

  it("has no now line in the daytime, and no timeline without a sheet", () => {
    expect(layoutTimeline(schedule({ in_night: false, now_minute: 600 }))!.now).toBeNull();
    expect(layoutTimeline(schedule({ slots: [], night_end: undefined, jobs: [], axis: null }))).toBeNull();
  });
});

describe("job groups", () => {
  it.each([
    ["nightly-microshift-darwin-amd64", "microshift"],
    ["nightly-microshift-windows-amd64", "microshift"],
    ["nightly-ocp-linux-amd64", "openshift"],
    ["nightly-podman-desktop-mac-arm64-14-", "podman"],
    ["pde2e-kubernetes-applehv-mac5-", "podman"],
    ["nightly-pde2e-ai-lab-libkrun-mac5-", "podman"],
    ["rh-pde2e-podman-stable-libkrun-mac6-", "podman"],
    ["rhbpd-e2e", "podman"],
    ["some-new-job", "other"],
    ["clocpx-run", "other"], // "ocp" only as its own word
  ])("%s -> %s", (name, group) => {
    expect(jobGroup(name)).toBe(group);
  });

  it("bars carry their group, and the legend lists groups in use in a fixed order", () => {
    const s = schedule();
    expect(layoutTimeline(s)!.rows[0]!.bars.map((b) => b.group)).toEqual(["podman", "openshift"]);
    expect(groupsInUse(s)).toEqual(["openshift", "podman"]); // fixed order, not the order jobs appear
    expect(groupsInUse(schedule({ jobs: [job("m", "mystery", EVENING, EVENING + 30), job("m", "nightly-microshift-x", EVENING + 30, EVENING + 60)] })))
      .toEqual(["microshift", "other"]);
  });
});

describe("results", () => {
  const ocp = job("mac-a", "nightly-ocp-darwin-amd64", MORNING + 120, MORNING + 165, "x64");

  it("a slot shows its run's result, and a past slot without one says no run was found", () => {
    const s = schedule({ results: { [slotKey(ocp)]: run("nightly-ocp-darwin-amd64-x1", "failed", MORNING + 121, MORNING + 150) } });
    const [pde2e, ocpBar] = layoutTimeline(s)!.rows[0]!.bars;
    expect(pde2e!.outcome).toBe("missed"); // 22:00 is over and nothing ran
    expect(ocpBar!.outcome).toBe("failed");
    expect(ocpBar!.run!.name).toBe("nightly-ocp-darwin-amd64-x1");
    expect(layoutTimeline(s)!.rows[1]!.bars[0]!.outcome).toBeNull(); // in its slot now, no run yet
  });

  it("says nothing about missing runs when the PipelineRuns couldn't be listed", () => {
    expect(slotOutcome(schedule({ runs_known: false }), schedule().jobs[0]!)).toBeNull();
  });

  it("everything on a past night is over, and there's no now line", () => {
    const s = schedule({ night: "2026-12-04", now_minute: null, in_night: false });
    expect(s.jobs.map((j) => jobState(s, j))).toEqual(["past", "past", "past"]);
    expect(layoutTimeline(s)!.now).toBeNull();
  });

  it("the morning after, the night's jobs are over", () => {
    const s = schedule({ in_night: false, now_minute: MORNING + 600 });
    expect(s.jobs.map((j) => jobState(s, j))).toEqual(["past", "past", "past"]);
  });

  it("runs that weren't scheduled go in a lane at their own times, on a stretched axis", () => {
    const s = schedule({
      axis: { start: EVENING, end: MORNING + 240 },
      unscheduled: [{ machine: "mac-c", run: run("adhoc-1", "succeeded", MORNING + 180, MORNING + 240) }],
    });
    const t = layoutTimeline(s)!;
    expect(t.minWidthPx).toBe(360 * 2.5);
    const [extra] = t.rows[2]!.extras;
    expect(extra!.left).toBeCloseTo((300 / 360) * 100);
    expect(extra!.width).toBeCloseTo((60 / 360) * 100);
    expect(t.rows[0]!.extras).toEqual([]);
    expect(tagCounts(listMachines(s).machines, "")).toEqual([
      { tag: "missed", count: 1 }, { tag: "succeeded", count: 1 }, { tag: "extra", count: 1 }]);
    expect(outcomesInUse(s)).toEqual(["succeeded", "missed"]);
  });
});

describe("listMachines", () => {
  it("merges extra runs into a machine's slots by time and sets apart machines with nothing", () => {
    const s = schedule({ unscheduled: [{ machine: "mac-a", run: run("adhoc-1", "succeeded", MORNING, MORNING + 30) }] });
    const { machines, free } = listMachines(s);
    expect(machines.map((m) => m.machine)).toEqual(["mac-a", "mac-b"]);
    expect(machines[0]!.rows.map((r) => [r.kind, r.start])).toEqual([["slot", EVENING], ["extra", MORNING], ["slot", MORNING + 120]]);
    expect(free).toEqual(["mac-c"]);
  });
});

describe("search and filter", () => {
  const s = () => schedule({
    results: { [`mac-a|${EVENING}`]: run("nightly-pde2e-applehv-mac-a-q1", "failed", EVENING + 1, EVENING + 25) },
    unscheduled: [{ machine: "mac-b", run: run("adhoc-1", "failed", MORNING + 130, MORNING + 140) }],
    conflicts: [heldConflict],
  });
  const keys = (q: { text?: string; tags?: FilterTag[] }) =>
    filterMachines(listMachines(s()).machines, { text: q.text ?? "", tags: new Set(q.tags ?? []) })
      .flatMap((m) => m.rows.map((r) => `${m.machine} ${r.kind === "slot" ? r.job.job : r.run.name}`));

  it("searches job, run and machine names; every word has to match", () => {
    expect(keys({ text: "OCP" })).toEqual(["mac-a nightly-ocp-darwin-amd64"]);
    expect(keys({ text: "q1" })).toEqual(["mac-a nightly-pde2e-applehv-mac-a-"]); // found by its run's name
    expect(keys({ text: "mac-b" })).toEqual(["mac-b pde2e-kubernetes-libkrun-mac-b-", "mac-b adhoc-1"]);
    expect(keys({ text: "mac-b adhoc" })).toEqual(["mac-b adhoc-1"]);
  });

  it("shows rows with any of the picked tags, and counts what the search leaves", () => {
    expect(keys({ tags: ["failed"] })).toEqual(["mac-a nightly-pde2e-applehv-mac-a-", "mac-b adhoc-1"]);
    expect(keys({ tags: ["conflict", "extra"] })).toEqual(["mac-a nightly-ocp-darwin-amd64", "mac-b adhoc-1"]);
    expect(keys({ tags: ["failed"], text: "adhoc" })).toEqual(["mac-b adhoc-1"]);
    expect(tagCounts(listMachines(s()).machines, "mac-a")).toEqual([{ tag: "conflict", count: 1 }, { tag: "failed", count: 1 }]);
  });

  it("gives the timeline the matching keys, or null when nothing is filtered", () => {
    expect(matchingKeys(s(), { text: "", tags: new Set() })).toBeNull();
    expect([...matchingKeys(s(), { text: "", tags: new Set<FilterTag>(["extra"]) })!]).toEqual(["mac-b|extra|adhoc-1"]);
  });
});
