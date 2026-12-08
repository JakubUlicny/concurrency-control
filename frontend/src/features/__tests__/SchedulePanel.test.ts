import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunFailure } from "../../api/types";
import { clearRunFailures } from "../../composables/useRunFailure";
import SchedulePanel from "../schedule/SchedulePanel.vue";
import { EVENING, heldConflict, MORNING, run, schedule } from "../../test/fixtures";

// The fixture's now, 01:40 GMT on Dec 7: 13:40 on Mon Dec 7 in the tests' zone (Fiji, GMT+12),
// where the fixture's night (22:00-03:30 GMT) is 10:00-15:30 the same day.
beforeEach(() => {
  localStorage.clear();
  clearRunFailures();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T01:40:00Z"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Answers fetch() by path; returns the paths asked for. */
function stubFetch(answers: Record<string, unknown>) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    asked.push(path);
    const body = answers[path];
    return body === undefined ? new Response("", { status: 404 }) : new Response(JSON.stringify(body));
  }));
  return asked;
}

describe("SchedulePanel", () => {
  it("draws the timeline with a now line, conflicts and unmanaged machines", () => {
    const w = mount(SchedulePanel, { props: { schedule: schedule({ conflicts: [heldConflict] }) } });
    expect(w.text()).toContain("from timesheet.csv (GMT), read at");
    expect(w.findAll(".row:not(.head)")).toHaveLength(3);
    expect(w.find(".now-line").text()).toBe("now 13:40");
    expect(w.find(".bar.conflict").attributes("aria-label")).toBe("nightly-ocp-darwin-amd64 (OpenShift), 14:00 to 14:45, conflict");
    expect(w.findAll(".head .tick span").map((t) => t.text()).slice(0, 3)).toEqual(["00:00", "01:00", "02:00"]); // the whole day
    expect(w.find(".bar.now").exists()).toBe(true);
    expect(w.text()).toContain("not managed");
  });

  it("colors bars by job group and lists the groups in the legend", () => {
    const w = mount(SchedulePanel, { props: { schedule: schedule() } });
    const bars = w.findAll(".bar");
    expect(bars.map((b) => b.classes().find((c) => c.startsWith("group-")))).toEqual(["group-podman", "group-openshift", "group-podman"]);
    expect(bars[1]!.attributes("aria-label")).toContain("(OpenShift)");
    const legend = w.find(".legend").text();
    expect(legend).toContain("OpenShift");
    expect(legend).toContain("Podman Desktop");
    expect(legend).not.toContain("MicroShift"); // no MicroShift jobs in this sheet
  });

  it("switches to the list and remembers it", async () => {
    const w = mount(SchedulePanel, { props: { schedule: schedule() } });
    await w.findAll(".seg button")[1]!.trigger("click");
    expect(w.find(".list").exists()).toBe(true);
    expect(w.find(".free").text()).toBe("Free all day: mac-c"); // no row for a machine with nothing
    expect(w.findAll("tr.machine th").map((th) => th.text())).toEqual([expect.stringMatching(/^mac-a\s+x64/), "mac-b"]);
    expect(w.find("td.job").classes()).toContain("group-podman");
    expect(w.find(".legend").text()).not.toContain("Conflict"); // the list writes states out
    expect(localStorage.getItem("schedule-view")).toBe("list");
    expect(mount(SchedulePanel, { props: { schedule: schedule() } }).find(".list").exists()).toBe(true);
  });

  it("says it's in the viewer's time", () => {
    const w = mount(SchedulePanel, { props: { schedule: schedule() } });
    expect(w.text()).toContain("Your time (GMT+12)");
    expect(w.find(".tl .head .label").text()).toBe("Machine · GMT+12");
  });

  it("explains a missing or unreadable schedule", () => {
    const off = schedule({ url_set: false, machines: [], jobs: [], slots: [] });
    expect(mount(SchedulePanel, { props: { schedule: off } }).text()).toContain("there’s no timesheet.csv");
    const broken = schedule({ error: "can't read the schedule: down", fetched_at: null, machines: [], jobs: [], slots: [] });
    const text = mount(SchedulePanel, { props: { schedule: broken } }).text();
    expect(text).toContain("can't read the schedule: down");
    expect(text).toContain("couldn’t be read yet");
  });
});

