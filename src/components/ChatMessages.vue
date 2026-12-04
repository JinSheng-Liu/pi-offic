<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ArrowDown,
  CircleAlert,
  ChevronDown,
  Check,
  ChevronRight,
  Copy,
} from '@lucide/vue'
import MarkdownIt from 'markdown-it'
import AgentActivityIndicator from './AgentActivityIndicator.vue'
import StudioBrand from './StudioBrand.vue'
import StudioMascot from './StudioMascot.vue'
import type { AgentActivity, ChatLine, ChatStep } from '../types'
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

function activityLabel(step: AgentActivity) {
  if (step.state === 'error') return `${step.label}失败`
  if (step.state === 'cancelled') return `${step.label}已中断`
  if (step.state !== 'running') return step.label
  if (step.kind === 'reasoning') return '正在分析排版方案'
  return `正在${step.label}`
}

function hasStepDetails(step: AgentActivity) {
  if (step.kind === 'reasoning') return false
  return Boolean(step.details?.length || step.input || step.output)
}

function activeActivityLabel(activities: AgentActivity[]) {
  const running = activities.filter(step => step.state === 'running').at(-1)
  return running ? activityLabel(running) : ''
}

function settledActivityCount(activities: AgentActivity[]) {
  return activities.filter(step => step.state !== 'running').length
}

function activityCountLabel(activities: AgentActivity[]) {
  const failed = activities.filter(step => step.state === 'error').length
  const interrupted = activities.filter(step => step.state === 'cancelled').length
  return `已结束 ${settledActivityCount(activities)}/${activities.length} 项` +
    (failed ? ` · ${failed} 项失败` : '') +
    (interrupted ? ` · ${interrupted} 项中断` : '')
}

function progressTitle(line: ChatLine, index: number) {
  if (isActiveTurn(index)) return '正在处理'
  return ['已暂停', '未完成', '部分完成'].includes(line.status ?? '') ? line.status : '处理完成'
}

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
  if (line.status === '校排已完成') return '排版完成'
  if (line.status === '模板已应用') return line.savedChanges ? '模板已应用，已保存' : '模板已应用'
  if (!['已暂停', '未完成', '部分完成'].includes(line.status || '')) return ''
  if (line.status === '部分完成' && !line.savedChanges) return '部分完成 · 无已保存的修改'
  return line.savedChanges ? `${line.status} · 修改已保存` : line.status
}


