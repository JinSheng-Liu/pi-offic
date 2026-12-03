<script setup lang="ts">
withDefaults(defineProps<{ subtitle?: string }>(), { subtitle: '管理后台' })
</script>

<template>
  <span class="brand-lockup">
    <span class="brand-app-icon" aria-hidden="true">
      <svg viewBox="0 0 108 108" fill="none">
        <path
          d="M 27.67 26.26 A 26 26 0 0 1 78.40 24.80 A 23.8 23.8 0 0 1 89.00 70.01 A 21.4 21.4 0 0 1 55.75 88.22 A 21.4 21.4 0 0 1 22.31 72.72 A 23.8 23.8 0 0 1 27.67 26.26 Z"
          stroke="currentColor"
          stroke-width="7.4"
          stroke-linejoin="round"
        />
        <rect x="40" y="45" width="8.2" height="16.5" rx="4.1" fill="currentColor" />
        <rect x="59.8" y="45" width="8.2" height="16.5" rx="4.1" fill="currentColor" />
      </svg>
    </span>
    <span class="brand-copy">
      <span class="brand-name">文序</span>
      <span v-if="subtitle" class="brand-sub">{{ subtitle }}</span>
    </span>
  </span>
</template>
