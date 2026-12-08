<script setup lang="ts">
import { computed, ref } from "vue";
import type { Conflict, Machine, Upcoming } from "../../api/types";
import PanelCard from "../../components/ui/PanelCard.vue";
import SkeletonBlock from "../../components/ui/SkeletonBlock.vue";
import { useNow } from "../../composables/useNow";
import MachineCard from "./MachineCard.vue";

const props = defineProps<{
  machines: Machine[] | null; // null: still loading
  taskLabel: string;
  upcoming: Record<string, Upcoming>;
  conflicts: Conflict[];
}>();

const now = useNow();
const query = ref("");
const shown = computed(() => {
  const q = query.value.trim().toLowerCase();
  return (props.machines ?? []).filter((m) => !q || m.name.toLowerCase().includes(q));
});
const conflicted = computed(() => new Set(props.conflicts.map((c) => c.machine)));
</script>

<template>
  <PanelCard title="Machines">
    <template #actions>
      <input v-model="query" type="search" class="input" placeholder="Filter machines" aria-label="Filter machines">
    </template>
    <SkeletonBlock v-if="!machines" kind="cards" :count="8" />
    <p v-else-if="!machines.length" class="empty">No machines found in the machine configmap.</p>
    <p v-else-if="!shown.length" class="empty">No machines match “{{ query.trim() }}”.</p>
    <div v-else class="grid">
      <MachineCard
        v-for="m in shown"
        :key="m.name"
        :machine="m"
        :task-label="taskLabel"
        :upcoming="upcoming[m.name]"
        :has-conflict="conflicted.has(m.name)"
        :now="now"
      />
    </div>
  </PanelCard>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
</style>
