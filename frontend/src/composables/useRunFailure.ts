import { reactive } from "vue";
import { api } from "../api/client";
import type { RunFailure } from "../api/types";

export interface FailureState {
  data: RunFailure | null;
  error: string | null;
  loading: boolean;
}

// One request per run for the whole page: a finished run's failure doesn't change.
const cache = new Map<string, FailureState>();

/**
 * Why a run failed (its failed tasks), asked for the first time someone looks at it.
 * The returned state fills in when the answer arrives; after an error the next call asks again.
 */
export function runFailure(name: string): FailureState {
  const cached = cache.get(name);
  if (cached) return cached;
  const state = reactive<FailureState>({ data: null, error: null, loading: true });
  cache.set(name, state);
  api
    .runFailure(name)
    .then((data) => {
      state.data = data;
    })
    .catch((e: unknown) => {
      state.error = e instanceof Error ? e.message : String(e);
      cache.delete(name);
    })
    .finally(() => {
      state.loading = false;
    });
  return state;
}

/** For tests. */
export function clearRunFailures() {
  cache.clear();
}
