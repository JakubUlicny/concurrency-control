import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import type { Logs } from "../../api/types";
import LogPanel from "../log/LogPanel.vue";

const logs: Logs = {
  entries: [
    { time: "2026-12-04 10:00:00,000", level: "INFO", message: "************** Monitor pending run **************" },
    { time: "2026-12-04 10:00:01,000", level: "WARNING", message: "run-c has no machine label" },
    { time: "2026-12-04 10:00:02,000", level: "ERROR", message: "failed to start run-b" },
  ],
  missing: [],
};
const messages = (w: ReturnType<typeof mount>) => w.findAll(".m").map((m) => m.text());

describe("LogPanel", () => {
  it("shows all entries with counts per level", () => {
    const w = mount(LogPanel, { props: { logs } });
    expect(messages(w)).toHaveLength(3);
    expect(w.findAll(".chip").map((c) => c.text())).toEqual(["Info 1", "Warning 1", "Error 1"]);
    expect(w.find(".entry.section").exists()).toBe(true);
    expect(w.find(".note").text()).toBe("Last 3 entries across info, warning and error logs");
  });

  it("level chips and the search filter entries", async () => {
    const w = mount(LogPanel, { props: { logs } });
    await w.find(".chip.INFO").trigger("click");
    expect(messages(w)).toEqual(["run-c has no machine label", "failed to start run-b"]);
    expect(w.find(".chip.INFO").attributes("aria-pressed")).toBe("false");
    await w.find("input[type=search]").setValue("RUN-B");
    expect(messages(w)).toEqual(["failed to start run-b"]);
    await w.find("input[type=search]").setValue("nothing like this");
    expect(w.find(".log .empty").text()).toBe("No log entries match the filter.");
  });

  it("says which log files don't exist yet", () => {
    const w = mount(LogPanel, { props: { logs: { entries: [], missing: ["WARNING", "ERROR"] } } });
    expect(w.find(".note").text()).toBe("Not written yet: warning.log, error.log");
    expect(w.find(".log .empty").text()).toBe("The log is empty.");
  });
});
