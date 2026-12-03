<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { adminRequest, type AdminUser, type LedgerEntry, type UserDetails } from '../api/admin'
import { useAdminAction } from '../composables/useAdminAction'
import { defaultTokensPerPoint, formatDate, formatPoints, formatTokens } from '../format'

const props = defineProps<{ id: string }>()
const route = useRoute()
const { busy, error, notice, run } = useAdminAction()

const user = ref<AdminUser | null>(null)
const entries = ref<LedgerEntry[]>([])
const rate = ref(defaultTokensPerPoint)
const note = ref('')
const grantNote = ref('')
const points = ref<number | ''>('')
const copied = ref(false)
const confirmingAckId = ref<string | null>(null)

type LedgerFilter = 'all' | 'usage' | 'grant' | 'trial' | 'unconfirmed'
const ledgerFilter = ref<LedgerFilter>('all')

const quickPointPresets = [10, 50, 100, 500] as const
const eventNames: Record<LedgerEntry['kind'], string> = {
  trial: '注册试用',
  grant: '人工发放',
  usage: '模型调用',
}
const statusNames: Record<LedgerEntry['status'], string> = {
  settled: '已结算',
  unconfirmed: '待确认',
  rejected: '模型拒绝',
  acknowledged: '已核对',
}

const initialOf = (email: string) => email.trim().slice(0, 1).toUpperCase() || 'U'

const unconfirmedCount = computed(() =>
  entries.value.filter((entry) => entry.status === 'unconfirmed').length,
)

const filteredEntries = computed(() => {
  if (ledgerFilter.value === 'all') return entries.value
  if (ledgerFilter.value === 'unconfirmed') {
    return entries.value.filter((entry) => entry.status === 'unconfirmed')
  }
  return entries.value.filter((entry) => entry.kind === ledgerFilter.value)
})

const noteChanged = computed(() => user.value !== null && note.value !== user.value.note)

const estimatedGrantTokens = computed(() => {
  if (typeof points.value !== 'number' || !Number.isFinite(points.value) || points.value <= 0) {
    return null
  }
  return Math.round(points.value * rate.value)
})

const quotaRemainingPct = computed(() => {
  if (!user.value) return 0
  const balance = Math.max(0, user.value.balance)
  const totalPool = balance + Math.max(0, user.value.used_tokens)
  if (totalPool <= 0) return 0
  return Math.round((balance / totalPool) * 100)
})

const path = 'users/' + props.id

const loadDetails = () =>
  run(async () => {
    const data = await adminRequest<UserDetails>(path)
    user.value = data.user
    entries.value = data.entries
    rate.value = data.tokensPerPoint
    note.value = data.user.note
  })

onMounted(loadDetails)

function update(action: 'note' | 'grant') {
  return run(async () => {
    const result = await adminRequest<{ user: AdminUser }>(
      path + '/' + action,
      action === 'note' ? 'PUT' : 'POST',
      action === 'note' ? { note: note.value } : { points: points.value, note: grantNote.value },
    )
    user.value = result.user
    if (action === 'grant') {
      const granted = points.value
      points.value = ''
      grantNote.value = ''
      notice.value = `已成功发放 ${granted} 积分。`
      entries.value = (await adminRequest<{ entries: LedgerEntry[] }>(path + '/ledger')).entries
    } else {
      note.value = result.user.note
      notice.value = '用户备注已保存。'
    }
  })
}

function acknowledge(entry: LedgerEntry) {
  confirmingAckId.value = null
  return run(async () => {
    const data = await adminRequest<{ entries: LedgerEntry[] }>(path + '/acknowledge', 'POST', {
      requestId: entry.id,
    })
    entries.value = data.entries
    notice.value = '已核对该笔记录，并解除这次用量暂停。'
  })
}

async function copyEmail() {
  if (!user.value || !navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(user.value.email)
    copied.value = true
    window.setTimeout(() => {
      copied.value = false
    }, 1800)
  } catch {
    // Ignore clipboard unavailability.
  }
}

