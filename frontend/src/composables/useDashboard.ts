import { computed } from "vue";
import { api } from "../api/client";
import { usePolling } from "./usePolling";

export const STATUS_EVERY = 15_000;
export const LOG_EVERY = 5_000;

function createDashboard() {
  // the schedule's conflicts are computed from the status, so read it right after each status read
  const schedule = usePolling(() => api.schedule(), 0); // the current night
  const status = usePolling(api.status, STATUS_EVERY, () => void schedule.refresh());
  const logs = usePolling(api.logs, LOG_EVERY);

  const conflicts = computed(() => schedule.data.value?.conflicts ?? []);

  return {
    status,
    schedule,
    logs,
    conflicts,
    start() {
      status.start();
      logs.start();
    },
    stop() {
      status.stop();
      logs.stop();
    },
    refresh() {
      void status.refresh();
      void logs.refresh();
    },
  };
}

let dashboard: ReturnType<typeof createDashboard> | undefined;

/** The dashboard's data, shared by the whole app. */
export function useDashboard() {
  dashboard ??= createDashboard();
  return dashboard;
}
