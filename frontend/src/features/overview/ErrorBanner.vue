<script setup lang="ts">
defineProps<{ errors: string[] }>();
</script>

<template>
  <div v-if="errors.length" class="errors" role="alert">
    <p v-for="e in errors" :key="e">{{ e }}</p>
  </div>
</template>

<style scoped>
.errors { background: var(--other-bg); color: var(--other); border: 1px solid currentColor; border-radius: var(--radius); padding: 10px 14px; }
p { margin: 0; }
</style>
