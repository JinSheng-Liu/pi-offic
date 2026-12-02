<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight, CircleAlert, CircleCheck, Clock3 } from '@lucide/vue'
import AgentActivityIndicator from './AgentActivityIndicator.vue'
import type { ChatLine } from '../types'

const props = defineProps<{ line: ChatLine; active: boolean }>()
type Stage = { id: string; label: string; state: 'running' | 'waiting' | 'complete' | 'error' | 'pending'; detail?: string }

const processing = computed(() => props.active && !props.line.text.trim())
const steps = computed(() => props.line.steps ?? [])
const checks = computed(() => steps.value.filter(step => step.category === 'checklist' || step.id.startsWith('requirement-')))
const operations = computed(() => steps.value.filter(step => !checks.value.includes(step) && step.category !== 'save'))
const lastSave = computed(() => steps.value.filter(step => step.category === 'save').at(-1))
const verified = computed(() => checks.value.filter(step => step.state === 'complete' || step.state === 'addressed'))
const remaining = computed(() => checks.value.filter(step => !verified.value.includes(step) && step.state !== 'notApplicable'))

// 进度文字来自文档保存、操作和核验事件，每次只显示当前可见的进展。
const progressParagraphs = computed(() => {
  if (!processing.value) return []
  const running = operations.value.filter(step => step.state === 'running').at(-1)
  const save = lastSave.value
  const sentences: string[] = []

  if (save?.detail) sentences.push(`已保存到工作稿（${save.detail}）。`)
  else if (save || props.line.savedChanges) sentences.push('修改已保存到工作稿。')

  if (running && /[\u3400-\u9fff]/u.test(running.label)) {
    sentences.push(`${running.label.startsWith('正在') ? '' : '正在'}${running.label}。`)
  } else if (running) {
    sentences.push('正在处理文档。')
  } else if (remaining.value.some(step => step.state === 'running')) {
    sentences.push('正在核验当前稿的排版要求。')
  } else if (remaining.value.length) {
    const count = remaining.value.length
    sentences.push(verified.value.length ? `已核验 ${verified.value.length} 项排版要求，还有 ${count} 项待处理。` : `还有 ${count} 项排版要求待处理。`)
  } else if (verified.value.length) {
    sentences.push(`已有 ${verified.value.length} 项排版要求通过核验。`)
  } else if (props.line.status === '正在分析文稿') {
    sentences.push('正在分析文稿和你的要求。')
  } else if (props.line.status === '正在等待模型继续处理') {
    sentences.push('正在等待下一步响应。')
  } else if (!sentences.length) {
    sentences.push('已收到你的要求，正在准备处理。')
  }
  return sentences
})

const stages = computed(() => {
  const visible: Stage[] = []

  // 把多次工具调用归到一个阶段，只在详情里说明影响用户的异常。
  if (operations.value.length) {
    const running = processing.value && operations.value.some(step => step.state === 'running')
    const failures = [...new Set(operations.value.filter(step => step.state === 'error' || step.state === 'blocked').map(step => step.label))]
    const finished = operations.value.some(step => step.state === 'complete' || step.state === 'addressed')
    visible.push({ id: 'process', label: '处理文档',
      state: running ? 'running' : failures.length ? 'error' : finished ? 'complete' : 'pending',
      detail: failures.length ? `有操作未完成：${failures.join('、')}` : undefined })
  }
  if (lastSave.value || props.line.savedChanges) {
    visible.push({ id: 'save', label: '已保存修改', state: 'complete', detail: lastSave.value?.detail })
  }
  if (verified.value.length || remaining.value.length) {
    const running = processing.value && remaining.value.some(step => step.state === 'running')
    const waiting = processing.value && remaining.value.some(step => step.state === 'pending' || step.state === 'awaitingVerification')
    const proofs = verified.value.map(step => step.detail ? `${step.label}：${step.detail}` : step.label)
    if (remaining.value.length) proofs.push(`${remaining.value.length} 项尚未核验完成`)
    const state = running ? 'running' : waiting ? 'waiting' : remaining.value.length ? 'pending' : 'complete'
    visible.push({ id: 'verify', label: waiting && !running ? '等待核验' : '核对排版要求', state,
      detail: proofs.join('\n') })
  }
  return visible
})

// 默认跟随处理状态，用户展开或收起后保留其选择。
const manualOpen = ref<boolean>()
const expanded = computed(() => manualOpen.value ?? processing.value)
const hasIssue = computed(() => stages.value.some(stage => stage.state === 'error'))
const stateLabels = { running: '执行中', waiting: '等待中', complete: '已完成', error: '有操作未完成', pending: '待完成' }

