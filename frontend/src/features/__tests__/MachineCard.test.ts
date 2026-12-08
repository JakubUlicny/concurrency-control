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
