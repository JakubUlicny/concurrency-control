<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import AppHeader from "./components/layout/AppHeader.vue";
import { useDashboard } from "./composables/useDashboard";
import ConflictBanner from "./features/conflicts/ConflictBanner.vue";
import LogPanel from "./features/log/LogPanel.vue";
import MachinesPanel from "./features/machines/MachinesPanel.vue";
import ErrorBanner from "./features/overview/ErrorBanner.vue";
import SummaryTiles from "./features/overview/SummaryTiles.vue";
import QueuePanel from "./features/runs/QueuePanel.vue";
import RunningPanel from "./features/runs/RunningPanel.vue";
import SchedulePanel from "./features/schedule/SchedulePanel.vue";

// The page layout: reads the shared data and hands each section what it shows.
const { status, schedule, logs, conflicts, start, stop, refresh } = useDashboard();
const s = computed(() => status.data.value);

onMounted(start);
onUnmounted(stop);
</script>

<template>
  <AppHeader
    :namespace="s?.namespace ?? ''"
    :loading="status.loading.value"
    :error="status.error.value"
    :last-ok="status.lastOk.value"
    @refresh="refresh"
  />
  <main class="wrap stack">
    <ErrorBanner :errors="s?.errors ?? []" />
    <ConflictBanner :conflicts="conflicts" />
    <SummaryTiles :status="s" />
    <MachinesPanel
      :machines="s?.machines ?? null"
      :task-label="s?.task_label ?? ''"
      :upcoming="schedule.data.value?.upcoming ?? {}"
      :conflicts="conflicts"
    />
    <div class="cols">
      <RunningPanel :runs="s?.runs ?? null" />
      <QueuePanel :pending="s?.pending ?? null" :conflicts="conflicts" />
    </div>
    <SchedulePanel :schedule="schedule.data.value" :loading="schedule.loading.value" />
    <LogPanel :logs="logs.data.value" :busy="logs.loading.value" />
  </main>
</template>

<style scoped>
.stack { display: flex; flex-direction: column; gap: 16px; padding-bottom: 16px; }
.cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; }
@media (max-width: 900px) {
  .cols { grid-template-columns: minmax(0, 1fr); }
}
</style>