function rememberDisclosure(event: Event) {
  const open = (event.currentTarget as HTMLDetailsElement).open
  if (open !== expanded.value) manualOpen.value = open
}
</script>

<template>
  <details v-if="stages.length" :open="expanded" class="agent-trace" @toggle="rememberDisclosure">
    <summary class="trace-line trace-trigger">
      <AgentActivityIndicator v-if="processing" :size="16" />
      <CircleAlert v-else-if="hasIssue" :size="15" class="trace-warning" aria-hidden="true" />
      <Clock3 v-else :size="15" aria-hidden="true" />
      <span>{{ processing ? '正在处理文档' : '处理过程' }}</span>
      <ChevronRight :size="13" class="trace-chevron" aria-hidden="true" />
    </summary>
    <div v-if="progressParagraphs.length && expanded" class="agent-progress-text" role="status">
      <p v-for="paragraph in progressParagraphs" :key="paragraph">{{ paragraph }}</p>
    </div>
    <ol class="trace-stages" aria-label="处理阶段" role="list">
      <li v-for="stage in stages" :key="stage.id" class="trace-stage" :data-state="stage.state">
        <component :is="stage.detail ? 'details' : 'div'" class="trace-stage-body">
          <component :is="stage.detail ? 'summary' : 'div'" class="trace-line trace-stage-trigger">
            <AgentActivityIndicator v-if="stage.state === 'running' || stage.state === 'waiting'" :size="14" />
            <CircleCheck v-else-if="stage.state === 'complete'" :size="14" aria-hidden="true" />
            <CircleAlert v-else-if="stage.state === 'error'" :size="14" class="trace-warning" aria-hidden="true" />
            <AgentActivityIndicator v-else :size="14" :spinning="false" />
            <span>{{ stage.label }}<span class="visually-hidden">，{{ stateLabels[stage.state] }}</span></span>
            <ChevronRight v-if="stage.detail" :size="12" class="trace-chevron" aria-hidden="true" />
          </component>
          <p v-if="stage.detail" class="trace-detail">{{ stage.detail }}</p>
        </component>
      </li>
    </ol>
  </details>
  <div v-else-if="processing" class="agent-trace trace-line">
    <AgentActivityIndicator :size="16" />
    <span>正在处理文档</span>
  </div>
  <div v-if="progressParagraphs.length && (!stages.length || !expanded)" class="agent-progress-text" role="status">
    <p v-for="paragraph in progressParagraphs" :key="paragraph">{{ paragraph }}</p>
  </div>
</template>

<style scoped>
.agent-progress-text {
  margin: 3px 0 4px 12px;
  padding: 1px 0 2px 15px;
  border-inline-start: 1px solid var(--studio-border-strong);
  color: var(--studio-muted);
  font-family: var(--font-sans);
  font-size: 0.875rem;
  font-weight: 400;
  line-height: 1.75;
  overflow-wrap: anywhere;
}

.agent-progress-text > p { margin: 0; }
.agent-progress-text > p + p { margin-block-start: 5px; }
.agent-progress-text + .trace-stages { padding-block-start: 3px; }

.agent-trace {
  --trace-indent: 24px;
  color: var(--studio-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}

.trace-line {
  display: flex;
  align-items: center;
  gap: 7px;
  min-block-size: 29px;
  inline-size: fit-content;
  max-inline-size: 100%;
  padding: 3px 5px;
  border-radius: 6px;
  overflow-wrap: anywhere;
}

.trace-line > :is(svg, :first-child) { flex: none; }
summary.trace-line { cursor: pointer; list-style: none; }
summary.trace-line::-webkit-details-marker { display: none; }
summary.trace-line:hover { background: var(--studio-subtle); color: var(--studio-text); }
summary.trace-line:focus-visible { outline-offset: -1px; }
.trace-chevron { transition: transform 0.16s ease; }
details[open] > summary .trace-chevron { transform: rotate(90deg); }

.trace-stages {
  list-style: none;
  margin: 0 0 1px 12px;
  padding: 0 0 0 10px;
  border-inline-start: 1px solid var(--studio-border);
}

.trace-stage[data-state='running'] { color: var(--studio-text); }
.trace-warning { color: var(--studio-danger); }
.trace-detail {
  margin: 1px 0 5px var(--trace-indent);
  color: var(--studio-muted);
  font-size: 0.75rem;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .trace-chevron { transition: none; }
}
</style>
