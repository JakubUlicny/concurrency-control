import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePolling } from "../usePolling";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("loads now and on every interval, and keeps the last data when a load fails", async () => {
  let n = 0;
  const load = vi.fn(async () => {
    n++;
    if (n === 2) throw new Error("down");
    return n;
  });
  const onSuccess = vi.fn();
  const p = usePolling(load, 1000, onSuccess);
  p.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(p.data.value).toBe(1);
  expect(onSuccess).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1000);
  expect(p.error.value).toBe("down");
  expect(p.data.value).toBe(1);

  await vi.advanceTimersByTimeAsync(1000);
  expect(p.data.value).toBe(3);
  expect(p.error.value).toBeNull();
  p.stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(load).toHaveBeenCalledTimes(3);
});

it("runs one request at a time", async () => {
  let resolve!: (v: number) => void;
  const load = vi.fn(() => new Promise<number>((r) => (resolve = r)));
  const p = usePolling(load, 0);
  const a = p.refresh();
  const b = p.refresh();
  expect(load).toHaveBeenCalledTimes(1);
  resolve(7);
  await Promise.all([a, b]);
  expect(p.data.value).toBe(7);
});
