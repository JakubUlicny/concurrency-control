import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MachineCard from "../machines/MachineCard.vue";
import { job, machine, MORNING } from "../../test/fixtures";

// times show in the viewer's zone (Fiji in the tests, GMT+12)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T01:40:00Z"));
});
afterEach(() => vi.useRealTimers());

const now = Date.parse("2026-12-04T01:48:00Z");
const props = (overrides = {}) => ({ machine: machine("mac-a", "free"), taskLabel: "e2e-windows", hasConflict: false, now, ...overrides });

describe("MachineCard", () => {
  it("shows the run holding it and for how long", () => {
    const text = mount(MachineCard, { props: props({ machine: machine("mac-a", "busy", "run-a") }) }).text();
    expect(text).toContain("Held by run-a");
    expect(text).toContain("until the run finishes · 48m");
  });

  it("a second machine is held until the task finishes", () => {
    const text = mount(MachineCard, { props: props({ machine: machine("win", "busy", "run-a", "task") }) }).text();
    expect(text).toContain("until task e2e-windows finishes");
  });

  it("explains busy-without-run and unknown statuses", () => {
    expect(mount(MachineCard, { props: props({ machine: machine("a", "busy") }) }).text()).toContain("no tracked run holds it");
    const odd = mount(MachineCard, { props: props({ machine: machine("a", "maintenance") }) });
    expect(odd.text()).toContain("only schedules on free machines");
    expect(odd.classes()).toContain("other");
  });

  it("shows the next scheduled job, or the one in its slot", () => {
    const next = job("mac-a", "nightly-ocp", MORNING + 120, MORNING + 165);
    expect(mount(MachineCard, { props: props({ upcoming: { current: null, next, minutes_until: 20 } }) }).text())
      .toContain("Next: nightly-ocp at 14:00 (in 20m)"); // the viewer's time: GMT+12 in the tests
    expect(mount(MachineCard, { props: props({ upcoming: { current: next, next, minutes_until: 1440 } }) }).text())
      .toContain("Scheduled now: nightly-ocp until 14:45");
  });

  it("warns about a conflict", () => {
    expect(mount(MachineCard, { props: props({ hasConflict: true }) }).find(".warn").text()).toContain("Conflicts with the schedule");
  });
});

describe("MachineCard: what's seen on the machine", () => {
  const check = (over = {}) => ({
    checked_at: "2026-12-04T01:45:00Z", in_use: false, sessions: 0, vms: [], why: null, error: null, ...over,
  });

  it("warns when the configmap says free but tests are running there", () => {
    const card = mount(MachineCard, {
      props: props({ machine: { ...machine("mac-a", "free"), check: check({ in_use: true, vms: ["vfkit"], why: "running: vfkit" }) } }),
    });
    expect(card.find(".seen.warn").text()).toBe("Not free: running: vfkit · checked 3m ago");
  });

  it("a busy machine in use is no surprise; an idle one says so", () => {
    const busy = { ...machine("mac-a", "busy", "run-a"), check: check({ in_use: true, sessions: 1, why: "1 pipeline SSH session" }) };
    const text = mount(MachineCard, { props: props({ machine: busy }) }).find(".seen");
    expect(text.text()).toContain("In use: 1 pipeline SSH session");
    expect(text.classes()).not.toContain("warn");
    expect(mount(MachineCard, { props: props({ machine: { ...machine("mac-a", "free"), check: check() } }) }).text())
      .toContain("Nothing running there · checked 3m ago");
  });

  it("says when it couldn't look, and shows nothing before the first check", () => {
    const err = { ...machine("mac-a", "free"), check: check({ in_use: null, sessions: null, error: "couldn't check: timed out" }) };
    expect(mount(MachineCard, { props: props({ machine: err }) }).text()).toContain("Couldn’t look into it: timed out");
    expect(mount(MachineCard, { props: props() }).find(".seen").exists()).toBe(false);
  });
});
