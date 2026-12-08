import { onScopeDispose, ref, watch, type Ref } from "vue";

/**
 * A loading flag that's calm to look at: it turns on only once `source` has been on for `delay` ms
 * (a quick poll shows nothing), and once on it stays on for at least `minShow` ms (no flash).
 */
export function useDelayedFlag(source: Ref<boolean>, { delay = 300, minShow = 400 } = {}): Ref<boolean> {
  const shown = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shownAt = 0;

  watch(
    source,
    (on) => {
      clearTimeout(timer);
      if (on && !shown.value) {
        timer = setTimeout(() => {
          shown.value = true;
          shownAt = Date.now();
        }, delay);
      } else if (!on && shown.value) {
        timer = setTimeout(() => (shown.value = false), Math.max(0, minShow - (Date.now() - shownAt)));
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => clearTimeout(timer));
  return shown;
}
