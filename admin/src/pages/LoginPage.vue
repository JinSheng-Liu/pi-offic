<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BrandMark from '../components/BrandMark.vue'
import { sessionMessage, signIn } from '../composables/session'
import { effectiveScheme, toggleColorScheme } from '../composables/theme'

const route = useRoute()
const router = useRouter()
const username = ref('')
const password = ref('')
const showPassword = ref(false)
const busy = ref(false)
const error = ref('')

async function login() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await signIn(username.value.trim(), password.value)
    const next = route.query.next
    const destination =
      typeof next === 'string' &&
      next.startsWith('/') &&
      !next.startsWith('//') &&
      router.resolve(next).meta.requiresAdmin
        ? next
        : { name: 'overview' }
    await router.replace(destination)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '登录失败，请重试。'
  } finally {
    password.value = ''
    busy.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <header class="login-bar">
      <span />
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
    </header>

    <main class="login-stage">
      <div>
        <div class="login-card">
          <div class="login-card-head">
            <BrandMark subtitle="管理后台" />
            <h1>管理员登录</h1>
          </div>

          <form class="login-form" @submit.prevent="login">
            <div class="field">
              <label for="admin-username">管理员账号</label>
              <input
                id="admin-username"
                v-model="username"
                class="input"
                name="username"
                type="text"
                autocomplete="username"
                spellcheck="false"
                placeholder="输入管理员账号"
                required
                maxlength="254"
              />
            </div>

            <div class="field">
              <label for="admin-password">密码</label>
              <div class="password-wrap">
                <input
                  id="admin-password"
                  v-model="password"
                  class="input"
                  name="password"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="current-password"
                  enterkeyhint="go"
                  placeholder="输入管理员密码"
                  required
                  maxlength="128"
                />
                <button
                  type="button"
                  class="icon-btn password-eye"
                  :aria-label="showPassword ? '隐藏密码' : '显示密码'"
                  @click="showPassword = !showPassword"
                >
                  <svg v-if="showPassword" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                  <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
              </div>
            </div>

            <p v-if="error || sessionMessage" class="login-error" role="alert">
              {{ error || sessionMessage }}
            </p>

            <button type="submit" class="btn btn-primary login-submit" :disabled="busy">
              {{ busy ? '登录中…' : '登录' }}
            </button>
          </form>
        </div>
      </div>
    </main>
  </div>
</template>
