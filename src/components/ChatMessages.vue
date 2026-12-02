<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowDown,
  Check,
  ChevronRight,
  Copy,
} from '@lucide/vue'
import MarkdownIt from 'markdown-it'
import AgentExecutionTrace from './AgentExecutionTrace.vue'
import StudioBrand from './StudioBrand.vue'
import StudioMascot from './StudioMascot.vue'
import type { ChatLine, ChatStep } from '../types'
import { parseUserMessage } from '../../shared/chat-user-message'

const props = defineProps<{
  lines: ChatLine[]
  busy: boolean
  hasDocument: boolean
}>()

const emit = defineEmits<{
  selectPreset: [text: string]
}>()

const container = ref<HTMLElement | null>(null)
const follow = ref(true)
const scrolledTop = ref(false)
const hasUnseenUpdates = ref(false)
const markdown = new MarkdownIt({ html: false, linkify: false, breaks: true })
const threadKey = ref(0)
const copiedIndex = ref<number | null>(null)

const quickPrompts = [
  {
    name: '统一正文中西文字体与行距',
    prompt: '将正文统一为中文宋体、西文 Times New Roman、小四号，1.5 倍行距，两端对齐，首行缩进 2 字符。',
  },
  {
    name: '整理各级标题层级与间距',
    prompt: '梳理全文标题层级，统一各级标题字体、字号与段前段后距，并为独立标题开启与下段同页。',
  },
  {
    name: '规范表格样式与页宽适配',
    prompt: '检查全文表格，统一表格文字字体并使表格宽度适配当前页面版心，跨页表格开启重复表头。',
  },
]

function trackScroll() {
  const el = container.value
  if (!el) return
  follow.value = el.scrollHeight - el.scrollTop - el.clientHeight < 90
  if (follow.value) hasUnseenUpdates.value = false
  scrolledTop.value = el.scrollTop > 6
}

const userDisplayTexts = computed(() => {
  const priorTexts: string[] = []
  return props.lines.map(line => {
    if (line.role !== 'user') return ''
    const { text } = parseUserMessage(line.text, priorTexts)
    if (text) priorTexts.push(text)
    return text
  })
})

function isActiveTurn(index: number) {
  return props.busy && index === props.lines.length - 1
}

function getChecklistSteps(line: ChatLine): ChatStep[] {
  return (line.steps || []).filter(
    (s) => s.category === 'checklist' || s.id.startsWith('requirement-'),
  )
}

function followLatest() {
  follow.value = true
  hasUnseenUpdates.value = false
  const el = container.value
  if (el) el.scrollTop = el.scrollHeight
}

function pendingSteps(line: ChatLine, index: number) {
  return index === props.lines.length - 1 && !isActiveTurn(index)
    ? getChecklistSteps(line).filter(item => !isStepDone(item.state))
    : []
}

function resultLabel(line: ChatLine) {
  if (line.status === '校排已完成') return '校排完成，已保存'
  if (line.status === '模板已应用') return line.savedChanges ? '模板已应用，已保存' : '模板已应用'
  if (!['已暂停', '未完成', '部分完成'].includes(line.status || '')) return ''
  return line.savedChanges ? `${line.status} · 修改已保存` : line.status
}

function getStepStateText(state: string) {
  switch (state) {
    case 'complete':
      return '已完成'
    case 'addressed':
      return '已处理'
    case 'running':
      return '执行中'
    case 'error':
      return '失败'
    case 'blocked':
      return '受阻'
    case 'awaitingVerification':
      return '待核验'
    case 'needsDecision':
      return '需确认'
    case 'notApplicable':
      return '不适用'
    case 'cancelled':
      return '已取消'
    default:
      return '待处理'
  }
}

function isStepDone(state: string) {
  return state === 'complete' || state === 'addressed' || state === 'notApplicable'
}

async function copyMessage(text: string, index: number) {
  if (!text || typeof navigator === 'undefined') return
  try {
    await navigator.clipboard.writeText(text)
    copiedIndex.value = index
    setTimeout(() => {
      if (copiedIndex.value === index) copiedIndex.value = null
    }, 2000)
  } catch {
    // 静默降级
  }
}

// 切换文档时重置折叠与滚动跟随状态，避免跨文档串态
watch(
  () => props.lines,
  () => {
    threadKey.value++
    hasUnseenUpdates.value = false
    copiedIndex.value = null
    follow.value = true
  },
)

