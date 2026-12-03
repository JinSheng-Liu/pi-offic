<script setup lang="ts">
import { ref } from 'vue'
import { Eye, EyeOff, LoaderCircle, RefreshCw, WifiOff } from '@lucide/vue'
import StudioBrand from './StudioBrand.vue'
import { useStudioAccount } from '../composables/useStudioAccount'

const { state, sessionHint, check, signIn } = useStudioAccount()
const props = defineProps<{ canSignIn: (email: string) => boolean }>()
const mode = ref<'login' | 'register'>('login')
const email = ref('')
const password = ref('')
const reveal = ref(false)
const busy = ref(false)
const error = ref('')

function setMode(next: 'login' | 'register') {
  if (mode.value === next || busy.value) return
  mode.value = next
  password.value = ''
  reveal.value = false
  error.value = ''
}

async function submit() {
  if (busy.value) return
  const address = email.value.trim()
  if (!props.canSignIn(address)) {
    error.value = '当前工作台有未保存的修改，请先登录原账号保存后再切换。'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await signIn(mode.value, address, password.value)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败，请重试。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="auth-page">
    <div class="auth-wrap">
      <!-- 顶部品牌锁标 -->
      <header class="auth-brand">
        <StudioBrand :size="40" />
        <div class="auth-brand-text">
          <span class="auth-wordmark">文序</span>
          <span class="auth-tagline">文档智能排版工作台</span>
        </div>
      </header>

      <!-- 居中精致登录卡 -->
      <section class="auth-card" aria-labelledby="auth-heading">
        <!-- 检查状态 -->
        <div v-if="state === 'checking'" class="auth-state">
          <LoaderCircle :size="22" class="spin auth-state-icon" aria-hidden="true" />
          <h1 id="auth-heading">正在连接</h1>
          <p role="status">正在验证当前会话状态…</p>
        </div>

        <!-- 服务不可用 -->
        <div v-else-if="state === 'unavailable'" class="auth-state">
          <span class="auth-state-badge" aria-hidden="true">
            <WifiOff :size="18" />
          </span>
          <h1 id="auth-heading">无法连接账户服务</h1>
          <p role="alert">请检查网络或确认账户服务已启动。</p>
          <button class="button button-primary auth-submit" type="button" @click="check">
            <RefreshCw :size="14" />
            <span>重新连接</span>
          </button>
        </div>

        <!-- 登录 / 注册表单 -->
        <template v-else>
          <h1 id="auth-heading" class="visually-hidden">
            {{ mode === 'login' ? '登录文序' : '注册文序账户' }}
          </h1>

          <div class="auth-tabs" role="tablist" aria-label="登录或注册">
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'login'"
              :class="{ 'is-active': mode === 'login' }"
              :disabled="busy"
              @click="setMode('login')"
            >
              登录
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="mode === 'register'"
              :class="{ 'is-active': mode === 'register' }"
              :disabled="busy"
              @click="setMode('register')"
            >
              注册账户
            </button>
          </div>

          <p v-if="sessionHint" role="status" class="auth-notice">{{ sessionHint }}</p>

          <form :key="mode" class="auth-form" method="post" @submit.prevent="submit">
            <div class="auth-field">
              <label for="studio-email">邮箱</label>
              <input
                id="studio-email"
                v-model="email"
                name="email"
                type="email"
                autocomplete="username"
                spellcheck="false"
                placeholder="name@example.com"
                required
                maxlength="254"
                enterkeyhint="next"
              />
            </div>

            <div class="auth-field">
              <div class="auth-field-row">
                <label :for="mode === 'login' ? 'studio-password' : 'studio-new-password'">密码</label>
                <span v-if="mode === 'register'" id="studio-password-hint" class="auth-hint">
                  12–128 位字符
                </span>
              </div>
              <div class="auth-password-wrap">
                <input
                  :id="mode === 'login' ? 'studio-password' : 'studio-new-password'"
                  v-model="password"
                  :name="mode === 'login' ? 'password' : 'new-password'"
                  :type="reveal ? 'text' : 'password'"
                  :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
                  :minlength="mode === 'register' ? 12 : undefined"
                  :placeholder="mode === 'login' ? '输入密码' : '设置 12 位以上密码'"
                  maxlength="128"
                  required
                  enterkeyhint="go"
                  :aria-describedby="mode === 'register' ? 'studio-password-hint' : undefined"
                />
                <button
                  type="button"
                  class="auth-eye"
                  :aria-label="reveal ? '隐藏密码' : '显示密码'"
                  :title="reveal ? '隐藏密码' : '显示密码'"
                  @click="reveal = !reveal"
                >
                  <EyeOff v-if="reveal" :size="15" />
                  <Eye v-else :size="15" />
                </button>
              </div>
            </div>

            <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

            <button class="button button-primary auth-submit" type="submit" :disabled="busy">
              <LoaderCircle v-if="busy" :size="15" class="spin" />
              <span>{{ busy ? '请稍候…' : mode === 'login' ? '登录' : '注册并进入' }}</span>
            </button>
          </form>
        </template>
      </section>

      <p class="auth-footnote">文稿保存在本机 · AI 排版按需发送任务内容</p>
    </div>
  </main>
</template>

<style scoped>
.auth-page {
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 32px 18px 56px;
  color: var(--studio-text);
  background:
    radial-gradient(640px 320px at 50% -40px, var(--studio-accent-soft), transparent 72%),
    var(--studio-editor-bg);
}

.auth-wrap {
  width: min(100%, 396px);
  display: flex;
  flex-direction: column;
  align-items: center;
}

.auth-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  margin-bottom: 24px;
  text-align: center;
}

.auth-brand-text {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}

.auth-wordmark {
  font-family: var(--font-serif-display);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: 0.06em;
  line-height: 1.2;
  color: var(--studio-text);
}

.auth-tagline {
  font-size: 12.5px;
  color: var(--studio-muted);
}

.auth-card {
  width: 100%;
  padding: 26px 26px 24px;
  border-radius: 14px;
  background: var(--studio-surface);
  border: 1px solid var(--studio-border);
  box-shadow: var(--studio-shadow);
}

.auth-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: var(--studio-control-bg);
  border: 1px solid var(--studio-border);
  margin-bottom: 20px;
}