describe("past runs", () => {
  const failed = run("nightly-pde2e-applehv-mac-a-q1", "failed", EVENING + 1, EVENING + 25);
  const withResults = () => schedule({
    results: { [`mac-a|${EVENING}`]: failed },
    unscheduled: [{ machine: "mac-c", run: run("adhoc-1", "succeeded", MORNING + 10, MORNING + 50) }],
    nights: [{ date: "2026-12-06", runs: 2 }, { date: "2026-12-05", runs: 7 }],
  });
  const failure: RunFailure = {
    run: failed.name, result: "failed", reason: "Failed", message: "Tasks Completed: 3 (Failed: 1)", error: null,
    tasks: [{ task: "e2e", reason: "Failed", message: '"step-run" exited with code 1' }],
  };

  it("sums up the night and marks each slot with its result", () => {
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    expect(w.findAll(".chip").map((c) => c.text().replace(/\s+/g, " "))).toEqual([
      "✗ 1 failed", "✓ 1 passed", "┆ 1 not on the schedule"]);
    expect(w.find(".bar .outcome-icon.failed").exists()).toBe(true);
    expect(w.find(".bar").attributes("aria-label")).toContain(", failed");
    expect(w.find(".tl .extra").attributes("aria-label")).toBe("adhoc-1, not on the schedule, 12:10 to 12:50, passed");
    expect(w.find(".legend").text()).toContain("Not on the schedule");
  });

  const prev = (w: ReturnType<typeof mount>) => w.find('button[aria-label="Previous day"]');
  const next = (w: ReturnType<typeof mount>) => w.find('button[aria-label="Next day"]');
  const dateInput = (w: ReturnType<typeof mount>) => w.find('input[type="date"]');

  it("‹ reads the nights an earlier day needs, once, and Today goes back", async () => {
    const lastNight = schedule({ night: "2026-12-05", now_minute: null, in_night: false, results: {} });
    const asked = stubFetch({ "api/schedule?night=2026-12-05": lastNight });
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    expect(w.find(".date").text()).toContain("Today · Mon, Dec 7");
    expect(w.find(".today").exists()).toBe(false);

    await prev(w).trigger("click");
    await flushPromises();
    expect(w.find(".date").text()).toContain("Yesterday · Sun, Dec 6");
    expect(asked).toEqual(["api/schedule?night=2026-12-05"]);
    expect(w.text()).toContain("what ran that day");
    expect(w.find(".now-line").exists()).toBe(false);
    expect(w.findAll(".bar.past")).toHaveLength(3);

    await w.find(".today").trigger("click");
    expect(w.find(".now-line").exists()).toBe(true);
    expect(w.find(".date").text()).toContain("Today");
    expect(asked).toHaveLength(1); // the current night comes from the dashboard's polling
  });

  it("keeps the day it shows, faded, while the picked one loads, then swaps it in place", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const lastNight = schedule({ night: "2026-12-05", now_minute: null, in_night: false, results: {} });
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    const bars = w.findAll(".tl .bar").length;

    await prev(w).trigger("click");
    expect(w.find(".date").text()).toContain("Yesterday"); // the picker moves at once
    expect(w.find(".stale").exists()).toBe(true); // today's timeline stays, faded
    expect(w.findAll(".tl .bar")).toHaveLength(bars);
    expect(w.find(".now-line").exists()).toBe(true);
    expect(w.find(".skeleton").exists()).toBe(false);
    expect(w.find("section").attributes("aria-busy")).toBe("true");

    answer(new Response(JSON.stringify(lastNight)));
    await flushPromises();
    expect(w.find(".stale").exists()).toBe(false);
    expect(w.find(".now-line").exists()).toBe(false); // yesterday's now
    expect(w.findAll(".bar.past")).toHaveLength(3);
    expect(w.find("section").attributes("aria-busy")).toBeUndefined();
  });

  it("a day that can't be read says so instead of the old one", async () => {
    stubFetch({}); // 404
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    await prev(w).trigger("click");
    await flushPromises();
    expect(w.text()).toContain("Couldn’t read that day’s runs");
    expect(w.find(".tl").exists()).toBe(false);
  });

  it("› shows a day ahead from the sheet alone, without asking web.py", async () => {
    const asked = stubFetch({});
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    await next(w).trigger("click");
    await flushPromises();
    expect(w.find(".date").text()).toContain("Tomorrow · Tue, Dec 8");
    expect(w.text()).toContain("the sheet’s plan; nothing has run yet");
    expect(w.findAll(".bar")).toHaveLength(3);
    expect(w.find(".bar .outcome-icon").exists()).toBe(false);
    expect(asked).toEqual([]);
  });

  it("the calendar jumps to a day; one older than the cluster keeps says so", async () => {
    stubFetch({ "api/schedule?night=2026-12-01": schedule({ night: "2026-12-01", now_minute: null, in_night: false }) });
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    expect(dateInput(w).attributes("min")).toBe("2026-09-08");
    expect(dateInput(w).attributes("max")).toBe("2026-12-21");
    await dateInput(w).setValue("2026-12-02");
    await flushPromises();
    expect(w.find(".date").text()).toContain("Wed, Dec 2");
    expect(w.text()).toContain("The cluster no longer keeps PipelineRuns from that day");
  });

  it("the arrows stop at the picker's bounds", async () => {
    stubFetch({});
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    await dateInput(w).setValue("2026-12-21");
    expect(next(w).attributes("disabled")).toBeDefined();
    await dateInput(w).setValue("2026-09-08");
    expect(prev(w).attributes("disabled")).toBeDefined();
    expect(next(w).attributes("disabled")).toBeUndefined();
    await dateInput(w).setValue("2027-06-01"); // past the max: ignored
    expect(w.find(".date").text()).toContain("Sep 8");
  });

  it("is titled Schedule, not only nightly", () => {
    expect(mount(SchedulePanel, { props: { schedule: schedule() } }).find("h2").text()).toBe("Schedule");
  });

  it("asks why a run failed only when someone opens it, once", async () => {
    localStorage.setItem("schedule-view", "list");
    const asked = stubFetch({ [`api/runs/${failed.name}/failure`]: failure });
    const w = mount(SchedulePanel, { props: { schedule: withResults() } });
    expect(asked).toEqual([]);
    const why = w.findAll(".more").find((b) => b.text() === "why?")!;
    await why.trigger("click");
    await flushPromises();
    expect(asked).toEqual([`api/runs/${failed.name}/failure`]);
    expect(w.find("tr.detail").text()).toContain("e2e");
    expect(w.find("tr.detail").text()).toContain('"step-run" exited with code 1');

    await why.trigger("click"); // hide
    await why.trigger("click"); // and open again: no second request
    await flushPromises();
    expect(asked).toHaveLength(1);
  });

  it("lists a machine's slots and extra runs in time order, with results and conflicts", () => {
    localStorage.setItem("schedule-view", "list");
    const s = withResults();
    s.unscheduled.push({ machine: "mac-a", run: run("adhoc-2", "running", MORNING + 10, MORNING + 100) });
    s.conflicts = [heldConflict];
    const w = mount(SchedulePanel, { props: { schedule: s } });
    const macA = w.findAll("tbody")[0]!.findAll("tr:not(.machine)");
    expect(macA.map((r) => r.find(".time").text())).toEqual(["10:00–10:30", "12:10–now", "14:00–14:45"]);
    expect(macA[0]!.find(".result").text()).toMatch(/✗\s*failed\s*ran 10:01–10:25 \(24m\)\s*why\?/);
    expect(macA[1]!.text()).toContain("not on the schedule");
    expect(macA[1]!.find(".result").text()).toMatch(/running\s*since 12:10 \(1h 30m\)/); // "running" said once
    expect(macA[2]!.classes()).toContain("conflict");
    expect(macA[2]!.find(".clash").text()).toBe("⚠︎ held by adhoc-test-1");
    const macC = w.findAll("tbody")[2]!; // only its extra run: still listed
    expect(macC.find("tr.extra").text()).toContain("adhoc-1");
  });
});

