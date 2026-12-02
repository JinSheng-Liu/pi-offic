<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number
  }>(),
  {
    size: 22,
  },
)
</script>

<template>
  <svg
    class="studio-brand-mark"
    :width="size"
    :height="size"
    viewBox="0 0 32 32"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <rect x="2" y="2" width="28" height="28" rx="7" fill="var(--studio-accent)" />
    <rect x="8.5" y="9" width="9.5" height="2.6" rx="1.3" fill="var(--studio-on-accent)" />
    <rect x="8.5" y="14.7" width="15" height="2.2" rx="1.1" fill="var(--studio-on-accent)" fill-opacity="0.92" />
    <rect x="8.5" y="20.2" width="11.5" height="2.2" rx="1.1" fill="var(--studio-on-accent)" fill-opacity="0.76" />
  </svg>
</template>

<style scoped>
.studio-brand-mark {
  display: block;
  flex-shrink: 0;
}
</style>
