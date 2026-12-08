<script setup lang="ts">
// Grey placeholders shaped like what's coming, shown before the first answer, so a panel opens at
// about its real size instead of growing from one line. "cards": a grid of card-sized blocks;
// "rows": table-like rows; "timeline": a label column and a bar per row; "lines": text lines.
withDefaults(defineProps<{ kind?: "cards" | "rows" | "timeline" | "lines"; count?: number }>(), {
  kind: "lines",
  count: 3,
});
// a little variety, so it reads as content rather than a pattern
const widths = [92, 74, 86, 63, 80, 70, 88, 58];
const width = (i: number) => `${widths[i % widths.length]}%`;
</script>

<template>
  <div class="skeleton" :class="kind" role="status">
    <span class="sr-only">Loading…</span>
    <template v-if="kind === 'cards'">
      <div v-for="i in count" :key="i" class="card">
        <span class="sk" style="width: 55%" />
        <span class="sk thin" style="width: 85%" />
        <span class="sk thin" style="width: 65%" />
      </div>
    </template>
    <template v-else-if="kind === 'timeline'">
      <span class="sk axis" />
      <div v-for="i in count" :key="i" class="tl-row">
        <span class="sk label" />
        <span class="sk bar" :style="{ marginLeft: `${(i * 13) % 40}%`, width: `${20 + ((i * 17) % 35)}%` }" />
      </div>
    </template>
    <template v-else>
      <span v-for="i in count" :key="i" class="sk" :class="{ row: kind === 'rows' }" :style="{ width: width(i - 1) }" />
    </template>
  </div>
</template>

<style scoped>
.skeleton { display: flex; flex-direction: column; gap: 10px; }
.sk { display: block; height: 12px; border-radius: 4px; background: color-mix(in srgb, var(--muted) 16%, transparent); position: relative; overflow: hidden; }
.sk::after { content: ""; position: absolute; inset: 0; transform: translateX(-100%); background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--surface) 70%, transparent), transparent); animation: shimmer 1.4s ease-in-out infinite; }
.sk.thin { height: 10px; }
.rows .sk.row { height: 18px; }

.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
.card { border: 1px solid var(--border); border-left-width: 4px; border-radius: 8px; padding: 12px; height: 96px; display: flex; flex-direction: column; gap: 10px; }

.timeline { gap: 0; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
.axis { height: 28px; border-radius: 0; }
.tl-row { display: flex; align-items: center; gap: 12px; height: 46px; padding: 0 10px; border-top: 1px solid var(--border); }
.label { width: 120px; flex: none; }
.bar { height: 22px; }

.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
@media (prefers-reduced-motion: reduce) {
  .sk::after { animation: none; display: none; }
}
</style>