describe("machine names", () => {
  it("shows the sheet's name with the controller's under it", () => {
    const s = schedule();
    s.machines[0] = { ...s.machines[0]!, machine: "secret-mac-a-brno" };
    const w = mount(SchedulePanel, { props: { schedule: s } });
    const label = w.findAll(".row:not(.head) .label")[0]!.text();
    expect(label).toContain("mac-a");
    expect(label).toContain("secret-mac-a-brno");
  });

  it("lists the controller's machines that aren't on the sheet after the sheet's, with their runs", () => {
    const s = schedule({
      unscheduled: [{ machine: "secret-mac-10-brno", run: run("kde2e-mac10-nightly-1", "failed", EVENING - 60, EVENING - 20) }],
    });
    s.machines.push({ machine: "secret-mac-10-brno", sheet_name: "secret-mac-10-brno", hardware: "", managed: true, on_sheet: false });
    const w = mount(SchedulePanel, { props: { schedule: s } });
    const last = w.findAll(".row:not(.head)").at(-1)!;
    expect(last.classes()).toContain("offsheet");
    expect(last.find(".label").text()).toMatch(/secret-mac-10-brno\s*not on the sheet/);
    expect(last.find(".extra").attributes("aria-label")).toContain("kde2e-mac10-nightly-1");
  });

  it("points at machine-names.csv when names don't pair up", () => {
    const w = mount(SchedulePanel, { props: { schedule: schedule({ controller_only: ["secret-mac-c-brno"] }) } });
    expect(w.text()).toMatch(/Machines with no partner: on the sheet mac-c; known to the controller secret-mac-c-brno/);
    expect(w.text()).toContain("secret-mac-c-brno");
    expect(mount(SchedulePanel, { props: { schedule: schedule() } }).text()).not.toContain("machine-names.csv");
  });

  it("leaves machines that aren't on the sheet out of that hint", () => {
    const base = schedule({ controller_only: ["secret-mac-c-brno"] });
    const azure = { machine: "rhel-azure", sheet_name: "rhel-azure", hardware: "", managed: false, on_sheet: false };
    const w = mount(SchedulePanel, { props: { schedule: { ...base, machines: [...base.machines, azure] } } });
    expect(w.text()).toMatch(/on the sheet mac-c; known/);
  });
});

