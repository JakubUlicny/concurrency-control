<script setup lang="ts">
// A titled section of the page. Slots: subtitle (under the title), actions (right of it), default (the content).
defineProps<{ title: string; count?: string }>();
</script>

<template>
  <section class="panel">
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
.panel { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; min-width: 0; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.sub { margin: 2px 0 0; color: var(--muted); font-size: 12px; }
.count { color: var(--muted); font-size: 13px; }
@media (max-width: 560px) {
  .panel-head > :slotted(.input) { width: 100%; }
}
</style>
