<script setup lang="ts">
import { computed } from "vue";
import type { Status } from "../../api/types";
import { countStatuses } from "../../lib/status";

const props = defineProps<{ status: Status | null }>();

const tiles = computed(() => {
  const counts = props.status ? countStatuses(props.status.machines) : null;
  const n = (v: number | undefined) => (v == null ? "–" : String(v));
  return [
    { key: "free", label: "Free", value: n(counts?.free) },
    { key: "busy", label: "Busy", value: n(counts?.busy) },
    { key: "other", label: "Unknown status", value: n(counts?.other) },
    { key: "queued", label: "Queued runs", value: n(props.status?.pending.length) },
  ];
});
</script>

<template>
  <section class="summary" aria-label="Summary">
    <div v-for="t in tiles" :key="t.key" class="tile">
      <span class="n">{{ t.value }}</span>
      <span class="l"><i class="sw" :class="t.key" />{{ t.label }}</span>
    </div>
  </section>
</template>

<style scoped>
.summary { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.tile { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 14px; display: flex; flex-direction: column; }
.n { font-size: 26px; font-weight: 650; font-variant-numeric: tabular-nums; }
.l { color: var(--muted); font-size: 13px; display: flex; align-items: center; gap: 6px; }
.sw { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.sw.free { background: var(--free); }
.sw.busy { background: var(--busy); }
.sw.other { background: var(--other); }
.sw.queued { background: var(--queued); }
@media (max-width: 900px) {
  .summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
