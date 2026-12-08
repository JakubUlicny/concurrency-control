<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { RunInfo } from "../../api/types";
import { runFailure, type FailureState } from "../../composables/useRunFailure";
import { hasFailure, OUTCOME, runReason, runWhen } from "../../lib/schedule";
import SkeletonBlock from "../../components/ui/SkeletonBlock.vue";

// What a run did: its result, when it ran, and, when it failed, which tasks failed
// (asked for only when `failure` is set, i.e. when someone is looking at it).
const props = defineProps<{ run: RunInfo; failure?: boolean }>();

const reason = computed(() => runReason(props.run));
const when = computed(() => runWhen(props.run));

const state = ref<FailureState | null>(null);
watch(
  () => [props.run.name, props.failure && hasFailure(props.run)] as const,
  ([name, wanted]) => (state.value = wanted ? runFailure(name) : null),
  { immediate: true },
);
</script>

<template>
  <div class="run">
    <div class="head">
      <span class="result">
        <span class="outcome-icon" :class="run.result" aria-hidden="true">{{ OUTCOME[run.result].icon }}</span>
        {{ OUTCOME[run.result].label }}<template v-if="reason"> ({{ reason }})</template>
      </span>
      <span class="when">{{ when }}</span>
    </div>
    <code class="name">{{ run.name }}</code>
    <template v-if="state">
      <div v-if="state.loading" class="looking" role="status">
        <p class="note"><span class="spinner" aria-hidden="true" /> Looking up what failed…</p>
        <SkeletonBlock kind="lines" :count="2" class="lines" />
      </div>
      <p v-else-if="state.error || state.data?.error" class="note">Couldn’t find out what failed: {{ state.error ?? state.data?.error }}</p>
      <template v-else-if="state.data">
        <ul v-if="state.data.tasks.length" class="tasks">
          <li v-for="t in state.data.tasks" :key="t.task">
            <b>{{ t.task }}</b><template v-if="t.reason && t.reason !== 'Failed'"> ({{ t.reason }})</template>
            <span v-if="t.message" class="msg">{{ t.message }}</span>
          </li>
        </ul>
        <p v-else class="note">{{ state.data.message || "No failed task found (its TaskRuns may be cleaned up already)." }}</p>
      </template>
    </template>
  </div>
</template>

<style scoped>
.run { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.head { display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; }
.result { font-weight: 600; }
.when { opacity: .85; font-variant-numeric: tabular-nums; }
.name { font-family: var(--mono); font-size: 11px; overflow-wrap: anywhere; opacity: .85; }
.tasks { margin: 4px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.tasks b { font-family: var(--mono); font-size: 11px; }
.msg { display: block; font-family: var(--mono); font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; opacity: .85; }
.note { margin: 4px 0 0; opacity: .85; }
.looking .lines { margin-top: 6px; gap: 6px; max-width: 420px; }
</style>
