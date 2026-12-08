import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useDelayedFlag } from "../useDelayedFlag";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  const source = ref(false);
  const scope = effectScope();
  const shown = scope.run(() => useDelayedFlag(source))!;
  return { source, shown, scope };
}

describe("useDelayedFlag", () => {
  it("a quick load never shows", async () => {
    const { source, shown } = setup();
    source.value = true;
    await nextTick();
    vi.advanceTimersByTime(250);
    source.value = false;
    await nextTick();
    vi.advanceTimersByTime(1000);
    expect(shown.value).toBe(false);
  });

  it("a slow load shows after 300 ms and stays at least 400 ms", async () => {
    const { source, shown } = setup();
    source.value = true;
    await nextTick();
    vi.advanceTimersByTime(299);
    expect(shown.value).toBe(false);
    vi.advanceTimersByTime(1);
    expect(shown.value).toBe(true);

    vi.advanceTimersByTime(100); // done 100 ms after it showed
    source.value = false;
    await nextTick();
    vi.advanceTimersByTime(299);
    expect(shown.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shown.value).toBe(false);
  });

  it("stops its timers with its scope", async () => {
    const { source, shown, scope } = setup();
    source.value = true;
    await nextTick();
    scope.stop();
    vi.advanceTimersByTime(1000);
    expect(shown.value).toBe(false);
  });
});
