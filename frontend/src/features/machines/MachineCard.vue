<script setup lang="ts">
import { computed } from "vue";
import type { Machine, Upcoming } from "../../api/types";
import StatusPill from "../../components/ui/StatusPill.vue";
import { statusKind } from "../../lib/status";
import { ago, duration, yourTime } from "../../lib/time";

const props = defineProps<{
  machine: Machine;
  taskLabel: string;
  upcoming?: Upcoming;
  hasConflict: boolean;
  now: number;
}>();

const kind = computed(() => statusKind(props.machine.status));
const held = computed(() => props.machine.held_by);

// what the controller found on the machine itself, beside what the configmap says
const check = computed(() => props.machine.check ?? null);
const seen = computed(() => {
  const c = check.value;
  if (!c) return null;
  const when = ago(c.checked_at, props.now);
  const at = when ? ` · checked ${when} ago` : "";
  if (c.error) return { text: `Couldn’t look into it: ${c.error.replace(/^couldn't check: /, "")}`, warn: false, at };
  if (c.in_use) {
    // the configmap says free (or something else) while tests are running there: that's the surprise
    const surprise = props.machine.status !== "busy";
    return { text: `${surprise ? "Not free: " : "In use: "}${c.why}`, warn: surprise, at };
  }
  if (c.in_use === false) return { text: props.machine.status === "busy" ? "Nothing running there right now" : "Nothing running there", warn: false, at };
  return { text: `No test VM running; can’t tell its SSH sessions apart`, warn: false, at };
});
</script>

<template>
  <div class="machine" :class="kind">
    <div class="top">
      <span class="name">{{ machine.name }}</span>
      <StatusPill :status="machine.status" />
    </div>

    <div v-if="held" class="meta">
      Held by <span class="mono strong">{{ held.run }}</span><br>
      {{ held.until === "task" ? `until task ${taskLabel} finishes` : "until the run finishes"
      }}<template v-if="held.start"> · {{ ago(held.start, now) }}</template>
    </div>
    <div v-else-if="machine.status === 'busy'" class="meta">Busy, but no tracked run holds it</div>
    <div v-else-if="kind === 'other'" class="meta">The controller only schedules on free machines</div>

    <div v-if="upcoming?.current" class="meta">
      Scheduled now: <span class="mono strong">{{ upcoming.current.job }}</span>
      until {{ yourTime(upcoming.current.end_minute) }}
    </div>
    <div v-else-if="upcoming" class="meta">
      Next: <span class="mono strong">{{ upcoming.next.job }}</span>
      at {{ yourTime(upcoming.next.start_minute) }} (in {{ duration(upcoming.minutes_until) }})
    </div>

    <div v-if="seen" class="meta seen" :class="{ warn: seen.warn }">
      {{ seen.text }}<span class="at">{{ seen.at }}</span>
    </div>

    <div v-if="hasConflict" class="meta warn">Conflicts with the schedule, see above</div>
  </div>
</template>

<style scoped>
.machine { border: 1px solid var(--border); border-left: 4px solid var(--border); border-radius: 8px; padding: 10px 12px; min-width: 0; }
.free { border-left-color: var(--free); }
.busy { border-left-color: var(--busy); }
.other { border-left-color: var(--other); }
.top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.name { font-weight: 600; overflow-wrap: anywhere; }
.meta { margin-top: 6px; color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
.meta.warn { color: var(--other); }
.strong { color: var(--text); }
.seen .at { color: var(--muted); font-weight: 400; }
.seen.warn { font-weight: 600; }
</style>
