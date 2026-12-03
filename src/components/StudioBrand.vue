<script setup lang="ts">
import StudioMascot from './StudioMascot.vue'

withDefaults(
  defineProps<{
    size?: number
    excited?: boolean
  }>(),
  {
    size: 24,
    excited: false,
  },
)
</script>

<template>
  <StudioMascot :size="size" :excited="excited" />
</template>
