<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { NO_MACHINE, type Schedule } from "../../api/types";
import {
  GROUP_LABEL, groupsInUse, layoutTimeline, matchingKeys, NO_QUERY, OUTCOME, outcomesInUse, slotKey, STATE_LABEL,
  type Bar, type ExtraBar, type ScheduleQuery,
} from "../../lib/schedule";
import { clock, tzName } from "../../lib/time";
import JobTooltip from "./JobTooltip.vue";
import ScheduleLegend from "./ScheduleLegend.vue";

const props = withDefaults(defineProps<{ schedule: Schedule; query?: ScheduleQuery }>(), { query: () => NO_QUERY });

const LABEL_PX = 190; // the sticky machine column; 130 on phones (see the style)
const timeline = computed(() => layoutTimeline(props.schedule));
// with a search or filter on: only machines with a match, and the bars that don't match fade
const matching = computed(() => matchingKeys(props.schedule, props.query));
const barMatches = (machine: string, bar: Bar) => !matching.value || matching.value.has(`${machine}|${slotKey(bar.job)}`);
const extraMatches = (extra: ExtraBar) => !matching.value || matching.value.has(`${extra.machine}|extra|${extra.run.name}`);
const rows = computed(() => {
  const all = timeline.value?.rows ?? [];
  return matching.value ? all.filter((r) => r.bars.some((b) => barMatches(r.machine, b)) || r.extras.some(extraMatches)) : all;
});
const groups = computed(() => groupsInUse(props.schedule));
const outcomes = computed(() => outcomesInUse(props.schedule));
const hasExtras = computed(() => props.schedule.unscheduled.length > 0);
const hovered = ref<{ bar: Bar | null; extra: ExtraBar | null; anchor: DOMRect } | null>(null);
const scroller = ref<HTMLElement>();

function show(event: Event, bar: Bar | null, extra: ExtraBar | null = null) {
  hovered.value = { bar, extra, anchor: (event.currentTarget as HTMLElement).getBoundingClientRect() };
}
const hide = () => (hovered.value = null);

function ariaLabel(bar: Bar) {
  const state = STATE_LABEL[bar.state];
  const outcome = bar.outcome ? `, ${OUTCOME[bar.outcome].label}` : "";
  return `${bar.job.job} (${GROUP_LABEL[bar.group]}), ${clock(bar.job.start_minute)} to ${clock(bar.job.end_minute)}${state ? `, ${state}` : ""}${outcome}`;
}
function extraLabel(extra: ExtraBar) {
  const r = extra.run;
  return `${r.name}, not on the schedule, ${clock(r.start_minute)} to ${clock(r.end_minute)}, ${OUTCOME[r.result].label}`;
}

// open with "now" a little past the middle: the last hours' results on the left, what's next on the right
onMounted(() => {
  const el = scroller.value;
  const now = timeline.value?.now;
  if (!el || now == null || el.scrollWidth <= el.clientWidth) return;
  const label = parseFloat(getComputedStyle(el).getPropertyValue("--label")) || LABEL_PX;
  el.scrollLeft = Math.max(0, ((el.scrollWidth - label) * now) / 100 - (el.clientWidth - label) * 0.55);
});
</script>

