import { expect, it } from "vitest";
import { countStatuses, statusKind } from "../status";
import { machine } from "../../test/fixtures";

it("anything but free and busy is 'other'", () => {
  expect([statusKind("free"), statusKind("busy"), statusKind("maintenance"), statusKind(null)]).toEqual(["free", "busy", "other", "other"]);
  expect(countStatuses([machine("a", "free"), machine("b", "busy"), machine("c", "free"), machine("d", "")])).toEqual({ free: 2, busy: 1, other: 1 });
});
