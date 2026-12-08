import { describe, expect, it, vi } from "vitest";
import { ago, clock, duration, gmt, tzName, yourTime } from "../time";

describe("duration", () => {
  it.each([[0, "0m"], [45, "45m"], [60, "1h"], [70, "1h 10m"], [1500, "1d 1h"], [-5, "0m"]])("%d -> %s", (m, text) => {
    expect(duration(m)).toBe(text);
  });
});

describe("ago", () => {
  const now = Date.parse("2026-12-04T02:00:00Z");
  it("counts seconds, then minutes and hours", () => {
    expect(ago("2026-12-04T01:59:20Z", now)).toBe("40s");
    expect(ago("2026-12-04T01:48:00Z", now)).toBe("12m");
    expect(ago("2026-12-04T00:55:00Z", now)).toBe("1h 5m");
  });
  it("is null without a time, and never negative", () => {
    expect(ago(null, now)).toBeNull();
    expect(ago("2026-12-04T02:05:00Z", now)).toBe("0s");
  });
});

describe("gmt", () => {
  it("wraps minutes past midnight", () => {
    expect(gmt(22 * 60)).toBe("22:00");
    expect(gmt(24 * 60 + 90)).toBe("1:30");
    expect(gmt(5)).toBe("0:05");
  });
});

describe("clock", () => {
  it("is a 24-hour clock that wraps past midnight", () => {
    expect(clock(90)).toBe("01:30");
    expect(clock(23 * 60 + 5)).toBe("23:05");
    expect(clock(24 * 60 + 90)).toBe("01:30");
    expect(clock(-30)).toBe("23:30");
  });
});

it("yourTime turns a sheet (GMT) minute into the viewer's clock", () => {
  const winter = new Date("2026-12-07T12:00:00Z");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(winter);
  expect(yourTime(22 * 60, "en-US")).toBe("10:00"); // the tests run in Fiji, GMT+12
  expect(tzName(winter, "en-US")).toBe("GMT+12");
  vi.useRealTimers();
});