<template>
  <p v-if="timeline && matching && !rows.length" class="empty">Nothing that day matches the search or filter.</p>
  <template v-else-if="timeline">
    <div ref="scroller" class="tl" @scroll.passive="hide">
      <div class="inner" :style="{ '--track-min': `${timeline.minWidthPx}px` }">
        <div class="row head">
          <div class="label">Machine · {{ tzName() }}</div>
          <div class="track">
            <div v-for="t in timeline.ticks" :key="t.minute" class="tick" :style="{ left: `${t.left}%` }">
              <span>{{ clock(t.minute) }}</span>
            </div>
          </div>
        </div>

        <div
          v-for="(row, i) in rows"
          :key="row.machine"
          class="row"
          :class="{ alt: i % 2 === 1, lanes: row.extras.length > 0, offsheet: !row.onSheet && (i === 0 || rows[i - 1]?.onSheet) }"
        >
          <div class="label">
            <span class="name" :title="row.sheetName">{{ row.sheetName }}</span>
            <span v-if="row.machine !== row.sheetName" class="hw ctl" :title="`the controller’s name: ${row.machine}`">{{ row.machine }}</span>
            <span v-if="!row.onSheet && row.machine !== NO_MACHINE" class="hw"><em>not on the sheet</em></span>
            <span v-if="row.hardware || row.managed === false" class="hw">
              {{ row.hardware }}<template v-if="row.hardware && row.managed === false"> · </template>
              <em v-if="row.managed === false">not managed</em>
            </span>
          </div>
          <div class="track">
            <div v-for="t in timeline.ticks" :key="t.minute" class="tick" :style="{ left: `${t.left}%` }" />
            <template v-for="bar in row.bars" :key="bar.index">
              <div
                class="bar"
                :class="[bar.state, `group-${bar.group}`, { dim: !barMatches(row.machine, bar) }]"
                :style="{ left: `${bar.left}%`, width: `calc(${bar.width}% - 2px)` }"
                tabindex="0"
                :aria-label="ariaLabel(bar)"
                @mouseenter="show($event, bar)"
                @mouseleave="hide"
                @focus="show($event, bar)"
                @blur="hide"
              ><span v-if="bar.outcome" class="outcome-icon" :class="bar.outcome">{{ OUTCOME[bar.outcome].icon }}</span>{{ bar.label.inside ? bar.job.job : "" }}</div>
              <div
                v-if="!bar.label.inside"
                class="bar-label"
                :class="[bar.state, { dim: !barMatches(row.machine, bar) }]"
                :style="{ left: `calc(${bar.label.left}% + 4px)`, width: `calc(${bar.label.width}% - 10px)` }"
                aria-hidden="true"
              >{{ bar.job.job }}</div>
            </template>
            <div
              v-for="extra in row.extras"
              :key="extra.key"
              class="extra"
              :class="[`group-${extra.group}`, { dim: !extraMatches(extra) }]"
              :style="{ left: `${extra.left}%`, width: `calc(${extra.width}% - 2px)` }"
              tabindex="0"
              :aria-label="extraLabel(extra)"
              @mouseenter="show($event, null, extra)"
              @mouseleave="hide"
              @focus="show($event, null, extra)"
              @blur="hide"
            ><span class="outcome-icon" :class="extra.run.result">{{ OUTCOME[extra.run.result].icon }}</span>{{ extra.labelInside ? extra.run.name : "" }}</div>
          </div>
        </div>

        <div v-if="timeline.now != null" class="now-line" :style="{ '--p': timeline.now / 100 }">
          <span>now {{ clock(schedule.now_minute!) }}</span>
        </div>
      </div>
    </div>

    <ScheduleLegend :groups="groups" :states="true" :outcomes="outcomes" :extras="hasExtras" />

    <JobTooltip
      v-if="hovered"
      :job="hovered.bar?.job ?? null"
      :run="hovered.bar?.run ?? hovered.extra?.run ?? null"
      :machine="hovered.bar?.job.machine ?? hovered.extra?.machine ?? ''"
      :state="hovered.bar?.state ?? ''"
      :outcome="hovered.bar?.outcome ?? null"
      :conflicts="schedule.conflicts"
      :anchor="hovered.anchor"
    />
  </template>
</template>

<style scoped>
.tl { --label: 190px; overflow-x: auto; border: 1px solid var(--border); border-radius: 8px; }
/* the day is wider than the panel: an always-visible scrollbar says so (macOS hides overlay
   scrollbars until you scroll; a styled one is drawn all the time in Chrome and Safari) */
