<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ExternalLink, LogOut, RefreshCw, X } from '@lucide/vue'
import WorkspaceDialog from './WorkspaceDialog.vue'
import { useStudioAccount } from '../composables/useStudioAccount'
import { formatPoints, formatTokens } from '../lib/studio-account'

const props = defineProps<{ beforeLogout: () => boolean | Promise<boolean> }>()
const { session, adminUrl, detailsOpen, detailsHint, refresh, logOut } = useStudioAccount()
const busy = ref(false)
const error = ref('')

const avatarInitial = computed(() => {
  const email = session.value?.user.email?.trim() || ''
  return email ? email.slice(0, 1).toUpperCase() : 'U'
})

const remainingPct = computed(() => {
  const user = session.value?.user
  if (!user) return 0
  const balance = Math.max(0, user.balance)
  const total = balance + Math.max(0, user.used_tokens)
  if (total <= 0) return 0
  return Math.round((balance / total) * 100)
})

async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败，请重试。'
  } finally {
    busy.value = false
  }
}

watch(detailsOpen, (open) => {
  if (open) void run(refresh)
})

async function logout() {
  await run(async () => {
    if (!(await props.beforeLogout())) {
      error.value = '请先保存文稿和模板，或等待当前操作结束后再退出。'
      return
    }
    await logOut()
  })
}
</script>

<template>
  <WorkspaceDialog v-model:open="detailsOpen" labelled-by="studio-account-title" :busy="busy">
    <section v-if="session" class="account-dialog">
      <header class="account-dialog-head">
        <div class="account-dialog-identity">
          <span
            class="account-dialog-avatar"
            :class="{ 'is-admin': session.user.role === 'admin' }"
            aria-hidden="true"
          >
            {{ avatarInitial }}
          </span>
          <div class="account-dialog-user">
            <div class="account-dialog-email-row">
              <h2 id="studio-account-title">{{ session.user.email }}</h2>
              <span v-if="session.user.role === 'admin'" class="account-role-tag">管理员</span>
            </div>
            <span class="account-rate-note">1 积分 = {{ formatTokens(session.tokensPerPoint) }} Token</span>
          </div>
        </div>
        <button
          class="icon-button"
          type="button"
          aria-label="关闭"
          :disabled="busy"
          @click="detailsOpen = false"
        >
          <X :size="16" />
        </button>
      </header>

      <p v-if="detailsHint && session.user.balance <= 0" role="status" class="account-alert is-warn">
        {{ detailsHint }}
      </p>
      <p v-if="session.user.usage_pending" class="account-alert is-warn" role="status">
        上次模型用量待确认，请联系管理员处理。
      </p>
      <p v-if="error" role="alert" class="account-alert is-error">{{ error }}</p>

      <div class="account-metrics-box">
        <dl class="account-totals">
          <div>
            <dt>可用积分</dt>
            <dd :class="{ 'is-empty': session.user.balance <= 0 }">
              {{ formatPoints(session.user.balance, session.tokensPerPoint) }}
            </dd>
          </div>
          <div>
            <dt>累计消耗 Token</dt>
            <dd>{{ formatTokens(session.user.used_tokens) }}</dd>
          </div>
        </dl>

        <div class="account-quota-strip">
          <div class="account-quota-labels">
            <span>剩余额度</span>
            <span>{{ remainingPct }}%</span>
          </div>
          <div class="account-quota-track" aria-hidden="true">
            <div
              class="account-quota-fill"
              :class="{ 'is-low': remainingPct <= 15 }"
              :style="{ width: `${remainingPct}%` }"
            />
          </div>
        </div>
      </div>

      <footer class="account-dialog-actions">
        <button class="button button-quiet" type="button" :disabled="busy" @click="run(refresh)">
          <RefreshCw :size="13" :class="{ spin: busy }" />
          <span>刷新</span>
        </button>

        <div class="account-dialog-actions-end">
          <a
            v-if="session.user.role === 'admin' && adminUrl"
            class="button button-quiet"
            :href="adminUrl"
            target="_blank"
            rel="noopener"
          >
            <span>管理后台</span>
            <ExternalLink :size="13" />
          </a>
          <button class="button button-quiet is-logout" type="button" :disabled="busy" @click="logout">
            <LogOut :size="13" />
            <span>退出登录</span>
          </button>
        </div>
      </footer>
    </section>
  </WorkspaceDialog>
</template>

<style scoped>
.account-dialog {
  width: min(416px, calc(100vw - 32px));
  max-height: 85vh;
  overflow: auto;
  padding: 20px 22px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.account-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.account-dialog-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.account-dialog-avatar {
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--studio-card-fill);
  border: 1px solid var(--studio-border-strong);
  color: var(--studio-text);
  font-size: 15px;
  font-weight: 650;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.account-dialog-avatar.is-admin {
  background: var(--studio-accent-soft);
  border-color: color-mix(in srgb, var(--studio-accent) 26%, transparent);
  color: var(--studio-accent);
}

.account-dialog-user {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.account-dialog-email-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.account-dialog-email-row h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--studio-text);
  overflow-wrap: anywhere;
}

.account-role-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--studio-accent-soft);
  color: var(--studio-accent);
}

.account-rate-note {
  font-size: 12px;
  color: var(--studio-muted);
  font-variant-numeric: tabular-nums;
}

.account-alert {
  margin: 0;
  padding: 9px 12px;
  border-radius: 8px;
  font-size: 12.5px;
}

.account-alert.is-warn,
.account-alert.is-error {
  background: var(--studio-danger-soft);
  border: 1px solid var(--studio-danger-border);
  color: var(--studio-danger);
}

.account-metrics-box {
  border: 1px solid var(--studio-border);
  border-radius: 10px;
  background: var(--studio-subtle);
  overflow: hidden;
}

.account-totals {
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin: 0;
  padding: 14px 16px;
  gap: 14px;
}

.account-totals > div + div {
  padding-left: 14px;
  border-left: 1px solid var(--studio-border);
}

.account-totals dt {
  color: var(--studio-muted);
  font-size: 12px;
}

.account-totals dd {
  margin: 4px 0 0;
  font-size: 22px;
  font-weight: 650;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--studio-text);
}

.account-totals dd.is-empty {
  color: var(--studio-accent);
}

.account-quota-strip {
  padding: 10px 16px 13px;
  border-top: 1px solid var(--studio-border);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.account-quota-labels {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--studio-muted);
  font-variant-numeric: tabular-nums;
}

.account-quota-track {
  height: 5px;
  border-radius: 999px;
  background: var(--studio-control-bg);
  overflow: hidden;
}

.account-quota-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--studio-text);
  transition: width 0.25s ease;
}

.account-quota-fill.is-low {
  background: var(--studio-accent);
}

.account-dialog-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}

.account-dialog-actions-end {
  display: flex;
  align-items: center;
  gap: 8px;
}

.account-dialog-actions a {
  text-decoration: none;
}

.is-logout:hover:not(:disabled) {
  color: var(--studio-danger);
  border-color: var(--studio-danger-border);
  background: var(--studio-danger-soft);
}
</style>
