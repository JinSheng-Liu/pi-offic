<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ArrowUpRight,
  Download,
  FileText,
  FileUp,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
} from '@lucide/vue'
import type { DocumentMeta } from '../types'

const props = defineProps<{
  documents: DocumentMeta[]
  activeDocId?: string
  aiBusy?: boolean
  documentBusy?: boolean
  deletingId?: string
  unreadableCount?: number
}>()

const emit = defineEmits<{
  open: [id: string]
  create: []
  importFile: [file: File]
  delete: [doc: DocumentMeta]
}>()

const searchQuery = ref('')
const kindFilter = ref<'all' | 'content' | 'blank'>('all')
const dragOver = ref(false)
const exportingId = ref('')
const exportError = ref('')
const fileInputRef = ref<HTMLInputElement | null>(null)

function isBlankDoc(doc: DocumentMeta): boolean {
  return Boolean(doc.preview && doc.preview.charCount <= 0)
}

const blankCount = computed(() => props.documents.filter((doc) => isBlankDoc(doc)).length)

const filteredDocuments = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return props.documents.filter((doc) => {
    if (kindFilter.value === 'content' && isBlankDoc(doc)) return false
    if (kindFilter.value === 'blank' && !isBlankDoc(doc)) return false
    if (!q) return true
    return displayDocName(doc.name).toLowerCase().includes(q)
  })
})

function displayDocName(name: string) {
  return name.replace(/\.docx$/i, '')
}

function formatWordCount(doc: DocumentMeta): string {
  const chars = doc.preview?.charCount
  if (chars === undefined) return ''
  if (chars <= 0) return '空白草稿'
  if (chars >= 10000) return `${(chars / 10000).toFixed(1)} 万字`
  return `${chars.toLocaleString('zh-CN')} 字`
}

