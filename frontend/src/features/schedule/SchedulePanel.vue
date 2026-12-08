<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from "vue";
import { api } from "../../api/client";
import type { Schedule } from "../../api/types";
import PanelCard from "../../components/ui/PanelCard.vue";
import SkeletonBlock from "../../components/ui/SkeletonBlock.vue";
import { useNow } from "../../composables/useNow";
import { futureNight, isoDate, isTooOld, localMidnight, nightsForDay, projectDay } from "../../lib/day";
import {
  FILTER_LABEL, FILTER_ORDER, isFiltering, listMachines, tagCounts, type FilterTag, type ScheduleQuery,
} from "../../lib/schedule";
import { load, save } from "../../lib/storage";
import { tzName } from "../../lib/time";
import DayPicker from "./DayPicker.vue";
import ScheduleList from "./ScheduleList.vue";
import ScheduleTimeline from "./ScheduleTimeline.vue";

// The current night comes in with the dashboard's polling; the panel shows it as a local day.
const props = defineProps<{ schedule: Schedule | null; loading?: boolean }>();

type View = "timeline" | "list";
const VIEWS: { value: View; label: string }[] = [{ value: "timeline", label: "Timeline" }, { value: "list", label: "List" }];
const saved = load("schedule-view");
// phones start with the list; a choice made with the buttons is remembered
const view = ref<View>(saved === "timeline" || saved === "list" ? saved : matchMedia("(max-width: 700px)").matches ? "list" : "timeline");
function choose(v: View) {
  view.value = v;
  save("schedule-view", v);
}

// --------------------------------------------------------------- day picker
// The timeline is a calendar day in the viewer's time zone. web.py answers per night (GMT), so a
// day is put together from the nights it overlaps: the current night as polled, earlier ones read
// once, a night that hasn't started from the sheet alone (lib/day.ts).
const tick = useNow();
const today = computed(() => {
  void tick.value; // again on every tick, so "today" turns over at midnight
  return isoDate(new Date());
});
const picked = ref<string | null>(null); // null: today
const day = computed(() => picked.value ?? today.value);
const current = computed(() => props.schedule?.current_night ?? null);
const hasSlots = computed(() => (props.schedule?.slots.length ?? 0) > 0);
const pick = (d: string) => (picked.value = d === today.value ? null : d);

// earlier nights, read once: night -> its schedule, or why it couldn't be read
const earlier = reactive(new Map<string, { data: Schedule | null; error: string | null }>());
const needed = computed(() => (props.schedule && hasSlots.value ? nightsForDay(day.value) : []));
watch(
  [needed, current],
  ([nights, cur]) => {
    for (const night of nights) {
      if (!cur || night >= cur || earlier.has(night)) continue;
      const entry = reactive({ data: null as Schedule | null, error: null as string | null });
      earlier.set(night, entry);
      api.schedule(night).then(
        (data) => (entry.data = data),
        (e: unknown) => (entry.error = e instanceof Error ? e.message : String(e)),
      );
    }
  },
  { immediate: true },
);
const dayError = computed(() => needed.value.map((n) => earlier.get(n)?.error).find(Boolean) ?? null);
const shown = computed((): Schedule | null => {
  const s = props.schedule;
  if (!s || !hasSlots.value || !current.value) return s; // no sheet: the panel explains why
  const parts: Schedule[] = [];
  for (const night of needed.value) {
    if (night === current.value) parts.push(s);
    else if (night > current.value) parts.push(futureNight(s, night));
    else {
      const data = earlier.get(night)?.data;
      if (!data) return null; // still reading it
      parts.push(data);
    }
  }
  void tick.value;
  return projectDay(day.value, today.value, parts, s, new Date());
});

// What's on screen: the picked day once its nights are read. Until then the day shown before stays
// (faded, with the loading bar), so the panel never collapses to a "Loading…" line.
const lastShown = shallowRef<Schedule | null>(null);
watch(shown, (s) => { if (s) lastShown.value = s; }, { immediate: true });
const display = computed(() => shown.value ?? lastShown.value);
const stale = computed(() => !shown.value && !!lastShown.value);
const fetching = computed(() => needed.value.some((n) => {
  const e = earlier.get(n);
  return !!e && !e.data && !e.error;
}));
const busy = computed(() => !!props.loading || fetching.value);

