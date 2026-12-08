<script setup lang="ts">
import { computed } from "vue";
import type { Conflict } from "../../api/types";
import { describeConflict, shortConflict } from "../../lib/conflicts";

// short: without the machine and job, for where they're shown already
const props = defineProps<{ conflict: Conflict; short?: boolean }>();
const pieces = computed(() => (props.short ? shortConflict(props.conflict) : describeConflict(props.conflict)));
</script>

<template>
  <template v-for="(p, i) in pieces" :key="i">
    <code v-if="p.as === 'code'">{{ p.text }}</code>
    <strong v-else-if="p.as === 'strong'">{{ p.text }}</strong>
    <template v-else>{{ p.text }}</template>
  </template>
</template>
