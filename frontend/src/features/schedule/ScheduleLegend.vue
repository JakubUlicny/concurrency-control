<script setup lang="ts">
import { GROUP_LABEL, OUTCOME, type JobGroupKey, type Outcome } from "../../lib/schedule";

// Job groups by color, (on the timeline) what the rings and fading mean, and the runs' results.
withDefaults(defineProps<{ groups: JobGroupKey[]; states: boolean; outcomes?: Outcome[]; extras?: boolean }>(), {
  outcomes: () => [],
  extras: false,
});
</script>

<template>
  <div class="legend">
    <span v-for="g in groups" :key="g" :class="`group-${g}`"><i class="swatch" />{{ GROUP_LABEL[g] }}</span>
    <template v-if="states">
      <span class="sep" aria-hidden="true" />
      <span><i class="state now" />In its slot now</span>
      <span><i class="state conflict" />⚠︎ Conflict</span>
      <span><i class="state past" />Done</span>
    </template>
    <template v-if="outcomes.length || extras">
      <span class="sep" aria-hidden="true" />
      <span v-for="o in outcomes" :key="o" class="outcome">
        <b class="outcome-icon" :class="o" aria-hidden="true">{{ OUTCOME[o].icon }}</b>{{ OUTCOME[o].label }}
      </span>
      <span v-if="extras"><i class="extra" />Not on the schedule</span>
    </template>
  </div>
</template>

<style scoped>
.legend { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-top: 10px; color: var(--muted); font-size: 12px; }
.legend > span { display: inline-flex; align-items: center; gap: 6px; }
.legend > span:not(.sep) { color: var(--text); }
i { width: 18px; height: 12px; border-radius: 3px; display: inline-block; }
.swatch { background: color-mix(in oklab, var(--g) var(--group-tint), var(--surface)); border: 1px solid color-mix(in oklab, var(--g) 60%, var(--surface)); border-left: 4px solid var(--g); }
.state { background: var(--bar-bg); border: 1px solid var(--bar-border); }
.state.now { border: 2px solid var(--now); }
.state.conflict { border: 2px solid var(--other); }
.state.past { background: color-mix(in oklab, var(--group-other) 9%, var(--surface)); border-color: color-mix(in oklab, var(--group-other) 35%, var(--surface)); }
.extra { height: 10px; border: 1px dashed var(--muted); }
.outcome { gap: 3px; }
.sep { width: 1px; height: 14px; background: var(--border); }
</style>
