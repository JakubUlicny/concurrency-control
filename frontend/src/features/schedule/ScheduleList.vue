<script setup lang="ts">
import { computed, reactive } from "vue";
import { NO_MACHINE, type RunInfo, type Schedule } from "../../api/types";
import ConflictText from "../conflicts/ConflictText.vue";
import {
  filterMachines, groupsInUse, hasFailure, isFiltering, listMachines, NO_QUERY, OUTCOME, outcomesInUse, runReason,
  runWhen, type ListRow, type Outcome, type ScheduleQuery,
} from "../../lib/schedule";
import { clock, tzName } from "../../lib/time";
import RunDetails from "./RunDetails.vue";
import ScheduleLegend from "./ScheduleLegend.vue";

// The schedule as one table: a header row per machine, then its slots and the runs that weren't
// on the sheet, in time order. A failed run's tasks open in a row under it, on demand.
const props = withDefaults(defineProps<{ schedule: Schedule; query?: ScheduleQuery }>(), { query: () => NO_QUERY });

const list = computed(() => listMachines(props.schedule));
const filtering = computed(() => isFiltering(props.query));
const machines = computed(() => filterMachines(list.value.machines, props.query));
const groups = computed(() => groupsInUse(props.schedule));
const outcomes = computed(() => outcomesInUse(props.schedule));

// the rows whose failure is open
const open = reactive(new Set<string>());
const toggle = (key: string) => (open.has(key) ? open.delete(key) : open.add(key));

const name = (row: ListRow) => (row.kind === "slot" ? row.job.job : row.run.name);
const outcomeOf = (row: ListRow): Outcome | null => (row.kind === "slot" ? row.outcome : row.run.result);
const runOf = (row: ListRow): RunInfo | null => row.run;
const conflictsOf = (row: ListRow) => (row.kind === "slot" ? row.conflicts : []);
function time(row: ListRow) {
  const end = row.kind === "extra" && row.run.end == null ? "now" : clock(row.end);
  return `${clock(row.start)}–${end}`;
}
function rowClass(row: ListRow) {
  return row.kind === "slot" ? [row.state, row.conflicts.length ? "conflict" : ""] : ["extra", "past"];
}
function meta(run: RunInfo) {
  const reason = runReason(run);
  // the result is already written next to it: "running" + "since 1:25 (45m)"
  const when = runWhen(run).replace(/^(running|queued) /, "");
  return (reason ? `${reason} · ` : "") + when;
}
</script>

<template>
  <p v-if="filtering && !machines.length" class="empty">Nothing that day matches the search or filter.</p>
  <div v-else class="list">
    <table>
      <colgroup>
        <col class="c-time" />
        <col class="c-job" />
        <col />
      </colgroup>
      <thead>
        <tr><th>Time ({{ tzName() }})</th><th>Job</th><th>Result</th></tr>
      </thead>
      <tbody v-for="m in machines" :key="m.machine">
        <tr class="machine">
          <th colspan="3" scope="colgroup">
            {{ m.sheetName }}
            <span v-if="m.machine !== m.sheetName" class="mono ctl">{{ m.machine }}</span>
            <span v-if="m.hardware" class="note">{{ m.hardware }}</span>
            <em v-if="m.managed === false" class="note">not managed by the controller</em>
            <em v-if="!m.onSheet && m.machine !== NO_MACHINE" class="note">not on the sheet</em>
          </th>
        </tr>
        <template v-for="row in m.rows" :key="row.key">
          <tr :class="rowClass(row)">
            <td class="time">{{ time(row) }}</td>
            <td class="job" :class="`group-${row.group}`" :title="name(row)">
              <span class="jobname">{{ name(row) }}</span>
              <span v-if="row.kind === 'extra'" class="tag">not on the schedule</span>
            </td>
            <td class="result">
              <div v-for="(c, i) in conflictsOf(row)" :key="i" class="clash">⚠︎ <ConflictText :conflict="c" short /></div>
              <template v-if="outcomeOf(row)">
                <span class="outcome">
                  <b class="outcome-icon" :class="outcomeOf(row)" aria-hidden="true">{{ OUTCOME[outcomeOf(row)!].icon }}</b>
                  {{ OUTCOME[outcomeOf(row)!].label }}
                </span>
                <span v-if="runOf(row)" class="meta">{{ meta(runOf(row)!) }}</span>
                <button
                  v-if="hasFailure(runOf(row))"
                  type="button"
                  class="more"
                  :aria-expanded="open.has(row.key)"
                  @click="toggle(row.key)"
                >{{ open.has(row.key) ? "hide" : "why?" }}</button>
              </template>
              <span v-else-if="row.kind === 'slot' && row.state === 'now'" class="meta">in its slot now, no run yet</span>
            </td>
          </tr>
          <tr v-if="open.has(row.key) && runOf(row)" class="detail">
            <td colspan="3"><RunDetails :run="runOf(row)!" :failure="true" /></td>
          </tr>
        </template>
      </tbody>
    </table>
    <p v-if="list.free.length && !filtering" class="free">Free all day: {{ list.free.join(", ") }}</p>
  </div>
  <ScheduleLegend :groups="groups" :states="false" :outcomes="outcomes" />
