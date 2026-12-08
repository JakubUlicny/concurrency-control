import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConflictBanner from "../conflicts/ConflictBanner.vue";
import { heldConflict } from "../../test/fixtures";

// times show in the viewer's zone (Fiji in the tests, GMT+12)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T01:40:00Z"));
});
afterEach(() => vi.useRealTimers());

it("lists conflicts with run and job names as code", () => {
  const wrapper = mount(ConflictBanner, { props: { conflicts: [heldConflict] } });
  expect(wrapper.find("li").text()).toBe(
    "mac-a is held by adhoc-test-1, but nightly-ocp-darwin-amd64 is scheduled on it at 14:00 (in 20m).",
  );
  expect(wrapper.findAll("code").map((c) => c.text())).toEqual(["adhoc-test-1", "nightly-ocp-darwin-amd64"]);
});

it("names are text, never HTML", () => {
  const wrapper = mount(ConflictBanner, { props: { conflicts: [{ ...heldConflict, run: "<img src=x onerror=alert(1)>" }] } });
  expect(wrapper.find("img").exists()).toBe(false);
  expect(wrapper.text()).toContain("<img src=x onerror=alert(1)>");
});

it("renders nothing without conflicts", () => {
  expect(mount(ConflictBanner, { props: { conflicts: [] } }).find("section").exists()).toBe(false);
});
