<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { Conflict, Job, RunInfo } from "../../api/types";
import ConflictText from "../conflicts/ConflictText.vue";
import { sameSlot } from "../../lib/conflicts";
import { GROUP_LABEL, jobGroup, type JobState, type Outcome } from "../../lib/schedule";
import { clock, gmt } from "../../lib/time";
import RunDetails from "./RunDetails.vue";

// Shown over a timeline bar on hover or keyboard focus; positioned above it, or below near the top.
// A slot on the sheet has a job (and maybe the run that filled it); a run that wasn't on the
// sheet has only the run and its machine.
const props = defineProps<{
  job: Job | null;
  run: RunInfo | null;
  machine: string;
  state: JobState;
  outcome: Outcome | null;
  conflicts: Conflict[];
  anchor: DOMRect;
}>();

const el = ref<HTMLElement>();
const position = ref<{ left: number; top?: number; bottom?: number }>({ left: 0, top: 0 });
const clashes = computed(() => (props.job ? props.conflicts.filter((c) => sameSlot(c, props.job!)) : []));

watch(
  () => props.anchor,
  async (r) => {
    await nextTick();
    const w = el.value?.offsetWidth ?? 0;
    const h = el.value?.offsetHeight ?? 0;
    const left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
    // above the bar, held by its bottom edge so it grows upwards when the failed tasks arrive
    position.value = r.top - h - 6 < 8 ? { left, top: r.bottom + 6 } : { left, bottom: window.innerHeight - r.top + 6 };
  },
  { immediate: true },
);
const style = computed(() => ({
  left: `${position.value.left}px`,
  top: position.value.top != null ? `${position.value.top}px` : "auto",
  bottom: position.value.bottom != null ? `${position.value.bottom}px` : "auto",
}));
</script>

<template>
  <Teleport to="body">
    <div ref="el" class="tip" role="tooltip" :style="style">
      <template v-if="job">
        <b>{{ job.job }}</b>
        <div>{{ GROUP_LABEL[jobGroup(job.job)] }} · {{ job.sheet_name }}<template v-if="job.hardware"> ({{ job.hardware }})</template></div>
        <div>
          Slot {{ clock(job.start_minute) }}–{{ clock(job.end_minute) }}<template v-if="job.gmt_start != null">
            · {{ gmt(job.gmt_start) }} GMT in the sheet</template>
        </div>
        <div v-if="state === 'now' && !run">In its slot now, no run yet</div>
        <div v-else-if="state === 'now'">In its slot now</div>
        <div v-if="outcome === 'missed'" class="sep">○ No run found for this slot</div>
      </template>
      <template v-else>
        <b>Not on the schedule</b>
        <div>{{ machine }}</div>
      </template>
      <RunDetails v-if="run" class="sep" :run="run" :failure="true" />
      <div v-for="(c, i) in clashes" :key="i" class="clash">⚠︎ <ConflictText :conflict="c" short /></div>
    </div>
  </Teleport>
</template>

<style scoped>
.tip { position: fixed; z-index: 10; max-width: 380px; background: var(--text); color: var(--surface); border-radius: 6px; padding: 7px 10px; font-size: 12px; line-height: 1.45; pointer-events: none; box-shadow: 0 4px 14px rgba(0, 0, 0, .18); }
b { font-family: var(--mono); font-weight: 600; overflow-wrap: anywhere; }
.clash { margin-top: 4px; font-weight: 600; }
.sep { margin-top: 5px; padding-top: 5px; border-top: 1px solid color-mix(in oklab, var(--surface) 25%, transparent); }
/* the tip is inverted (light text on ink), where the status colors don't hold up: the symbols do */
.tip :deep(.outcome-icon) { color: inherit; }
.clash :deep(code) { font-size: 11px; }
</style>
