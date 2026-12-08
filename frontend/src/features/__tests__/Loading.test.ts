import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PanelCard from "../../components/ui/PanelCard.vue";
import { clearRunFailures } from "../../composables/useRunFailure";
import LogPanel from "../log/LogPanel.vue";
import MachinesPanel from "../machines/MachinesPanel.vue";
import QueuePanel from "../runs/QueuePanel.vue";
import RunningPanel from "../runs/RunningPanel.vue";
import RunDetails from "../schedule/RunDetails.vue";
import SchedulePanel from "../schedule/SchedulePanel.vue";
import { run } from "../../test/fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("loading", () => {
  it("a busy panel gets the loading bar only when the load takes a while", async () => {
    vi.useFakeTimers();
    const w = mount(PanelCard, { props: { title: "Machines", busy: true } });
    expect(w.attributes("aria-busy")).toBe("true");
    expect(w.find(".loading-bar").exists()).toBe(false);
    vi.advanceTimersByTime(300);
    await w.vm.$nextTick();
    expect(w.find(".loading-bar").exists()).toBe(true);
    await w.setProps({ busy: false });
    expect(w.attributes("aria-busy")).toBeUndefined();
  });

  it("panels show placeholders the size of their content before the first answer, not text", () => {
    const panels = [
      mount(MachinesPanel, { props: { machines: null, taskLabel: "", upcoming: {}, conflicts: [] } }),
      mount(RunningPanel, { props: { runs: null } }),
      mount(QueuePanel, { props: { pending: null, conflicts: [] } }),
      mount(LogPanel, { props: { logs: null } }),
      mount(SchedulePanel, { props: { schedule: null } }),
    ];
    for (const w of panels) {
      expect(w.find('.skeleton[role="status"]').exists()).toBe(true);
      expect(w.find(".empty").exists()).toBe(false); // no "Loading…" line, no "The log is empty."
    }
    expect(panels[0]!.findAll(".skeleton .card")).toHaveLength(8);
  });

  it("a failure lookup opens at its size, with a spinner", async () => {
    clearRunFailures();
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const w = mount(RunDetails, { props: { run: run("r-1", "failed", 0, 10), failure: true } });
    expect(w.find(".looking .spinner").exists()).toBe(true);
    expect(w.findAll(".looking .sk")).toHaveLength(2);
    answer(new Response(JSON.stringify({ run: "r-1", result: "failed", reason: null, message: null, error: null,
      tasks: [{ task: "e2e", reason: "Failed", message: "boom" }] })));
    await flushPromises();
    expect(w.find(".looking").exists()).toBe(false);
    expect(w.text()).toContain("e2e");
  });
});
