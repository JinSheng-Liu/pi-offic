<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import BrandMark from '../components/BrandMark.vue'
import { session, signOut } from '../composables/session'
import { effectiveScheme, toggleColorScheme } from '../composables/theme'
import { defaultTokensPerPoint, formatTokens } from '../format'

const route = useRoute()
const router = useRouter()
const mainRef = ref<HTMLElement | null>(null)
const busy = ref(false)
const error = ref('')

const avatarInitial = computed(() => {
  const name = session.value?.user.username?.trim() || 'A'
  return name.slice(0, 1).toUpperCase()
})

const rate = computed(() => session.value?.tokensPerPoint ?? defaultTokensPerPoint)

watch(
  () => route.path,
  () => {
    const h1 = mainRef.value?.querySelector<HTMLElement>('h1')
    if (h1) {
      h1.tabIndex = -1
      h1.focus({ preventScroll: true })
    }
  },
  { flush: 'post' },
)

async function logout() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await signOut()
    await router.replace({ name: 'login' })
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '退出失败，请重试。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="console-app">
    <aside class="console-sidebar">
      <div class="sidebar-brand">
        <RouterLink :to="{ name: 'overview' }" style="text-decoration: none">
          <BrandMark />
        </RouterLink>
      </div>

      <nav class="console-nav" aria-label="后台导航">
        <RouterLink :to="{ name: 'overview' }">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="7" height="9" rx="1.5" />
            <rect x="14" y="3" width="7" height="5" rx="1.5" />
            <rect x="14" y="12" width="7" height="9" rx="1.5" />
            <rect x="3" y="16" width="7" height="5" rx="1.5" />
          </svg>
          <span>运营概览</span>
        </RouterLink>

        <RouterLink :to="{ name: 'users' }" :class="{ 'nav-section': route.name === 'user' }">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </svg>
          <span>用户管理</span>
        </RouterLink>

        <RouterLink :to="{ name: 'feedback' }">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z" />
          </svg>
          <span>用户反馈</span>
        </RouterLink>
      </nav>

      <div class="sidebar-status-box">
        <div class="sidebar-status-row">
          <span class="dot dot-live" aria-hidden="true" />
          <span class="sidebar-status-meta">1 积分 = {{ formatTokens(rate) }} Token</span>
        </div>
      </div>

      <div class="sidebar-footer">
        <div class="sidebar-account" :title="session?.user.username">
          <span class="avatar-circle is-admin" aria-hidden="true">{{ avatarInitial }}</span>
          <div class="sidebar-account-meta">
            <span class="sidebar-account-name">{{ session?.user.username }}</span>
            <span class="sidebar-account-role">管理员</span>
          </div>
        </div>

        <div class="sidebar-footer-btns">
          <button
            type="button"
            class="icon-btn"
            :title="effectiveScheme === 'dark' ? '切换浅色外观' : '切换深色外观'"
            :aria-label="effectiveScheme === 'dark' ? '切换浅色外观' : '切换深色外观'"
            @click="toggleColorScheme"
          >
            <svg v-if="effectiveScheme === 'dark'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
            </svg>
            <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
          </button>

          <button
            type="button"
            class="icon-btn"
            title="退出登录"
            aria-label="退出登录"
            :disabled="busy"
            @click="logout"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </div>
      </div>
    </aside>

    <div class="console-workspace">
      <header class="console-topbar">
        <nav class="topbar-crumb" aria-label="当前位置">
          <template v-if="route.name === 'user'">
            <RouterLink :to="{ name: 'users', query: route.query }">用户管理</RouterLink>
            <span class="crumb-sep" aria-hidden="true">/</span>
            <span class="crumb-current">账户详情</span>
          </template>
          <span v-else class="crumb-current">{{ route.meta.title }}</span>
        </nav>
      </header>

      <main ref="mainRef" class="console-main">
        <div v-if="error" class="alert-bar is-error" role="alert">
          <span class="alert-bar-left"><span class="dot" aria-hidden="true" />{{ error }}</span>
        </div>
        <RouterView :key="route.path" />
      </main>
    </div>
  </div>
</template>