// 阅读历史消息时保持当前位置，新消息到达后提供跳回入口。
watch(
  () => {
    const last = props.lines.at(-1)
    return [props.lines.length, last?.text, last?.status,
      last?.steps?.map(step => `${step.state}:${step.label}:${step.detail || ''}`).join(',')]
  },
  async () => {
    await nextTick()
    if (follow.value) followLatest()
    else hasUnseenUpdates.value = true
  },
  { flush: 'post' },
)
</script>

<template>
  <div
    ref="container"
    class="chat-scroll"
    @scroll.passive="trackScroll"
  >
    <div class="chat-top-fade" :class="{ 'is-visible': scrolledTop }" aria-hidden="true" />
    <button v-if="hasUnseenUpdates" class="chat-follow-latest button button-quiet button-compact" type="button" @click="followLatest">
      <ArrowDown :size="13" aria-hidden="true" /> 回到最新
    </button>

    <!-- 空状态：打开文档后展示 IP 形象，发送需求后隐藏 -->
    <div v-if="!lines.length && !busy" class="chat-empty">
      <div class="chat-empty-mascot">
        <StudioMascot :size="52" />
      </div>

      <div v-if="hasDocument" class="preset-box">
        <span class="empty-kicker">快捷指令</span>
        <div class="preset-list">
          <button
            v-for="item in quickPrompts"
            :key="item.name"
            class="preset-item"
            type="button"
            @click="emit('selectPreset', item.prompt)"
          >
            <span>{{ item.name }}</span>
            <ChevronRight :size="13" class="preset-chevron" aria-hidden="true" />
          </button>
        </div>
      </div>
      <span v-else class="empty-kicker">未载入文档</span>
    </div>

    <!-- 对话流 -->
    <div v-else :key="`conversation-${threadKey}`" class="chat-thread">
      <div
        v-for="(line, index) in lines"
        :key="index"
        class="turn-row"
        :class="[`is-${line.role}`, { 'is-active': isActiveTurn(index) }]"
      >
        <!-- 用户指令 -->
        <div v-if="line.role === 'user'" class="user-bubble-container">
          <div class="user-bubble">
            <p v-if="line.template" class="user-template">{{ line.template.sample ? '本次样板' : '模板' }} · {{ line.template.name }}</p>
            <p class="user-content">{{ userDisplayTexts[index] }}</p>
          </div>
        </div>

        <!-- 校排智能体回复 -->
        <div v-else class="agent-turn-container">
          <div class="agent-header">
            <div class="agent-brand">
              <StudioBrand :size="16" />
              <span class="agent-name">文序</span>
            </div>
            <span v-if="!isActiveTurn(index) && resultLabel(line)" class="agent-end-badge"
              :class="{ 'is-warn': line.status === '未完成' || line.status === '部分完成' }">
              {{ resultLabel(line) }}
            </span>
          </div>

          <AgentExecutionTrace :line="line" :active="isActiveTurn(index)" />

          <!-- 正文输出 -->
          <div
            v-if="line.text"
            class="markdown-body studio-prose"
            :class="{ 'is-streaming': isActiveTurn(index) }"
            v-html="markdown.render(line.text)"
          />
          <p v-if="!isActiveTurn(index) && line.taskNote && line.taskNote !== line.text.trim()" class="step-details" :role="line.status === '未完成' ? 'alert' : undefined">{{ line.taskNote }}</p>
          <ul v-if="pendingSteps(line, index).length" class="trace-checklist" aria-label="待处理事项" role="list">
            <li v-for="item in pendingSteps(line, index)" :key="item.id" class="checklist-item" :data-state="item.state">
              <div class="checklist-row">
                <span class="checklist-label">{{ item.label }}</span>
                <span class="checklist-state" :data-state="item.state">{{ getStepStateText(item.state) }}</span>
              </div>
              <p v-if="item.detail" class="checklist-detail">{{ item.detail }}</p>
            </li>
          </ul>

          <div v-if="!isActiveTurn(index) && line.text" class="turn-footer">
            <div class="turn-actions">
              <button
                class="action-button"
                type="button"
                :title="copiedIndex === index ? '已复制' : '复制回复内容'"
                @click="copyMessage(line.text, index)"
              >
                <Check v-if="copiedIndex === index" :size="11" class="text-success" />
                <Copy v-else :size="11" />
                <span>{{ copiedIndex === index ? '已复制' : '复制' }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped src="./ChatMessages.css"></style>