function jumpToUnconfirmed() {
  ledgerFilter.value = 'unconfirmed'
  document.getElementById('ledger-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <RouterLink class="mobile-back-link" :to="{ name: 'users', query: route.query }">
    ← 用户管理
  </RouterLink>

  <div v-if="error" class="alert-bar is-error" role="alert">
    <span class="alert-bar-left"><span class="dot" aria-hidden="true" />{{ error }}</span>
  </div>

  <div v-if="notice" class="alert-bar is-success" role="status">
    <span class="alert-bar-left"><span class="dot" aria-hidden="true" />{{ notice }}</span>
    <button type="button" class="btn-link" @click="notice = ''">关闭</button>
  </div>

  <div v-if="unconfirmedCount > 0" class="alert-bar is-warn" role="status">
    <span class="alert-bar-left">
      <span class="dot" aria-hidden="true" />
      有 {{ unconfirmedCount }} 笔待确认请求，可能暂停模型调用
    </span>
    <button type="button" class="btn-link is-warn" @click="jumpToUnconfirmed">
      查看 ↓
    </button>
  </div>

  <p v-if="busy && !user" role="status" class="page-desc">正在读取…</p>

  <template v-if="user">
    <!-- 卡片 1：账户档案与额度状态 -->
    <section class="surface-card" aria-labelledby="user-email">
      <div class="profile-card-head">
        <div class="profile-id-wrap">
          <span class="avatar-circle avatar-lg" :class="{ 'is-admin': user.role === 'admin' }" aria-hidden="true">
            {{ initialOf(user.email) }}
          </span>
          <div>
            <div class="profile-title-row">
              <h1 id="user-email">{{ user.email }}</h1>
              <span v-if="user.role === 'admin'" class="pill pill-brand">管理员</span>
            </div>
            <div class="profile-meta">
              注册 {{ formatDate(user.created_at) }} · 最近调用 {{ formatDate(user.last_used_at) }}
            </div>
          </div>
        </div>

        <div class="page-actions">
          <button type="button" class="btn btn-surface btn-sm" @click="copyEmail">
            {{ copied ? '已复制' : '复制邮箱' }}
          </button>
          <button type="button" class="btn btn-surface btn-sm" :disabled="busy" @click="loadDetails">
            {{ busy ? '刷新中…' : '刷新' }}
          </button>
        </div>
      </div>

      <div class="profile-stats-row">
        <div class="profile-stat">
          <span class="profile-stat-label">可用积分</span>
          <span class="profile-stat-val" :class="{ 'is-warn': user.balance <= 0 }">
            {{ formatPoints(user.balance, rate) }}
          </span>
          <span class="profile-stat-sub">{{ formatTokens(user.balance) }} Token</span>
        </div>

        <div class="profile-stat">
          <span class="profile-stat-label">累计消耗 Token</span>
          <span class="profile-stat-val">{{ formatTokens(user.used_tokens) }}</span>
          <span class="profile-stat-sub">{{ formatPoints(user.used_tokens, rate) }} 积分</span>
        </div>

        <div class="profile-stat">
          <span class="profile-stat-label">待确认</span>
          <span class="profile-stat-val" :class="{ 'is-warn': unconfirmedCount > 0 }">
            {{ unconfirmedCount }}
          </span>
        </div>
      </div>

      <div class="quota-bar-strip">
        <div class="quota-bar-labels">
          <span>剩余额度</span>
          <span>{{ quotaRemainingPct }}%</span>
        </div>
        <div class="quota-track" role="progressbar" :aria-valuenow="quotaRemainingPct" aria-valuemin="0" aria-valuemax="100" aria-label="剩余额度占比">
          <div class="quota-fill" :class="{ 'is-low': quotaRemainingPct <= 15 }" :style="{ width: `${quotaRemainingPct}%` }" />
        </div>
      </div>
    </section>

    <!-- 卡片 2：发放积分与备注 -->
    <section class="surface-card" aria-label="账户操作">
      <form class="op-row" @submit.prevent="update('grant')">
        <div class="op-label">
          <h3>发放积分</h3>
          <p v-if="estimatedGrantTokens !== null">+{{ formatTokens(estimatedGrantTokens) }} Token</p>
        </div>
        <div class="op-body">
          <div class="op-inline-form">
            <input
              id="admin-grant-points"
              v-model.number="points"
              class="input input-points"
              aria-label="发放积分"
              type="number"
              step="any"
              :min="1 / rate"
              inputmode="decimal"
              placeholder="积分数"
              required
            />
            <input
              id="admin-grant-note"
              v-model="grantNote"
              class="input input-flex"
              aria-label="发放说明"
              type="text"
              placeholder="说明（选填）"
              maxlength="300"
            />
            <button class="btn btn-primary" type="submit" :disabled="busy || !points">
              发放
            </button>
          </div>
          <div class="preset-row">
            <button
              v-for="preset in quickPointPresets"
              :key="preset"
              type="button"
              class="preset-pill"
              :class="{ 'is-active': points === preset }"
              @click="points = preset"
            >
              +{{ preset }}
            </button>
          </div>
        </div>
      </form>

      <form class="op-row" @submit.prevent="update('note')">
        <div class="op-label">
          <h3>备注</h3>
          <p>{{ note.length }} / 300</p>
        </div>
        <div class="op-body">
          <div class="op-inline-form">
            <input
              id="admin-user-note"
              v-model="note"
              class="input input-flex"
              aria-label="备注"
              type="text"
              placeholder="添加备注…"
              maxlength="300"
            />
            <button class="btn btn-surface" type="submit" :disabled="busy || !noteChanged">
              保存
            </button>
          </div>
        </div>
      </form>
    </section>

    <!-- 卡片 3：流水记录 -->
    <section class="surface-card" aria-labelledby="ledger-title">
      <div class="card-bar">
        <div class="card-bar-title">
          <h2 id="ledger-title">流水记录</h2>
          <span class="card-bar-sub">
            {{ ledgerFilter === 'all' ? `最近 ${entries.length} 条` : `${filteredEntries.length} / ${entries.length} 条` }}
          </span>
        </div>

        <div class="underline-tabs" role="tablist" aria-label="筛选流水类型">
          <button
            type="button"
            role="tab"
            :aria-selected="ledgerFilter === 'all'"
            :class="{ 'is-active': ledgerFilter === 'all' }"
            @click="ledgerFilter = 'all'"
          >
            全部
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="ledgerFilter === 'usage'"
            :class="{ 'is-active': ledgerFilter === 'usage' }"
            @click="ledgerFilter = 'usage'"
          >
            模型调用
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="ledgerFilter === 'grant'"
            :class="{ 'is-active': ledgerFilter === 'grant' }"
            @click="ledgerFilter = 'grant'"
          >
            人工发放
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="ledgerFilter === 'trial'"
            :class="{ 'is-active': ledgerFilter === 'trial' }"
            @click="ledgerFilter = 'trial'"
          >
            注册试用
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="ledgerFilter === 'unconfirmed'"
            :class="{ 'is-active': ledgerFilter === 'unconfirmed' }"
            @click="ledgerFilter = 'unconfirmed'"
          >
            待确认<template v-if="unconfirmedCount > 0"> ({{ unconfirmedCount }})</template>
          </button>
        </div>
      </div>

      <div
        v-if="filteredEntries.length"
        class="account-table"
        role="region"
        aria-labelledby="ledger-title"
        tabindex="0"
      >
        <table
          class="ledger-table"
          style="--label-2: '项目与状态'; --label-3: '积分变化'; --label-4: '输入 / 输出 Token'"
        >
          <thead>
            <tr>
              <th scope="col">时间</th>
              <th scope="col">项目与状态</th>
              <th scope="col" class="is-num">积分变化</th>
              <th scope="col" class="is-num">输入 / 输出 Token</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in filteredEntries"
              :key="entry.id"
              :class="{ 'is-row-warn': entry.status === 'unconfirmed' }"
            >
              <th scope="row" class="val-muted">{{ formatDate(entry.created_at) }}</th>
              <td>
                <div class="cell-main">
                  <span>{{ eventNames[entry.kind] }}</span>
                  <span
                    v-if="entry.status !== 'settled'"
                    class="pill"
                    :class="
                      entry.status === 'unconfirmed'
                        ? 'pill-warn'
                        : entry.status === 'rejected'
                          ? 'pill-danger'
                          : 'pill-success'
                    "
                  >
                    {{ statusNames[entry.status] }}
                  </span>
                </div>
                <span v-if="entry.model || entry.note" class="cell-sub">
                  {{ [entry.model, entry.note].filter(Boolean).join(' · ') }}
                </span>

                <div v-if="entry.status === 'unconfirmed'" class="inline-ack">
                  <template v-if="confirmingAckId === entry.id">
                    <button
                      class="btn btn-primary btn-sm"
                      type="button"
                      :disabled="busy"
                      @click="acknowledge(entry)"
                    >
                      确认解除暂停
                    </button>
                    <button
                      class="btn btn-ghost btn-sm"
                      type="button"
                      :disabled="busy"
                      @click="confirmingAckId = null"
                    >
                      取消
                    </button>
                  </template>
                  <button
                    v-else
                    class="btn-link is-warn"
                    type="button"
                    :disabled="busy"
                    @click="confirmingAckId = entry.id"
                  >
                    确认无用量并解除暂停 →
                  </button>
                </div>
              </td>
              <td class="is-num">
                <span :class="entry.delta > 0 ? 'val-pos' : 'val-strong'">
                  {{ entry.delta > 0 ? '+' : '' }}{{ formatPoints(entry.delta, rate) }}
                </span>
              </td>
              <td class="is-num">
                <div class="val-muted">
                  {{
                    entry.input_tokens === null
                      ? '—'
                      : formatTokens(entry.input_tokens) + ' / ' + formatTokens(entry.output_tokens ?? 0)
                  }}
                </div>
                <span v-if="entry.cached_tokens !== null" class="cell-sub">
                  缓存命中 {{ formatTokens(entry.cached_tokens) }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p v-else class="empty-state">
        {{ ledgerFilter === 'all' ? '该账户还没有积分或模型用量记录。' : '当前筛选条件下没有记录。' }}
      </p>
    </section>
  </template>
</template>
