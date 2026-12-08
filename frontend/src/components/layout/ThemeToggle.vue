<script setup lang="ts">
import { computed } from "vue";
import { useTheme } from "../../composables/useTheme";

const { mode, resolved, next } = useTheme();
const LABEL = { auto: "Auto", light: "Light", dark: "Dark" } as const;
const label = computed(() => LABEL[mode.value]);
const title = computed(() =>
  mode.value === "auto" ? `Theme follows your system (${resolved.value}). Click to change.` : `${label.value} theme. Click to change.`,
);
</script>

<template>
  <button type="button" class="btn" :title="title" :aria-label="`Theme: ${label}. Click to change.`" @click="next">
    <svg v-if="mode === 'auto'" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5" />
      <path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor" />
    </svg>
    <svg v-else-if="mode === 'light'" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="3" fill="currentColor" />
      <path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1"
        stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </svg>
    <svg v-else viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.5 10.2A6 6 0 0 1 5.8 2.5a6 6 0 1 0 7.7 7.7z" fill="currentColor" />
    </svg>
    {{ label }}
  </button>
</template>

<style scoped>
svg { width: 14px; height: 14px; }
</style>
