<script setup lang="ts">
import { computed } from "vue";
import { clockTime } from "../../lib/time";
import ThemeToggle from "./ThemeToggle.vue";

const props = defineProps<{
  namespace: string;
  loading: boolean;
  error: string | null;
  lastOk: number | null;
}>();
defineEmits<{ refresh: [] }>();

const state = computed(() => (props.error ? "stale" : props.loading ? "loading" : "ok"));
const text = computed(() => {
  if (props.error) {
    return props.lastOk ? `Can't reach the dashboard · last update ${clockTime(props.lastOk)}` : "Can't reach the dashboard";
  }
  return props.lastOk ? `Updated ${clockTime(props.lastOk)}` : "Loading…";
});
</script>

<template>
  <header class="top">
    <div class="wrap inner">
      <div>
        <h1>Concurrency Control</h1>
        <p class="sub">
          Test machine allocation for PipelineRuns<template v-if="namespace"> in <code>{{ namespace }}</code></template>
        </p>
      </div>
      <div class="live" :class="state" title="Status refreshes every 15 seconds">
        <span class="dot" aria-hidden="true" />
        <span>{{ text }}</span>
        <button type="button" class="btn" @click="$emit('refresh')">Refresh</button>
        <ThemeToggle />
      </div>
    </div>
  </header>
</template>

<style scoped>
.top { background: var(--surface); border-bottom: 1px solid var(--border); margin-bottom: 16px; }
.inner { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding-top: 12px; padding-bottom: 12px; }
.sub { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
.live { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; flex-wrap: wrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--free); }
.stale .dot { background: var(--other); }
.loading .dot { animation: pulse 1s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: .3; } }
</style>
