<script setup lang="ts">
import { computed } from "vue";
import { statusKind } from "../../lib/status";

const props = defineProps<{ status: string | null }>();
const kind = computed(() => statusKind(props.status));
</script>

<template>
  <span class="pill" :class="kind">{{ status ?? "missing" }}</span>
</template>

<style scoped>
.pill { display: inline-block; white-space: nowrap; font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 999px; }
.free { color: var(--free); background: var(--free-bg); }
.busy { color: var(--busy); background: var(--busy-bg); }
.other { color: var(--other); background: var(--other-bg); }
</style>
