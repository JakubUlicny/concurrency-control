<script setup lang="ts">
// A thin animated bar along the top edge of its (position: relative) parent. It's drawn over the
// border, so showing it never moves anything.
</script>

<template>
  <div class="loading-bar" role="progressbar" aria-label="Loading"><span /></div>
</template>

<style scoped>
.loading-bar { position: absolute; top: -1px; left: 0; right: 0; height: 2px; overflow: hidden; border-radius: var(--radius) var(--radius) 0 0; pointer-events: none; }
.loading-bar span { position: absolute; top: 0; bottom: 0; width: 40%; background: var(--accent); animation: loading-slide 1.1s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .loading-bar span { animation: none; left: 0; width: 100%; opacity: .45; }
}
</style>
