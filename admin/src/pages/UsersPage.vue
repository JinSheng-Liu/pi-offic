<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { adminRequest, type AdminUser } from '../api/admin'
import { useAdminAction } from '../composables/useAdminAction'
import { defaultTokensPerPoint, formatDate, formatPoints, formatTokens } from '../format'

const route = useRoute()
const router = useRouter()
const users = ref<AdminUser[]>([])
const rate = ref(defaultTokensPerPoint)
const total = ref(0)
const filter = computed(() => (typeof route.query.q === 'string' ? route.query.q.slice(0, 254) : ''))
const query = ref(filter.value)
const page = computed(() => {
  const value = Number(route.query.page)
  return Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000 ? value : 1
})
const pageSize = 30
const pages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)))
const rangeText = computed(() => {
  if (!total.value) return '共 0 个账户'
  const start = (page.value - 1) * pageSize + 1
  const end = Math.min(total.value, start + users.value.length - 1)
  return `显示第 ${start}–${end} 条，共 ${formatTokens(total.value)} 个账户`
})

const initialOf = (email: string) => email.trim().slice(0, 1).toUpperCase() || 'U'
const { busy, error, run } = useAdminAction()

let needsRefresh = false
async function refresh() {
  if (busy.value) {
    needsRefresh = true
    return
  }
  do {
    needsRefresh = false
    await run(async () => {
      const url = route.fullPath
      const params = new URLSearchParams({ q: filter.value, page: String(page.value) })
      const result = await adminRequest<{ users: AdminUser[]; total: number; tokensPerPoint: number }>(
        'users?' + params,
      )
      if (route.fullPath === url) {
        users.value = result.users
        total.value = result.total
        rate.value = result.tokensPerPoint
      }
    })
  } while (needsRefresh && route.name === 'users')
}

function browse(nextPage: number, search = filter.value) {
  const next = {
    name: 'users',
    query: { q: search || undefined, page: nextPage > 1 ? String(nextPage) : undefined },
  }
  if (router.resolve(next).fullPath === route.fullPath) return refresh()
  return router.push(next)
}

function clearSearch() {
  query.value = ''
  if (filter.value) void browse(1, '')
}

function openUser(user: AdminUser) {
  void router.push({ name: 'user', params: { id: user.id }, query: route.query })
}

watch(
  [filter, page],
  () => {
    query.value = filter.value
    void refresh()
  },
  { immediate: true },
)
</script>

<template>
  <header class="page-head">
    <div>
      <h1>用户管理</h1>
    </div>
    <div class="page-actions">
      <button class="btn btn-surface" type="button" :disabled="busy" @click="refresh">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <polyline points="21 3 21 9 15 9" />
        </svg>
        <span>{{ busy ? '刷新中…' : '刷新' }}</span>
      </button>
    </div>
  </header>

  <div v-if="error" class="alert-bar is-error" role="alert">
    <span class="alert-bar-left"><span class="dot" aria-hidden="true" />{{ error }}</span>
  </div>

  <section class="surface-card" aria-label="账户列表" :aria-busy="busy">
    <div class="card-bar">
      <form class="search-form" role="search" @submit.prevent="browse(1, query.trim())">
        <div class="search-field">
          <svg class="search-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            v-model="query"
            class="input"
            type="search"
            aria-label="搜索邮箱或备注"
            placeholder="搜索邮箱或备注…"
            maxlength="254"
          />
          <button
            v-if="query || filter"
            type="button"
            class="icon-btn search-clear"
            aria-label="清空搜索"
            @click="clearSearch"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <button class="btn btn-primary" type="submit" :disabled="busy">搜索</button>
      </form>

      <span v-if="filter" class="card-bar-sub" style="margin: 0">
        筛选“{{ filter }}” · {{ formatTokens(total) }} 条
      </span>
    </div>

    <div
      v-if="users.length"
      class="account-table"
      role="region"
      aria-label="账户及积分表"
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
            v-for="user in users"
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
                {{ formatPoints(user.balance, rate) }}
              </span>
            </td>
            <td class="is-num val-muted">{{ formatTokens(user.used_tokens) }}</td>
            <td class="val-muted">{{ formatDate(user.last_used_at) }}</td>
            <td class="is-arrow" @click.stop>
              <RouterLink
                class="row-arrow"
                :to="{ name: 'user', params: { id: user.id }, query: route.query }"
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

    <p v-else-if="!error" role="status" class="empty-state">
      {{ busy ? '正在读取账户列表…' : filter ? '没有与“' + filter + '”匹配的账户。' : '暂无已注册账户。' }}
    </p>

    <footer class="card-footer">
      <span>{{ rangeText }}</span>
      <div class="pagination-nav">
        <button
          class="btn btn-surface btn-sm"
          type="button"
          :disabled="busy || page <= 1"
          @click="browse(page - 1)"
        >
          上一页
        </button>
        <span class="pagination-page">第 {{ page }} / {{ pages }} 页</span>
        <button
          class="btn btn-surface btn-sm"
          type="button"
          :disabled="busy || page >= pages"
          @click="browse(page + 1)"
        >
          下一页
        </button>
      </div>
    </footer>
  </section>
</template>