function formatDocMeta(doc: DocumentMeta): string {
  const parts: string[] = []
  const words = formatWordCount(doc)
  if (words) parts.push(words)
  if (doc.preview?.tableCount) parts.push(`${doc.preview.tableCount} 张表格`)
  if (doc.preview?.imageCount) parts.push(`${doc.preview.imageCount} 张图片`)
  if (doc.revision > 0) parts.push(`第 ${doc.revision} 版`)
  parts.push(formatUpdatedAt(doc.updatedAt))
  return parts.join(' · ')
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86400000
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  if (date.getTime() >= startOfToday) return `今天 ${time}`
  if (date.getTime() >= startOfYesterday) return `昨天 ${time}`
  const yearPrefix = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}/`
  return `${yearPrefix}${date.getMonth() + 1}/${date.getDate()} ${time}`
}

function handleFileInput(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  emit('importFile', file)
}

function onDragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.dataTransfer.dropEffect = 'copy'
  dragOver.value = true
}

function onDragLeave(event: DragEvent) {
  const next = event.relatedTarget
  if (!(next instanceof Node) || !(event.currentTarget as HTMLElement).contains(next)) {
    dragOver.value = false
  }
}

function onDrop(event: DragEvent) {
  dragOver.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) emit('importFile', file)
}

async function exportDoc(doc: DocumentMeta) {
  if (exportingId.value) return
  exportingId.value = doc.id
  exportError.value = ''
  try {
    const response = await fetch(`/api/documents/${encodeURIComponent(doc.id)}/file`, {
      cache: 'no-store',
    })
    if (!response.ok) throw new Error('导出失败，请打开文稿后重试。')
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = /\.docx$/i.test(doc.name) ? doc.name : `${doc.name}.docx`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (cause) {
    exportError.value = cause instanceof Error ? cause.message : '导出失败，请重试。'
  } finally {
    exportingId.value = ''
  }
}
</script>

<template>
  <section
    class="docs-page"
    aria-label="全部文稿"
    @dragover.prevent="onDragOver"
    @dragleave="onDragLeave"
    @drop.prevent="onDrop"
  >
    <input
      ref="fileInputRef"
      type="file"
      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      class="visually-hidden"
      @change="handleFileInput"
    />

    <header class="docs-topbar">
      <div class="docs-topbar-left" />
      <div class="docs-topbar-right">
        <slot name="topbar-extra" />
      </div>
    </header>

    <div class="docs-scroll">
      <div class="docs-container">
        <header class="docs-hero-row">
          <div>
            <h1 class="docs-title">全部文稿</h1>
            <p class="docs-subtitle">本机保存的 DOCX 工作稿，支持继续排版与直接导出。</p>
          </div>
          <div class="docs-actions">
            <button
              class="button button-quiet"
              type="button"
              :disabled="documentBusy"
              @click="fileInputRef?.click()"
            >
              <FileUp :size="14" />
              <span>导入 DOCX</span>
            </button>
            <button
              class="button button-primary"
              type="button"
              :disabled="documentBusy"
              @click="emit('create')"
            >
              <Plus :size="14" />
              <span>新建空白文稿</span>
            </button>
          </div>
        </header>

        <p v-if="exportError" class="docs-feedback is-error" role="alert">{{ exportError }}</p>
        <p v-if="unreadableCount" class="docs-feedback" role="status">
          {{ unreadableCount }} 份文稿暂不可读取，原文件未改动。
        </p>

        <!-- 工具栏：搜索 + 简洁筛选 -->
        <div v-if="documents.length" class="docs-toolbar">
          <div class="docs-filter-tabs" role="tablist" aria-label="按内容筛选文稿">
            <button
              type="button"
              role="tab"
              :aria-selected="kindFilter === 'all'"
              :class="{ 'is-active': kindFilter === 'all' }"
              @click="kindFilter = 'all'"
            >
              全部 {{ documents.length }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="kindFilter === 'content'"
              :class="{ 'is-active': kindFilter === 'content' }"
              @click="kindFilter = 'content'"
            >
              正稿 {{ documents.length - blankCount }}
            </button>
            <button
              v-if="blankCount > 0"
              type="button"
              role="tab"
              :aria-selected="kindFilter === 'blank'"
              :class="{ 'is-active': kindFilter === 'blank' }"
              @click="kindFilter = 'blank'"
            >
              空白草稿 {{ blankCount }}
            </button>
          </div>

          <label class="docs-search-box">
            <Search :size="13" aria-hidden="true" />
            <input
              v-model="searchQuery"
              type="search"
              placeholder="搜索文稿…"
              aria-label="搜索文稿"
            />
          </label>
        </div>

        <!-- 空态拖放区 -->
        <div
          v-if="!documents.length"
          class="docs-dropzone"
          :class="{ 'is-drag-over': dragOver }"
        >
          <p>还没有文稿，可以直接拖入 .docx 文件开始排版，或新建空白文稿。</p>
          <button
            class="button button-quiet button-compact"
            type="button"
            :disabled="documentBusy"
            @click="fileInputRef?.click()"
          >
            选择 DOCX 文件
          </button>
        </div>

        <!-- 搜索/筛选无匹配 -->
        <div v-else-if="!filteredDocuments.length" class="docs-empty-note" role="status">
          <span>未找到匹配的文稿。</span>
          <button
            class="button button-text"
            type="button"
            @click="searchQuery = ''; kindFilter = 'all'"
          >
            重置筛选
          </button>
        </div>

        <!-- 极简细线文档列表 -->
        <ul v-else class="docs-list" :class="{ 'is-drag-over': dragOver }">
          <li
            v-for="doc in filteredDocuments"
            :key="doc.id"
            class="docs-list-row"
            :class="{
              'is-active': activeDocId === doc.id,
              'is-blank': isBlankDoc(doc),
            }"
          >
            <button
              type="button"
              class="docs-row-main"
              :disabled="documentBusy || deletingId === doc.id"
              @click="emit('open', doc.id)"
            >
              <span class="docs-row-icon" aria-hidden="true">
                <FileText :size="15" />
              </span>
              <span class="docs-row-copy">
                <span class="docs-row-title-line">
                  <span class="docs-row-name">{{ displayDocName(doc.name) }}</span>
                  <span v-if="activeDocId === doc.id && aiBusy" class="docs-status-pill is-busy">
                    排版中
                  </span>
                  <span v-else-if="activeDocId === doc.id" class="docs-status-pill">
                    当前打开
                  </span>
                </span>
                <span class="docs-row-meta">{{ formatDocMeta(doc) }}</span>
              </span>
            </button>

            <div class="docs-row-actions">
              <button
                class="row-action-btn"
                type="button"
                :disabled="documentBusy || deletingId === doc.id"
                @click="emit('open', doc.id)"
              >
                <ArrowUpRight :size="13" />
                <span>打开</span>
              </button>
              <button
                class="row-action-btn"
                type="button"
                :disabled="Boolean(exportingId) || deletingId === doc.id"
                @click="exportDoc(doc)"
              >
                <LoaderCircle v-if="exportingId === doc.id" :size="13" class="spin" />
                <Download v-else :size="13" />
                <span>导出</span>
              </button>
              <button
                class="row-action-btn is-danger"
                type="button"
                :disabled="documentBusy || Boolean(deletingId)"
                :aria-label="`删除 ${displayDocName(doc.name)}`"
                @click="emit('delete', doc)"
              >
                <LoaderCircle v-if="deletingId === doc.id" :size="13" class="spin" />
                <Trash2 v-else :size="13" />
              </button>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<style scoped>
.docs-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--studio-surface);
  color: var(--studio-text);
  overflow: hidden;
  animation: home-fade 0.2s var(--ease-paper) backwards;
}

.docs-topbar {
  height: 48px;
  flex: 0 0 48px;
  padding: 0 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--studio-border);
  background: var(--studio-surface);
}

.docs-topbar-left,
.docs-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.docs-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}

.docs-container {
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  padding: 36px 28px 64px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.docs-hero-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.docs-title {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--studio-text);
}

.docs-subtitle {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--studio-muted);
}

.docs-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.docs-feedback {
  margin: 0;
  padding: 9px 12px;
  border-radius: 8px;
  font-size: 12.5px;
  background: var(--studio-subtle);
  color: var(--studio-muted);
}

.docs-feedback.is-error {
  background: var(--studio-danger-soft);
  color: var(--studio-danger);
}

.docs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.docs-filter-tabs {
  display: inline-flex;
  align-items: center;
  gap: 16px;
}

.docs-filter-tabs button {
  position: relative;
  padding: 4px 0;
  border: 0;
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  color: var(--studio-muted);
  transition: color 0.14s ease;
}

.docs-filter-tabs button:hover {
  color: var(--studio-text);
}

.docs-filter-tabs button.is-active {
  color: var(--studio-text);
  font-weight: 600;
}

.docs-filter-tabs button.is-active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -2px;
  height: 1.5px;
  background: var(--studio-text);
}

.docs-search-box {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 220px;
  height: 30px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--studio-border);
  background: var(--studio-subtle);
  color: var(--studio-muted);
  transition: border-color 0.14s ease, background 0.14s ease;
}

.docs-search-box:focus-within {
  border-color: var(--studio-border-strong);
  background: var(--studio-elevated-pill);
  color: var(--studio-text);
}

.docs-search-box input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-size: 12px;
}

.docs-search-box input:focus {
  outline: none;
}

.docs-dropzone {
  padding: 26px 20px;
  border-radius: 10px;
  border: 1px dashed var(--studio-border-strong);
  background: var(--studio-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  transition: border-color 0.14s ease, background 0.14s ease;
}

.docs-dropzone.is-drag-over {
  border-color: var(--studio-accent);
  background: var(--studio-accent-soft);
}

.docs-dropzone p {
  margin: 0;
  font-size: 13px;
  color: var(--studio-muted);
}

.docs-empty-note {
  padding: 28px 0;
  font-size: 13px;
  color: var(--studio-muted);
  display: flex;
  align-items: center;
  gap: 8px;
}

.docs-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--studio-border);
  transition: background 0.14s ease;
}

.docs-list.is-drag-over {
  background: var(--studio-accent-soft);
  border-radius: 8px;
}

.docs-list-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--studio-border);
  padding: 4px 6px;
  transition: background 0.12s ease;
}

.docs-list-row:hover {
  background: var(--studio-subtle);
}

.docs-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 6px;
  border: 0;
  background: transparent;
  text-align: left;
  color: inherit;
}

.docs-row-icon {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  background: var(--studio-control-bg);
  color: var(--studio-muted);
  display: grid;
  place-items: center;
  flex-shrink: 0;
}

.docs-list-row.is-active .docs-row-icon {
  background: var(--studio-accent-soft);
  color: var(--studio-accent);
}

.docs-row-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.docs-row-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.docs-row-name {
  font-size: 13.5px;
  font-weight: 550;
  color: var(--studio-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.docs-list-row.is-blank .docs-row-name {
  color: var(--studio-muted);
}

.docs-status-pill {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--studio-control-bg);
  color: var(--studio-muted);
  flex-shrink: 0;
}

.docs-status-pill.is-busy {
  background: var(--studio-accent-soft);
  color: var(--studio-accent);
}

.docs-row-meta {
  font-size: 12px;
  color: var(--studio-muted);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.docs-row-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 0.14s ease;
}

.docs-list-row:hover .docs-row-actions,
.docs-list-row:focus-within .docs-row-actions {
  opacity: 1;
}

.row-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 500;
  transition: background 0.12s ease, color 0.12s ease;
}

.row-action-btn:hover:not(:disabled) {
  background: var(--studio-control-bg);
  color: var(--studio-text);
}

.row-action-btn.is-danger:hover:not(:disabled) {
  background: var(--studio-danger-soft);
  color: var(--studio-danger);
}

@media (max-width: 768px) {
  .docs-topbar {
    display: none;
  }

  .docs-container {
    padding: 20px 16px 40px;
  }

  .docs-row-actions {
    opacity: 1;
  }

  .docs-search-box {
    width: 100%;
  }
}
</style>