const resultAnnouncement = ref('')
watch(() => props.busy, (busy) => {
  resultAnnouncement.value = ''
  if (busy) return
  const line = props.lines.at(-1)
  if (line?.role !== 'assistant') return
  if (line.status === '未完成' && line.taskNote && line.taskNote !== line.text.trim()) return
  resultAnnouncement.value = resultLabel(line) || line.status || ''
})
function getStepStateText(state: string) {
  switch (state) {
    case 'complete':
      return '已完成'
    case 'alreadySatisfied':
      return '已符合'
    case 'unchanged':
      return '无改动'
    case 'queued':
      return '待执行'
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
    return [props.lines.length, last?.text, last?.status, last?.updates?.length,
      last?.activities?.map(step => `${step.state}:${step.detail || ''}`).join(','),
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
    <span class="visually-hidden" role="status">{{ resultAnnouncement }}</span>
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
      <span v-else class="empty-kicker">请先打开文档</span>
    </div>

    <!-- 对话流 -->
    <div v-else :key="`conversation-${threadKey}`" class="chat-thread">
      <div
        v-for="(line, index) in lines"
        :key="index"
        v-show="line.role === 'user' || isActiveTurn(index) || line.text || line.taskNote || line.activities?.length || line.updates?.length || resultLabel(line) || pendingSteps(line, index).length"
        class="turn-row"
        :class="[`is-${line.role}`, { 'is-active': isActiveTurn(index) }]"
      >
        <!-- 用户指令 -->
        <div v-if="line.role === 'user'" class="user-bubble-container">
          <div class="user-bubble">
            <p v-if="line.template" class="user-template">{{ line.template.sample ? '参考文档' : '模板' }} · {{ line.template.name }}</p>
            <p class="user-content">{{ userDisplayTexts[index] }}</p>
          </div>
        </div>

        <!-- 校排智能体回复 -->
        <div v-else class="agent-turn-container">
          <div class="agent-header">
            <div class="agent-brand">
              <StudioBrand :size="20" :excited="isActiveTurn(index)" />
              <span class="agent-name">文序</span>
            </div>
            <span v-if="!isActiveTurn(index) && resultLabel(line)" class="agent-end-badge"
              :class="{ 'is-warn': line.status === '未完成' || line.status === '部分完成' }">
              {{ resultLabel(line) }}
            </span>
          </div>

          <div v-for="(note, noteIndex) in line.updates" :key="noteIndex"
            class="studio-prose agent-narration" v-html="markdown.render(note)" />

          <!-- Agent 执行过程时间线 -->
          <details v-if="line.activities?.length" class="agent-progress" :open="isActiveTurn(index)">
            <summary class="agent-progress-heading">
              <strong>{{ progressTitle(line, index) }}</strong>
              <span class="agent-progress-count">
                {{ activityCountLabel(line.activities) }}
              </span>
              <ChevronDown class="agent-progress-chevron" :size="14" aria-hidden="true" />
              <span v-if="activeActivityLabel(line.activities)" class="agent-progress-current">
                {{ activeActivityLabel(line.activities) }}
              </span>
            </summary>
            <div class="agent-progress-track" aria-hidden="true">
              <div :style="{ width: `${settledActivityCount(line.activities) / line.activities.length * 100}%` }" />
            </div>
            <ol class="agent-progress-steps" aria-label="处理步骤" role="list">
              <li
                v-for="step in line.activities"
                :key="step.id"
                class="agent-progress-step"
                :data-state="step.state"
                :data-kind="step.kind"
                :data-category="step.category"
                :aria-current="step.state === 'running' ? 'step' : undefined"
              >
                <span class="agent-progress-icon" aria-hidden="true">
                  <Check v-if="step.state === 'complete'" :size="14" :stroke-width="3" />
                  <AgentActivityIndicator v-else-if="step.state === 'running'" :size="20" />
                  <CircleAlert v-else :size="15" />
                </span>

                <div class="agent-progress-body">
                  <details v-if="hasStepDetails(step)" class="agent-step-disclosure" :open="step.state === 'error'">
                    <summary class="agent-step-row">
                      <span class="agent-progress-action">{{ activityLabel(step) }}</span>
                      <span v-if="step.detail" class="agent-progress-context" :class="{ 'is-error': step.state === 'error' }">
                        {{ step.detail }}
                      </span>
                      <ChevronRight class="agent-step-chevron" :size="13" aria-hidden="true" />
                    </summary>

                    <div class="agent-step-panel">
                      <ul v-if="step.details?.length" class="agent-detail-list" role="list">
                        <li
                          v-for="(item, detailIndex) in step.details"
                          :key="detailIndex"
                          class="agent-detail-item"
                          :data-kind="item.kind"
                        >
                          <span v-if="item.label" class="agent-detail-label">{{ item.label }}</span>
                          <span class="agent-detail-text">{{ item.text }}</span>
                        </li>
                      </ul>
                      <p v-else-if="step.state === 'running'" class="agent-detail-pending">正在执行，等待返回结果…</p>

                      <details v-if="step.input || step.output" class="agent-raw-disclosure">
                        <summary class="agent-raw-trigger">
                          <span>查看原始数据</span>
                          <ChevronRight class="agent-raw-chevron" :size="11" aria-hidden="true" />
                        </summary>
                        <div class="agent-raw-body">
                          <div v-if="step.tag" class="agent-raw-meta">工具标识：<code>{{ step.tag }}</code></div>
                          <template v-if="step.input">
                            <span class="agent-raw-heading">请求参数</span>
                            <pre>{{ step.input }}</pre>
                          </template>
                          <template v-if="step.output">
                            <span class="agent-raw-heading">返回数据</span>
                            <pre>{{ step.output }}</pre>
                          </template>
                        </div>
                      </details>
                    </div>
                  </details>

                  <div v-else class="agent-step-row is-static">
                    <span class="agent-progress-action">{{ activityLabel(step) }}</span>
                    <span v-if="step.detail" class="agent-progress-context">{{ step.detail }}</span>
                  </div>
                </div>
              </li>
            </ol>
          </details>
          <p v-if="isActiveTurn(index) && !line.activities?.length && !line.text" class="agent-progress-waiting" role="status">正在连接文序…</p>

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