// --------------------------------------------------------------------- text
const zone = computed(() => tzName(localMidnight(day.value)));
const subtitle = computed(() => {
  const s = display.value;
  if (!s?.url_set) return "";
  const parts = [`Your time (${zone.value})`];
  if (day.value < today.value) parts.push("what ran that day, against today’s sheet");
  else if (day.value > today.value) parts.push("the sheet’s plan; nothing has run yet");
  if (s.fetched_at) {
    const at = new Date(s.fetched_at * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    parts.push(`from ${s.source ?? "the sheet"} (GMT), read at ${at}`);
  }
  return parts.join(" · ");
});
// ------------------------------------------------------------ search & filter
// the counts double as filter buttons: pressed ones show only their rows (none pressed: all)
const text = ref("");
const tags = reactive(new Set<FilterTag>());
const query = computed<ScheduleQuery>(() => ({ text: text.value, tags: new Set(tags) }));
const filtering = computed(() => isFiltering(query.value));
const chips = computed(() => {
  const counts = display.value ? tagCounts(listMachines(display.value).machines, text.value) : [];
  const byTag = new Map(counts.map((c) => [c.tag, c.count]));
  // a pressed button stays, even at 0 (on another night, say), so it can be let go
  return FILTER_ORDER.filter((t) => byTag.has(t) || tags.has(t)).map((tag) => ({ tag, count: byTag.get(tag) ?? 0 }));
});
const toggleTag = (t: FilterTag) => (tags.has(t) ? tags.delete(t) : tags.add(t));
function clearFilter() {
  text.value = "";
  tags.clear();
}

// sheet machines the controller doesn't know, while it knows machines the sheet doesn't name: likely the same
// machines under two names (managed is null when the configmap couldn't be read: then nothing's known)
const unpaired = computed(() => {
  const s = display.value;
  const sheet = s?.machines.filter((m) => m.on_sheet && m.managed === false).map((m) => m.sheet_name) ?? [];
  return sheet.length && s?.controller_only.length ? { sheet, controller: s.controller_only } : null;
});
// older than any night the cluster still has runs from: the sheet shows, with no results
const tooOld = computed(() => day.value < today.value && !!props.schedule && isTooOld(day.value, props.schedule.nights));
const hasSheet = computed(() => !!display.value && (display.value.jobs.length > 0 || display.value.machines.length > 0));
</script>

<template>
  <PanelCard title="Schedule" :busy="busy">
    <template v-if="subtitle || display?.error" #subtitle>
      {{ subtitle }}
      <span v-if="display?.error" class="warn-text">
        · {{ display.error }}<template v-if="display.fetched_at">, showing the last good copy</template>
      </span>
    </template>
    <template v-if="schedule?.jobs.length || schedule?.machines.length" #actions>
      <div class="actions">
        <DayPicker v-if="hasSlots" :day="day" :today="today" @update:day="pick" />
        <div class="seg" role="group" aria-label="Schedule view">
          <button
            v-for="v in VIEWS"
            :key="v.value"
            type="button"
            :aria-pressed="view === v.value"
            @click="choose(v.value)"
          >{{ v.label }}</button>
        </div>
      </div>
    </template>

    <p v-if="dayError" class="empty">Couldn’t read that day’s runs: {{ dayError }}</p>
    <SkeletonBlock v-else-if="!display" kind="timeline" :count="8" />
    <p v-else-if="!display.url_set" class="empty">
      No schedule: there’s no timesheet.csv next to the dashboard and SCHEDULE_URL isn’t set (or is empty).
    </p>
    <p v-else-if="!hasSheet" class="empty">
      {{ display.error ? "The schedule couldn’t be read yet." : "The sheet has no machines." }}
    </p>
    <div v-else :class="stale ? 'stale' : 'fresh'">
      <div class="filters">
        <div v-if="chips.length" class="chips" role="group" aria-label="Show only">
          <button
            v-for="c in chips"
            :key="c.tag"
            type="button"
            class="chip"
            :class="{ on: tags.has(c.tag) }"
            :aria-pressed="tags.has(c.tag)"
            @click="toggleTag(c.tag)"
          >
            <b class="outcome-icon" :class="c.tag" aria-hidden="true">{{ FILTER_LABEL[c.tag].icon }}</b>
            {{ c.count }} {{ FILTER_LABEL[c.tag].label }}
          </button>
        </div>
        <div class="find">
          <input
            v-model="text"
            type="search"
            class="input search"
            placeholder="Search job, run or machine"
            aria-label="Search the schedule"
          >
          <button v-if="filtering" type="button" class="btn clear" @click="clearFilter">Clear</button>
        </div>
      </div>
      <p v-if="tooOld" class="hint">
        The cluster no longer keeps PipelineRuns from that day, so there are no results.
      </p>
      <p v-else-if="!display.runs_known" class="hint">The PipelineRuns couldn’t be listed, so results are missing.</p>
      <p v-if="display.names_error" class="hint warn-text">{{ display.names_error }}</p>
      <p v-else-if="unpaired" class="hint">
        Machines with no partner: on the sheet <b>{{ unpaired.sheet.join(", ") }}</b>; known to the controller
        <b class="mono">{{ unpaired.controller.join(", ") }}</b>. Where they’re the same machine, add a
        “sheet name,controller name” line to machine-names.csv, so its runs and conflicts show.
      </p>
      <ScheduleTimeline v-if="view === 'timeline'" :key="display.night ?? ''" :schedule="display" :query="query" />
      <ScheduleList v-else :schedule="display" :query="query" />
    </div>
  </PanelCard>
</template>

<style scoped>
.warn-text { color: var(--other); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: flex-end; min-width: 0; }
.seg { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
.seg button { font: inherit; font-size: 13px; padding: 4px 12px; border: 0; background: var(--surface); color: var(--muted); cursor: pointer; }
.seg button + button { border-left: 1px solid var(--border); }
.seg button[aria-pressed="true"] { background: var(--bg); color: var(--text); font-weight: 600; }
.seg button:focus-visible { outline-offset: -2px; }
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 0 0 10px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { font: inherit; font-size: 13px; padding: 2px 9px; cursor: pointer; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 7px; display: inline-flex; align-items: baseline; gap: 4px; font-variant-numeric: tabular-nums; }
.chip:hover { border-color: var(--muted); }
.chip.on { border-color: var(--text); background: var(--bg); font-weight: 600; box-shadow: inset 0 0 0 1px var(--text); }
.find { margin-left: auto; display: flex; gap: 6px; align-items: center; }
.search { width: 240px; }
@media (max-width: 560px) {
  .find { margin-left: 0; width: 100%; }
  .search { flex: 1; width: auto; }
}
.hint { margin-top: 0; }
</style>
