<script setup lang="ts">
import { computed } from "vue";
import type { Conflict, PendingRun } from "../../api/types";
import PanelCard from "../../components/ui/PanelCard.vue";
import SkeletonBlock from "../../components/ui/SkeletonBlock.vue";
import StatusPill from "../../components/ui/StatusPill.vue";
import { useNow } from "../../composables/useNow";
import { ago, shortDateTime, yourTime } from "../../lib/time";

const props = defineProps<{ pending: PendingRun[] | null; conflicts: Conflict[] }>();
const now = useNow();
const count = computed(() => (props.pending?.length ? `${props.pending.length} waiting` : ""));

/** the slot a queued run could take, if any */
function clash(run: string) {
  return props.conflicts.find((c) => c.kind === "queued" && c.run === run);
}
</script>

<template>
  <PanelCard title="Queue" :count="count">
    <SkeletonBlock v-if="!pending" kind="rows" :count="3" />
    <p v-else-if="!pending.length" class="empty">No PipelineRuns are waiting for a machine.</p>
    <div v-else class="table-scroll">
      <table>
        <thead><tr><th>PipelineRun</th><th>Needs</th><th>Waiting</th></tr></thead>
        <tbody>
          <tr v-for="p in pending" :key="p.name">
            <td class="mono">
              {{ p.name }}
              <div v-if="clash(p.name)" class="hint warn">Could take the {{ yourTime(clash(p.name)!.start_minute) }} slot</div>
              <div v-if="p.held" class="hint warn">Held: {{ p.held }}</div>
            </td>
            <td>
              <template v-if="p.machines.length">
                <span v-for="m in p.machines" :key="m.name" class="tag">{{ m.name }} <StatusPill :status="m.status" /></span>
              </template>
              <span v-else class="hint">No machine label, so the controller skips it</span>
            </td>
            <td class="num" data-label="Waiting" :title="p.created ? `Created ${shortDateTime(p.created)}` : undefined">
              {{ ago(p.created, now) ?? "–" }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </PanelCard>
</template>

<style scoped>
.tag { display: inline-flex; align-items: center; gap: 5px; margin: 0 6px 2px 0; white-space: nowrap; }
.warn { color: var(--other); }
</style>
