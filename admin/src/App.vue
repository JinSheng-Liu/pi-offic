<script setup lang="ts">
import { RouterView, useRouter } from 'vue-router'

const router = useRouter()
</script>

<template>
  <RouterView />
  <main v-if="!router.currentRoute.value.name" class="console-main">
    <p role="status">正在检查登录状态…</p>
  </main>
</template>
