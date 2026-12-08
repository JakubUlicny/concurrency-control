<script setup lang="ts">
import { toRef } from "vue";
import { useDelayedFlag } from "../../composables/useDelayedFlag";
import LoadingBar from "./LoadingBar.vue";

// A titled section of the page. Slots: subtitle (under the title), actions (right of it), default (the content).
// busy: something it shows is loading; a thin bar runs along the top (only for loads that take a while).
const props = defineProps<{ title: string; count?: string; busy?: boolean }>();
const showBar = useDelayedFlag(toRef(() => !!props.busy));
</script>

<template>
  <section class="panel" :aria-busy="busy ? 'true' : undefined">
    <LoadingBar v-if="showBar" />
    <div class="panel-head">
      <div>
        <h2>{{ title }}</h2>
        <p v-if="$slots.subtitle" class="sub"><slot name="subtitle" /></p>
      </div>
      <slot name="actions">
        <span v-if="count" class="count">{{ count }}</span>
      </slot>
    </div>
    <slot />
  </section>
</template>

<style scoped>
.panel { position: relative; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; min-width: 0; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.sub { margin: 2px 0 0; color: var(--muted); font-size: 12px; }
.count { color: var(--muted); font-size: 13px; }
@media (max-width: 560px) {
  .panel-head > :slotted(.input) { width: 100%; }
}
</style>
