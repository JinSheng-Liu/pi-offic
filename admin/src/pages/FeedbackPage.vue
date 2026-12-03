<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { adminRequest } from '../api/admin'
import { useAdminAction } from '../composables/useAdminAction'
import { formatDate } from '../format'

type Feedback = { id: number | string; user_id: string; email: string; message: string; created_at: string }

const { busy, error, run } = useAdminAction()
const entries = ref<Feedback[]>([])
const hasNext = ref(false)
const page = ref(1)

function load(next: number) {
  return run(async () => {
    const data = await adminRequest<{ entries: Feedback[]; hasNext: boolean }>('feedback?page=' + next)
    entries.value = data.entries
    hasNext.value = data.hasNext
    page.value = next
  })
}

onMounted(() => { void load(1) })
</script>

<template>
  <header class="page-head">
    <div><h1>用户反馈</h1></div>
    <div class="page-actions">
      <button class="btn btn-surface" type="button" :disabled="busy" @click="load(1)">
        {{ busy ? '加载中…' : '刷新' }}
      </button>
    </div>
  </header>

  <div v-if="error" class="alert-bar is-error" role="alert">
    <span class="alert-bar-left">{{ error }}</span>
  </div>

  <section class="surface-card" aria-label="反馈列表" :aria-busy="busy">
    <template v-if="entries.length">
      <ul class="feedback-list">
        <li v-for="entry in entries" :key="entry.id" class="feedback-entry">
          <div class="feedback-meta">
            <RouterLink class="btn-link" :to="{ name: 'user', params: { id: entry.user_id } }">{{ entry.email }}</RouterLink>
            <time :datetime="entry.created_at">{{ formatDate(entry.created_at) }}</time>
          </div>
          <p>{{ entry.message }}</p>
        </li>
      </ul>
      <footer v-if="page > 1 || hasNext" class="card-footer">
        <nav class="pagination-nav" aria-label="反馈分页">
          <button class="btn btn-surface btn-sm" type="button" :disabled="busy || page === 1" @click="load(page - 1)">上一页</button>
          <span class="pagination-page">第 {{ page }} 页</span>
          <button class="btn btn-surface btn-sm" type="button" :disabled="busy || !hasNext" @click="load(page + 1)">下一页</button>
        </nav>
      </footer>
    </template>
    <p v-else-if="busy" class="empty-state" role="status">正在加载反馈…</p>
    <p v-else-if="!error" class="empty-state">还没有收到反馈。</p>
  </section>
</template>

<style scoped>
.feedback-list { margin: 0; padding: 0; list-style: none; }
.feedback-entry { padding: 16px 20px; }
.feedback-entry + .feedback-entry { border-top: 1px solid var(--border); }
.feedback-meta { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; }
.feedback-meta a { min-width: 0; overflow-wrap: anywhere; }
.feedback-meta time { font-size: 12px; color: var(--muted); }
.feedback-entry p { margin: 8px 0 0; max-width: 72ch; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