describe("search and filter", () => {
  const night = () => schedule({
    results: { [`mac-a|${EVENING}`]: run("nightly-pde2e-applehv-mac-a-q1", "failed", EVENING + 1, EVENING + 25) },
    unscheduled: [{ machine: "mac-c", run: run("adhoc-1", "succeeded", MORNING + 10, MORNING + 50) }],
  });

  it("a count button shows only its rows in the list, and Clear brings everything back", async () => {
    localStorage.setItem("schedule-view", "list");
    const w = mount(SchedulePanel, { props: { schedule: night() } });
    const failed = w.findAll(".chip").find((c) => c.text().includes("failed"))!;
    await failed.trigger("click");
    expect(failed.attributes("aria-pressed")).toBe("true");
    expect(w.findAll("td.job").map((td) => td.text())).toEqual(["nightly-pde2e-applehv-mac-a-"]);
    expect(w.find(".free").exists()).toBe(false);

    await w.find("input[type=search]").setValue("nothing-like-this");
    expect(w.text()).toContain("Nothing that day matches");
    await w.find("button.clear").trigger("click");
    expect(w.findAll("td.job")).toHaveLength(4);
    expect(w.find("button.clear").exists()).toBe(false);
  });

  it("the timeline keeps only machines with a match and fades the rest of their bars", async () => {
    const w = mount(SchedulePanel, { props: { schedule: night() } });
    await w.find("input[type=search]").setValue("ocp");
    expect(w.findAll(".row:not(.head) .name").map((n) => n.text())).toEqual(["mac-a"]);
    expect(w.findAll(".bar").map((b) => b.classes().includes("dim"))).toEqual([true, false]);
  });
});
