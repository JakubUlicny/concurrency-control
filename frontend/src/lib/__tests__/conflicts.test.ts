import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Conflict } from "../../api/types";
import { describeConflict, shortConflict, type Piece } from "../conflicts";
import { heldConflict, MORNING } from "../../test/fixtures";

// times show in the viewer's zone (Fiji in the tests, GMT+12)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T01:40:00Z"));
});
afterEach(() => vi.useRealTimers());

const text = (pieces: Piece[]) => pieces.map((p) => p.text).join("");

describe("describeConflict", () => {
  it("a machine held by another run", () => {
    const pieces = describeConflict(heldConflict);
    expect(text(pieces)).toBe(
      "mac-a is held by adhoc-test-1, but nightly-ocp-darwin-amd64 is scheduled on it at 14:00 (in 20m).",
    );
    // names are marked up, never part of the plain text pieces
    expect(pieces.filter((p) => p.as === "code").map((p) => p.text)).toEqual(["adhoc-test-1", "nightly-ocp-darwin-amd64"]);
    expect(pieces[0]).toEqual({ text: "mac-a", as: "strong" });
  });

  it("a queued run that could take the slot, which is now", () => {
    const c: Conflict = { kind: "queued", machine: "linux-a", job: "rhbpd-e2e", start_minute: MORNING, minutes_until: 0, run: "adhoc-2" };
    expect(text(describeConflict(c))).toBe(
      "Queued run adhoc-2 waits for linux-a and could take the slot of rhbpd-e2e now (from 12:00).",
    );
  });

  it("a machine in a status the controller won't use", () => {
    const c: Conflict = { kind: "status", machine: "rhel", job: "nightly-ocp-linux", start_minute: MORNING + 150, minutes_until: 75, status: "maintenance" };
    expect(text(describeConflict(c))).toBe(
      "rhel is “maintenance”, so the controller won’t start nightly-ocp-linux at 14:30 (in 1h 15m).",
    );
  });
});

it("shortConflict leaves out the machine and job", () => {
  const text = (c: Conflict) => shortConflict(c).map((p) => p.text).join("");
  expect(text(heldConflict)).toBe("held by adhoc-test-1");
  expect(text({ ...heldConflict, kind: "queued", run: "adhoc-2" })).toBe("could be taken by queued adhoc-2");
  expect(text({ ...heldConflict, kind: "status", status: "maintenance" })).toBe("machine is “maintenance”, won’t start");
});