</template>

<style scoped>
.list { border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
table { table-layout: fixed; font-size: 13px; }
.c-time { width: 112px; }
.c-job { width: 44%; }
thead th { background: var(--row-alt); }
td { padding: 5px 8px; vertical-align: baseline; }

/* a machine starts its own block */
.machine th { padding: 12px 8px 5px; font-size: 13px; font-weight: 650; color: var(--text); background: var(--surface); }
tbody + tbody .machine th { border-top: 1px solid var(--border); }
.ctl { margin-left: 8px; font-size: 11px; font-weight: 400; color: var(--muted); }
.note { margin-left: 8px; font-size: 12px; font-weight: 400; color: var(--muted); }

.time { color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; border-left: 3px solid transparent; }
/* the job's group as a thin edge, so the row's state is what stands out */
.job { font-family: var(--mono); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-left: 3px solid var(--g); }
.tag { margin-left: 6px; font-family: system-ui, sans-serif; font-size: 11px; color: var(--muted); }
.result { overflow-wrap: anywhere; }
.outcome { font-weight: 600; margin-right: 8px; white-space: nowrap; }
.meta { color: var(--muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
.more { font: inherit; font-size: 12px; font-weight: 400; color: var(--accent); background: none; border: 0; padding: 0 2px; margin-left: 6px; cursor: pointer; }
.more:hover { text-decoration: underline; }
.clash { color: var(--other); font-weight: 600; }
.clash :deep(code) { font-size: 11px; }

/* done: softer; now: bold with an ink edge; conflict: red */
.past .jobname { color: var(--muted); }
.now td { font-weight: 600; }
.now .time { color: var(--text); border-left-color: var(--now); }
.conflict .jobname { color: var(--other); font-weight: 600; }
.extra .job { border-left-style: dashed; }
.detail td { padding: 2px 8px 10px 128px; font-size: 12px; background: var(--row-alt); }
.free { margin: 0; padding: 8px; color: var(--muted); font-size: 12px; border-top: 1px solid var(--border); }

@media (max-width: 560px) {
  .list { border: 0; border-radius: 0; }
  .machine th { display: block; padding: 12px 0 4px; }
  tbody + tbody .machine th { border-top: 0; }
  tr:not(.machine) { padding: 6px 0 6px 8px; }
  colgroup { display: none; }
  .time, .result { padding: 0; }
  .time, .now .time { border-left: 0; }
  .job { white-space: normal; overflow-wrap: anywhere; padding: 0 0 0 6px; }
  .detail td { padding: 4px 0 8px; }
  .free { padding: 8px 0; }
}
</style>
