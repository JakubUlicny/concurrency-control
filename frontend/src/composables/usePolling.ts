import { ref, shallowRef, type Ref, type ShallowRef } from "vue";

export interface Poller<T> {
  data: ShallowRef<T | null>;
  error: Ref<string | null>;
  loading: Ref<boolean>;
  lastOk: Ref<number | null>; // ms timestamp of the last successful load
  refresh: () => Promise<void>;
  start: () => void;
  stop: () => void;
}

/**
 * Loads `load()` now and every `interval` ms while the tab is visible, and again when
 * the tab comes back. A failed load keeps the last data and sets `error`.
 * interval 0: only on refresh().
 */
export function usePolling<T>(load: () => Promise<T>, interval: number, onSuccess?: () => void): Poller<T> {
  const data = shallowRef<T | null>(null);
  const error = ref<string | null>(null);
  const loading = ref(false);
  const lastOk = ref<number | null>(null);
  let inflight: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  function refresh(): Promise<void> {
    // one request at a time; a refresh during a load waits for that load
    inflight ??= (async () => {
      loading.value = true;
      try {
        data.value = await load();
        error.value = null;
        lastOk.value = Date.now();
        onSuccess?.();
      } catch (e) {
        error.value = e instanceof Error ? e.message : String(e);
      } finally {
        loading.value = false;
        inflight = null;
      }
    })();
    return inflight;
  }

  const visible = () => document.visibilityState !== "hidden";
  const onVisibility = () => { if (visible()) void refresh(); };

  return {
    data, error, loading, lastOk, refresh,
    start() {
      void refresh();
      if (interval > 0) timer = setInterval(() => { if (visible()) void refresh(); }, interval);
      document.addEventListener("visibilitychange", onVisibility);
    },
    stop() {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
