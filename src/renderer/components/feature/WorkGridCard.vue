<script setup lang="ts">
defineProps<{ selected?: boolean }>();
</script>

<template>
  <article
    class="bg-card text-card-foreground relative flex h-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border"
    :class="{ 'bg-selected-card ring-primary ring-2': selected }"
  >
    <div class="bg-muted relative aspect-[0.72] w-full overflow-hidden">
      <slot name="cover" />
    </div>
    <div class="flex min-w-0 flex-1 flex-col gap-1 p-3">
      <slot />
      <div class="mt-auto flex flex-wrap gap-1 pt-2" @click.stop>
        <slot name="actions" />
      </div>
    </div>
  </article>
</template>
