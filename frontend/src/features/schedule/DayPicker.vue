<script setup lang="ts">
import { computed, ref } from "vue";
import { addDays, dayBounds, dayLabel } from "../../lib/day";

// ‹ day › [Today]: steps a day at a time; the date opens the browser's own calendar
// (a native date input under the button, so phones get their date wheel).
const props = defineProps<{ day: string; today: string }>();
const emit = defineEmits<{ "update:day": [day: string] }>();

const bounds = computed(() => dayBounds(props.today));
const label = computed(() => dayLabel(props.day, props.today));
const input = ref<HTMLInputElement | null>(null);

function go(day: string) {
  if (day && day >= bounds.value.min && day <= bounds.value.max) emit("update:day", day);
}
function openCalendar() {
  const el = input.value;
  if (!el) return;
  try {
    el.showPicker();
  } catch {
    el.focus(); // no showPicker (older browsers): the input takes the keyboard
  }
}
</script>

<template>
  <div class="days" role="group" aria-label="Day">
    <button
      type="button"
      class="step"
      aria-label="Previous day"
      :disabled="day <= bounds.min"
      @click="go(addDays(day, -1))"
    >‹</button>
    <span class="pick">
      <button type="button" class="date" :title="`Pick a day (${bounds.min} to ${bounds.max})`" @click="openCalendar">
        <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2" /><path d="M2 7h12M5 1.5v3M11 1.5v3" /></svg>
        {{ label }}
        <svg class="caret" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5l3 3 3-3" /></svg>
      </button>
      <input
        ref="input"
        type="date"
        class="native"
        tabindex="-1"
        aria-label="Pick a day"
        :value="day"
        :min="bounds.min"
        :max="bounds.max"
        @change="go(($event.target as HTMLInputElement).value)"
      >
    </span>
    <button
      type="button"
      class="step"
      aria-label="Next day"
      :disabled="day >= bounds.max"
      @click="go(addDays(day, 1))"
    >›</button>
    <button v-if="day !== today" type="button" class="today" @click="go(today)">Today</button>
  </div>
</template>

<style scoped>
.days { display: inline-flex; align-items: stretch; gap: 6px; flex-wrap: nowrap; }
button { font: inherit; font-size: 13px; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 7px; cursor: pointer; }
button:hover:not(:disabled) { border-color: var(--muted); }
button:disabled { color: var(--muted); opacity: .5; cursor: default; }
.step { width: 28px; padding: 0; font-size: 16px; line-height: 1; }
.pick { position: relative; display: inline-flex; }
.date { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.date svg { width: 14px; height: 14px; fill: none; stroke: var(--muted); stroke-width: 1.4; }
.date svg.caret { width: 10px; height: 10px; stroke-width: 1.6; }
/* under the button, so the browser's calendar opens right there */
.native { position: absolute; inset: auto 0 0 0; width: 100%; height: 1px; opacity: 0; pointer-events: none; border: 0; padding: 0; }
.today { padding: 4px 10px; }
</style>