.auth-tabs button {
  height: 32px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 13px;
  font-weight: 500;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.auth-tabs button:hover:not(:disabled) {
  color: var(--studio-text);
}

.auth-tabs button.is-active {
  background: var(--studio-elevated-pill);
  border-color: var(--studio-control-border);
  color: var(--studio-text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(17, 17, 20, 0.08);
}

.auth-notice {
  margin: 0 0 16px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--studio-subtle);
  border: 1px solid var(--studio-border);
  color: var(--studio-muted);
  font-size: 12.5px;
}

.auth-form {
  display: flex;
  flex-direction: column;
  gap: 15px;
}

.auth-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.auth-field-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.auth-field label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--studio-text);
}

.auth-hint {
  font-size: 11.5px;
  color: var(--studio-muted);
}

.auth-field input {
  width: 100%;
  height: 38px;
  padding: 0 12px;
  border: 1px solid var(--studio-control-border);
  border-radius: 8px;
  background: var(--studio-subtle);
  color: var(--studio-text);
  font-size: 13.5px;
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}

.auth-field input::placeholder {
  color: var(--studio-muted);
  opacity: 0.72;
}

.auth-field input:focus {
  outline: none;
  background: var(--studio-elevated-pill);
  border-color: var(--studio-border-strong);
  box-shadow: 0 0 0 3px var(--studio-control-bg);
}

.auth-password-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.auth-password-wrap input {
  padding-right: 38px;
}

.auth-eye {
  position: absolute;
  right: 4px;
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  display: grid;
  place-items: center;
  transition: background 0.12s ease, color 0.12s ease;
}

.auth-eye:hover {
  background: var(--studio-control-bg);
  color: var(--studio-text);
}

.auth-error {
  margin: 0;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--studio-danger-soft);
  border: 1px solid var(--studio-danger-border);
  color: var(--studio-danger);
  font-size: 12.5px;
}

.auth-submit {
  width: 100%;
  min-height: 40px;
  margin-top: 4px;
  border-radius: 8px;
  font-size: 13.5px;
  font-weight: 600;
}

.auth-footnote {
  margin: 18px 0 0;
  font-size: 12px;
  color: var(--studio-muted);
  text-align: center;
}

.auth-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 12px 0;
}

.auth-state h1 {
  margin: 4px 0 0;
  font-size: 17px;
  font-weight: 600;
}

.auth-state p {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--studio-muted);
}

.auth-state-icon {
  color: var(--studio-muted);
}

.auth-state-badge {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: var(--studio-subtle);
  border: 1px solid var(--studio-border);
  color: var(--studio-muted);
  display: grid;
  place-items: center;
}
</style>
