<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { adminRequest, type AdminUser, type Overview } from '../api/admin'
import { session } from '../composables/session'
import { useAdminAction } from '../composables/useAdminAction'
import { defaultTokensPerPoint, formatDate, formatPoints, formatTokens } from '../format'

const router = useRouter()
const stats = ref<Overview | null>(null)
const recentUsers = ref<AdminUser[]>([])
const rate = ref(session.value?.tokensPerPoint ?? defaultTokensPerPoint)
const { busy, error, run } = useAdminAction()

const effectiveRate = computed(() => rate.value || session.value?.tokensPerPoint || defaultTokensPerPoint)
const equivalentPoints = computed(() =>
  stats.value ? formatPoints(stats.value.usedTokens, effectiveRate.value) : '0',
)

const initialOf = (email: string) => email.trim().slice(0, 1).toUpperCase() || 'U'

const refresh = () =>
  run(async () => {
    const [overview, userPage] = await Promise.all([
      adminRequest<Overview>('overview'),
      adminRequest<{ users: AdminUser[]; total: number; tokensPerPoint: number }>('users?q=&page=1').catch(
        () => null,
      ),
    ])
    stats.value = overview
    if (userPage) {
      recentUsers.value = userPage.users.slice(0, 6)
      rate.value = userPage.tokensPerPoint
    }
  })

function openUser(user: AdminUser) {
  void router.push({ name: 'user', params: { id: user.id } })
}

onMounted(refresh)
</script>

<template>
  <header class="page-head">
    <div>
      <h1>运营概览</h1>
    </div>
    <div class="page-actions">
      <button class="btn btn-surface" type="button" :disabled="busy" @click="refresh">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <polyline points="21 3 21 9 15 9" />
        </svg>
        <span>{{ busy ? '刷新中…' : '刷新' }}</span>
      </button>
      <RouterLink class="btn btn-primary" :to="{ name: 'users' }">用户管理</RouterLink>
    </div>
  </header>

  <div v-if="error" class="alert-bar is-error" role="alert">
    <span class="alert-bar-left"><span class="dot" aria-hidden="true" />{{ error }}</span>
  </div>

  <!-- 3 张高质感 KPI 浮层卡 -->
  <section class="kpi-grid" aria-label="运营统计" :aria-busy="busy">
    <template v-if="busy && !stats">
      <div v-for="n in 3" :key="n" class="kpi-card">
        <span class="skeleton-line" style="width: 40%" />
        <span class="skeleton-line skeleton-num" />
        <span class="skeleton-line" style="width: 60%" />
      </div>
    </template>

    <template v-else-if="stats">
      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">注册用户</span>
          <span class="kpi-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </span>
        </div>
        <div class="kpi-value">{{ formatTokens(stats.members) }}</div>
      </article>

      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">累计使用 Token</span>
          <span class="kpi-icon" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </span>
        </div>
        <div class="kpi-value">{{ formatTokens(stats.usedTokens) }}</div>
        <div class="kpi-foot">约 {{ equivalentPoints }} 积分</div>
      </article>

      <article class="kpi-card">
        <div class="kpi-top">
          <span class="kpi-label">未结算请求</span>
          <span class="kpi-icon" :class="{ 'is-warn': stats.pendingUsage > 0 }" aria-hidden="true">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15 14" />
            </svg>
          </span>
        </div>
        <div class="kpi-value">{{ formatTokens(stats.pendingUsage) }}</div>
        <div class="kpi-foot" :class="stats.pendingUsage > 0 ? 'is-warn' : 'is-ok'">
          <span class="dot" aria-hidden="true" />
          <span>{{ stats.pendingUsage > 0 ? '待核对或进行中' : '正常' }}</span>
        </div>
      </article>
    </template>
  </section>

  <!-- 近期账户：单层通栏卡片（无内层表格框） -->
  <section class="surface-card" aria-labelledby="recent-users-heading">
    <div class="card-bar">
      <div class="card-bar-title">
        <h2 id="recent-users-heading">近期账户</h2>
      </div>
      <RouterLink class="btn btn-ghost btn-sm" :to="{ name: 'users' }">全部 →</RouterLink>
    </div>

    <div
      v-if="recentUsers.length"
      class="account-table"
      role="region"
      aria-labelledby="recent-users-heading"
      tabindex="0"
    >
      <table
        class="users-table"
        style="--label-2: '可用积分'; --label-3: '累计 Token'; --label-4: '最近使用'; --label-5: '详情'"
      >
        <thead>
          <tr>
            <th scope="col">账户</th>
            <th scope="col" class="is-num">可用积分</th>
            <th scope="col" class="is-num">累计 Token</th>
            <th scope="col">最近使用</th>
            <th scope="col" class="is-arrow"><span class="sr-only">详情</span></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="user in recentUsers"
            :key="user.id"
            class="is-clickable"
            @click="openUser(user)"
          >
            <th scope="row">
              <div class="user-cell">
                <span class="avatar-circle" :class="{ 'is-admin': user.role === 'admin' }" aria-hidden="true">
                  {{ initialOf(user.email) }}
                </span>
                <div class="user-cell-copy">
                  <div class="cell-main">
                    <span>{{ user.email }}</span>
                    <span v-if="user.role === 'admin'" class="pill pill-brand">管理员</span>
                  </div>
                  <span class="cell-sub">
                    {{ formatDate(user.created_at) }} 注册<template v-if="user.note"> · {{ user.note }}</template>
                  </span>
                </div>
              </div>
            </th>
            <td class="is-num">
              <span :class="user.balance <= 0 ? 'val-zero' : 'val-strong'">
                {{ formatPoints(user.balance, effectiveRate) }}
              </span>
            </td>
            <td class="is-num val-muted">{{ formatTokens(user.used_tokens) }}</td>
            <td class="val-muted">{{ formatDate(user.last_used_at) }}</td>
            <td class="is-arrow" @click.stop>
              <RouterLink
                class="row-arrow"
                :to="{ name: 'user', params: { id: user.id } }"
                :aria-label="'查看 ' + user.email"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </RouterLink>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!busy" class="empty-state">暂无注册账户。</p>
  </section>
</template>