.tl::-webkit-scrollbar { height: 12px; }
.tl::-webkit-scrollbar-track { background: var(--row-alt); border-top: 1px solid var(--border); }
.tl::-webkit-scrollbar-thumb { background: color-mix(in oklab, var(--muted) 55%, var(--surface)); border-radius: 6px; border: 3px solid var(--row-alt); }
.tl::-webkit-scrollbar-thumb:hover { background: var(--muted); }
@supports not selector(::-webkit-scrollbar) {
  .tl { scrollbar-width: thin; scrollbar-color: var(--muted) var(--row-alt); }
}
.inner { position: relative; min-width: calc(var(--label) + var(--track-min)); }
.row { display: grid; grid-template-columns: var(--label) minmax(0, 1fr); }
.row + .row { border-top: 1px solid var(--grid); }
/* the controller's machines the sheet doesn't have come after the sheet's */
.row.offsheet { border-top: 2px solid var(--border); }
/* striped rows, so the eye can follow a machine across the night */
.row.alt, .row.alt .label { background: var(--row-alt); }
.label { position: sticky; left: 0; z-index: 2; background: var(--surface); border-right: 1px solid var(--border); padding: 6px 10px; display: flex; flex-direction: column; justify-content: center; min-width: 0; }
.name { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hw { color: var(--muted); font-size: 11px; }
.hw em { font-style: italic; }
.ctl { font-family: var(--mono); font-size: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.track { position: relative; height: 34px; }
/* a second lane under the slots, for runs that weren't on the sheet */
.row.lanes .track { height: 54px; }
.head .track { height: 26px; }
.head .label { color: var(--muted); font-size: 12px; }
.tick { position: absolute; top: 0; bottom: 0; border-left: 1px solid var(--grid); }
.tick span { position: absolute; top: 5px; left: 4px; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }

/* a bar is tinted with its group's color (--g, from .group-*), with a solid edge on the left;
   its state goes on top: a ring for now (ink) or a conflict (red), fading once it's done */
.bar {
  position: absolute; top: 5px; bottom: 5px; margin: 0 1px; padding: 0 6px 0 5px; border-radius: 4px;
  background: color-mix(in oklab, var(--g) var(--group-tint), var(--surface));
  border: 1px solid color-mix(in oklab, var(--g) 60%, var(--surface)); border-left: 4px solid var(--g);
  font: 11px/22px var(--mono); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
/* a finished slot fades (less color, softer text), but its result symbol stays strong */
.bar.past { background: color-mix(in oklab, var(--g) 9%, var(--surface)); border-color: color-mix(in oklab, var(--g) 30%, var(--surface)); border-left-color: color-mix(in oklab, var(--g) 55%, var(--surface)); color: var(--muted); }
.bar .outcome-icon { margin-right: 4px; min-width: 0; }
.bar.now, .bar.conflict { border-width: 2px 2px 2px 4px; line-height: 20px; font-weight: 600; }
.bar.now { border-top-color: var(--now); border-right-color: var(--now); border-bottom-color: var(--now); }
.bar.conflict { border-top-color: var(--other); border-right-color: var(--other); border-bottom-color: var(--other); }
.bar.conflict::before { content: "\26A0\FE0E "; color: var(--other); }
.bar-label { position: absolute; top: 5px; bottom: 5px; font: 11px/24px var(--mono); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
.bar-label.now { font-weight: 700; }
.bar-label.conflict { color: var(--other); font-weight: 700; }
.bar-label.past { color: var(--muted); }
.extra {
  position: absolute; top: 35px; height: 14px; margin: 0 1px; padding: 0 4px; border-radius: 3px; min-width: 6px;
  border: 1px dashed color-mix(in oklab, var(--g) 70%, var(--surface)); background: color-mix(in oklab, var(--g) 8%, var(--surface));
  font: 10px/12px var(--mono); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.extra .outcome-icon { margin-right: 3px; min-width: 0; }

/* not what the search or filter asks for */
.dim { opacity: .22; }
.now-line { position: absolute; top: 0; bottom: 0; width: 0; border-left: 2px solid var(--now); z-index: 1; pointer-events: none; left: calc(var(--label) + (100% - var(--label)) * var(--p)); }
.now-line span { position: absolute; top: 4px; left: 3px; font-size: 10px; font-weight: 700; color: var(--surface); background: var(--now); border-radius: 3px; padding: 0 4px; white-space: nowrap; }


@media (max-width: 560px) {
  .tl { --label: 130px; }
}
</style>
