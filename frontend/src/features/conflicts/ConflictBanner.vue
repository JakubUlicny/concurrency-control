<script setup lang="ts">
import type { Conflict } from "../../api/types";
import ConflictText from "./ConflictText.vue";

defineProps<{ conflicts: Conflict[] }>();
</script>

<template>
  <section v-if="conflicts.length" class="conflicts" aria-live="polite">
    <h2 class="warn">Schedule conflicts</h2>
    <ul>
      <li v-for="c in conflicts" :key="`${c.kind}|${c.machine}|${c.start_minute}|${'run' in c ? c.run : ''}`">
        <ConflictText :conflict="c" />
      </li>
    </ul>
  </section>
</template>

<style scoped>
.conflicts { background: var(--other-bg); border: 1px solid var(--other); border-radius: var(--radius); padding: 10px 14px; }
h2 { font-size: 14px; margin-bottom: 4px; }
ul { margin: 0; padding-left: 20px; }
li { margin: 2px 0; overflow-wrap: anywhere; }
code { font-size: 12px; }
</style>
