<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from "vue";
import type { LogLevel, Logs } from "../../api/types";
import PanelCard from "../../components/ui/PanelCard.vue";
import SkeletonBlock from "../../components/ui/SkeletonBlock.vue";
import { countLevels, filterLogs, isSection, LEVELS } from "../../lib/logs";

const props = defineProps<{ logs: Logs | null; busy?: boolean }>();

const LABEL: Record<LogLevel, string> = { INFO: "Info", WARNING: "Warning", ERROR: "Error" };
const levels = reactive(new Set<LogLevel>(LEVELS));
const query = ref("");
const follow = ref(true);
const box = ref<HTMLElement>();

const entries = computed(() => props.logs?.entries ?? []);
const counts = computed(() => countLevels(entries.value));
const shown = computed(() => filterLogs(entries.value, levels, query.value));
const note = computed(() => {
  if (!props.logs) return "";
  const missing = props.logs.missing;
  return missing.length
    ? `Not written yet: ${missing.map((l) => `${l.toLowerCase()}.log`).join(", ")}`
    : `Last ${entries.value.length} entries across info, warning and error logs`;
});

function toggle(level: LogLevel) {
  if (levels.has(level)) levels.delete(level);
  else levels.add(level);
}

// follow keeps the newest entry in view; scrolling up pauses it, scrolling back to the bottom resumes it
function onScroll() {
  const b = box.value!;
  follow.value = b.scrollHeight - b.scrollTop - b.clientHeight < 24;
}
watch([shown, follow], async () => {
  if (!follow.value) return;
  await nextTick();
  if (box.value) box.value.scrollTop = box.value.scrollHeight;
}, { flush: "post" });
</script>

<template>
  <PanelCard title="Execution log" :busy="busy">
    <template #actions>
      <div class="tools">
        <div class="chips" role="group" aria-label="Log levels">
          <button
            v-for="level in LEVELS"
            :key="level"
            type="button"
            class="chip"
            :class="[level, { on: levels.has(level) }]"
            :aria-pressed="levels.has(level)"
            @click="toggle(level)"
          >{{ LABEL[level] }} <span>{{ counts[level] }}</span></button>
        </div>
        <input v-model="query" type="search" class="input" placeholder="Search log" aria-label="Search log">
        <label class="follow"><input v-model="follow" type="checkbox"> Follow</label>
      </div>
    </template>

    <div ref="box" class="log" tabindex="0" aria-label="Execution log" @scroll.passive="onScroll">
      <SkeletonBlock v-if="!logs" class="log-skeleton" kind="lines" :count="6" />
      <p v-else-if="!shown.length" class="empty">{{ entries.length ? "No log entries match the filter." : "The log is empty." }}</p>
      <div
        v-for="(e, i) in shown"
        :key="`${e.time}|${i}`"
        class="entry"
        :class="[e.level, { section: isSection(e) }]"
      >
        <span class="t">{{ e.time.replace(",", ".") }}</span>
        <span class="l">{{ e.level }}</span>
        <span class="m">{{ e.message }}</span>
      </div>
    </div>
    <p class="note">{{ note }}</p>
  </PanelCard>
</template>

<style scoped>
.tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.chips { display: flex; gap: 6px; }
.chip { font: inherit; padding: 3px 10px; cursor: pointer; color: var(--muted); background: var(--surface); border: 1px solid var(--border); border-radius: 7px; }
.chip span { font-variant-numeric: tabular-nums; }
.chip.on.INFO { color: var(--text); border-color: var(--muted); }
.chip.on.WARNING { color: var(--busy); border-color: currentColor; background: var(--busy-bg); }
.chip.on.ERROR { color: var(--other); border-color: currentColor; background: var(--other-bg); }
.follow { display: flex; align-items: center; gap: 5px; color: var(--muted); cursor: pointer; }

.log { height: 440px; overflow: auto; background: var(--log-bg); border: 1px solid var(--border); border-radius: 8px; font: 12px/1.5 var(--mono); }
.log .empty { padding: 12px; }
.log-skeleton { padding: 12px; }
.entry { display: grid; grid-template-columns: 23ch 7ch minmax(0, 1fr); gap: 12px; padding: 1px 10px; }
.entry.WARNING { background: var(--warn-row); }
.entry.ERROR, .entry.CRITICAL { background: var(--err-row); }
.t { color: var(--muted); white-space: nowrap; }
.l { font-weight: 600; color: var(--muted); }
.WARNING .l { color: var(--busy); }
.ERROR .l, .CRITICAL .l { color: var(--other); }
.m { white-space: pre-wrap; overflow-wrap: anywhere; }
.section .m { font-weight: 600; }
.note { margin: 6px 0 0; color: var(--muted); font-size: 12px; min-height: 1em; }

@media (max-width: 560px) {
  .tools { width: 100%; }
  .entry { display: block; padding: 3px 10px; }
  .t, .l { margin-right: 8px; }
  .m { display: block; }
}
</style>
