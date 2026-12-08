<script setup lang="ts">
import { computed } from "vue";
import type { Run } from "../../api/types";
import PanelCard from "../../components/ui/PanelCard.vue";
import SkeletonBlock from "../../components/ui/SkeletonBlock.vue";
import { useNow } from "../../composables/useNow";
import { ago, shortDateTime } from "../../lib/time";

const props = defineProps<{ runs: Run[] | null }>();
const now = useNow();
const count = computed(() => {
  const n = props.runs?.length ?? 0;
  return n ? `${n} run${n === 1 ? "" : "s"}` : "";
});
</script>

<template>
  <PanelCard title="Running" :count="count">
    <SkeletonBlock v-if="!runs" kind="rows" :count="3" />
    <p v-else-if="!runs.length" class="empty">No PipelineRuns are holding machines.</p>
    <div v-else class="table-scroll">
      <table>
        <thead><tr><th>PipelineRun</th><th>Machines</th><th>Running for</th></tr></thead>
        <tbody>
          <tr v-for="r in runs" :key="r.name">
            <td class="mono">{{ r.name }}</td>
            <td>
              <span v-for="m in r.machines" :key="m.name" class="tag">
                {{ m.name }}<span v-if="m.until === 'task'" class="hint">(task)</span>
              </span>
            </td>
            <td class="num" data-label="Running for" :title="r.start ? `Started ${shortDateTime(r.start)}` : undefined">
              {{ ago(r.start, now) ?? "–" }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </PanelCard>
</template>

<style scoped>
.tag { display: inline-flex; align-items: center; gap: 5px; margin: 0 6px 2px 0; white-space: nowrap; }
</style>
