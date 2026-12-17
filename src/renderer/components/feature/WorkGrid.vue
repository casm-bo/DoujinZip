<script setup lang="ts">
defineProps<{ zoom: number }>();
</script>

<template>
  <div
    class="grid gap-3"
    :style="{
      zoom,
      gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
    }"
  >
    <slot />
  </div>
</template>
