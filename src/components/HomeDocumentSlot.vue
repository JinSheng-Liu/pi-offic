<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { ArrowDown, ArrowUpRight, RefreshCw, X } from '@lucide/vue'
import HomeDocumentPreview, { type PreviewState } from './HomeDocumentPreview.vue'
import TemplatePaperPreview from './TemplatePaperPreview.vue'
import type { LayoutTemplate as Template } from '../layoutTemplates'

const props = withDefaults(
  defineProps<{
    label: string
    hint: string
    action: string
    variant?: 'source' | 'reference'
    file: File | null
    alternative?: Template | null
    disabled: boolean
    busy?: boolean
    error?: string
  }>(),
  {
    variant: 'source',
    busy: false,
  },
)

const emit = defineEmits<{
  choose: [file: File]
  remove: []
  invalid: []
  dragChange: [active: boolean]
}>()
const input = ref<HTMLInputElement | null>(null)
const trigger = ref<HTMLElement | null>(null)
const id = useId()
const dragging = ref(false)
const fullNameOpen = ref(false)
const animatingIn = ref(false)
const previewState = ref<'idle' | PreviewState>('idle')

const name = computed(() => props.file?.name || props.alternative?.name || '')
const isTemplateRef = computed(() => !props.file && Boolean(props.alternative))
const isLoadingPreview = computed(() => Boolean(props.file) && previewState.value === 'loading')
const isUploading = computed(() => Boolean(props.busy && name.value))
const isProcessing = computed(() => isUploading.value || isLoadingPreview.value)
const folderIndex = computed(() => (props.variant === 'source' ? '01' : '02'))
const errorId = id + '-error'
const hintId = id + '-hint'
const describedBy = computed(
  () => [name.value ? '' : hintId, props.error ? errorId : ''].filter(Boolean).join(' ') || undefined,
)

watch(dragging, (next) => {
  emit('dragChange', next)
})

watch(
  () => props.file,
  (next) => {
    previewState.value = next ? 'loading' : 'idle'
  },
  { immediate: true },
)

watch(
  [() => props.file, () => props.alternative?.id, name],
  ([nextFile, nextTpl, nextName], [prevFile, prevTpl, prevName]) => {
    fullNameOpen.value = false
    if (nextName && (nextFile !== prevFile || nextTpl !== prevTpl || nextName !== prevName)) {
      animatingIn.value = false
      void nextTick(() => {
        animatingIn.value = true
      })
    } else if (!nextName) {
      animatingIn.value = false
    }
  },
)

const splitName = computed(() => {
  const full = name.value
  const match = full.match(/^(.+)(\.[^.]{1,8})$/u)
  if (!match) return { stem: full, ext: '' }
  return { stem: match[1]!, ext: match[2]! }
})

const size = computed(() => {
  const bytes = props.file?.size ?? 0
  if (!bytes) return ''
  return bytes >= 1024 ** 2
    ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`
})

const formatTag = computed(() => (isTemplateRef.value ? 'TEMPLATE' : '.DOCX'))

async function pick(event: Event) {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  field.value = ''
  if (!file || props.disabled) return
  emit('choose', file)
  await nextTick()
  trigger.value?.focus({ preventScroll: true })
}

function openFilePicker() {
  if (props.disabled) return
  input.value?.click()
}

function onZoneClick(event: MouseEvent) {
  if ((event.target as HTMLElement | null)?.closest('button')) return
  openFilePicker()
}

function onZoneKeydown(event: KeyboardEvent) {
  if ((event.target as HTMLElement | null)?.closest('button')) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    openFilePicker()
  }
}

function dragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.dataTransfer.dropEffect = props.disabled ? 'none' : 'copy'
  dragging.value = !props.disabled
}

function dragLeave(event: DragEvent) {
  const next = event.relatedTarget
  if (!(next instanceof Node) || !(event.currentTarget as HTMLElement).contains(next)) {
    dragging.value = false
  }
}

function drop(event: DragEvent) {
  dragging.value = false
  if (props.disabled) return
  const files = event.dataTransfer?.files
  if (files?.length === 1) emit('choose', files[0]!)
  else if (files?.length) emit('invalid')
}

async function remove() {
  emit('remove')
  await nextTick()
  trigger.value?.focus({ preventScroll: true })
}
</script>

<template>
  <fieldset
    class="home-file-slot"
    :class="[
      `is-${variant}`,
      {
        'is-dragging': dragging,
        'has-file': Boolean(name),
        'is-loading': isProcessing,
        'has-error': Boolean(error),
        'is-disabled': disabled,
      },
    ]"
    :disabled="disabled"
    @dragenter.prevent.stop="dragOver"
    @dragover.prevent.stop="dragOver"
    @dragleave.stop="dragLeave"
    @drop.prevent.stop="drop"
  >
    <legend class="visually-hidden">{{ label }}</legend>
    <input
      ref="input"
      type="file"
      hidden
      :aria-label="label"
      :aria-invalid="error ? 'true' : undefined"
      :aria-describedby="error ? errorId : undefined"
      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      @change="pick"
    />

    <!-- 顶部栏：一体化标签页（含 16×16 精密反圆角） + 右侧辅助动作 -->
    <div class="folder-top-row">
      <div class="folder-tab" aria-hidden="true">
        <span class="folder-tab-index">{{ folderIndex }}</span>
        <span class="folder-tab-title">{{ label }}</span>
        <small v-if="variant === 'reference'" class="folder-tab-badge">可选</small>

        <svg
          class="tab-fillet"
          viewBox="0 0 16 16"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <path d="M0 0 L0 16 L16 16 A15.5 15.5 0 0 1 0.5 0 Z" class="tab-fillet-fill" />
          <path d="M0.5 0 A15.5 15.5 0 0 0 16 15.5" class="tab-fillet-stroke" stroke-width="1" />
        </svg>
      </div>

      <div v-if="$slots.action" class="folder-shoulder-action">
        <slot name="action" />
      </div>
    </div>

    <!-- 实体文件夹主体（点击、键盘回车、拖放均有效） -->
    <div
      ref="trigger"
      class="folder-backplate"
      :tabindex="disabled ? -1 : 0"
      role="button"
      :aria-label="name ? `更换${label}（当前：${name}）` : action"
      :aria-describedby="describedBy"
      @click="onZoneClick"
      @keydown="onZoneKeydown"
    >
      <!-- 上半部分：内腔与夹层纸张 -->
      <div class="folder-cavity" aria-hidden="true">
        <div class="sheet-back" />

        <div
          class="sheet-front"
          :class="{
            'is-loaded-sheet': Boolean(name),
            'sheet-animate-in': animatingIn && !dragging,
          }"
          @animationend="animatingIn = false"
        >
          <!-- 空态：极简留白 + A4 印记 -->
          <div v-if="!name" class="sheet-empty" :class="{ 'is-dimmed': dragging }">
            <span class="sheet-empty-bar" />
            <span class="sheet-empty-a4">A4</span>
          </div>

          <!-- 已装入态：全宽真实 A4 文档/模板首页顶部自然探出（拖拽悬浮时保活不重解析） -->
          <div v-else class="sheet-real-preview">
            <HomeDocumentPreview
              v-if="file"
              :file="file"
              @state-change="previewState = $event"
            />
            <div v-else-if="alternative" class="slot-template-paper">
              <TemplatePaperPreview :rules="alternative.rules" thumbnail />
            </div>
          </div>

          <!-- 拖拽悬浮覆盖层：居中在露出的纸面可见带内，严丝合缝不溢出 -->
          <div v-if="dragging" class="sheet-dragging">
            <span class="sheet-drag-badge">
              <ArrowDown :size="12" :stroke-width="2.4" />
            </span>
            <span>{{ name ? '释放以替换当前文档' : '释放以装入当前文件夹' }}</span>
          </div>
        </div>
      </div>

      <!-- 下半部分：严丝合缝的实体前袋 -->
      <div class="folder-pocket">
        <div class="pocket-hairline" :class="{ 'is-loading': isProcessing }" aria-hidden="true" />

        <div class="pocket-row">
          <!-- 左侧标题与状态说明 -->
          <div class="pocket-copy">
            <div v-if="name" class="pocket-status-row">
              <span v-if="isUploading" class="pocket-ready-pill is-loading" role="status">
                <progress class="studio-loading-spinner pocket-spinner" aria-label="正在上传文稿" />
                正在上传…
              </span>
              <span v-else-if="isLoadingPreview" class="pocket-ready-pill is-loading" role="status">
                <progress class="studio-loading-spinner pocket-spinner" aria-label="正在解析文档预览" />
                正在解析预览…
              </span>
              <span v-else-if="file && previewState === 'unavailable'" class="pocket-ready-pill is-muted">
                <span class="pocket-ready-dot" aria-hidden="true" />
                已装入
              </span>
              <span v-else class="pocket-ready-pill">
                <span class="pocket-ready-dot" aria-hidden="true" />
                已就绪
              </span>
              <span class="pocket-status-meta">
                {{ isTemplateRef ? '来自模板库' : size }}
              </span>
            </div>

            <button
              v-if="name"
              type="button"
              class="home-file-name"
              :class="{ 'is-expanded': fullNameOpen }"
              :aria-label="name"
              :aria-expanded="fullNameOpen"
              :title="name"
              @click.stop="fullNameOpen = !fullNameOpen"
            ><span>{{ splitName.stem }}</span>{{ splitName.ext }}</button>
            <strong v-else class="pocket-title">{{ action }}</strong>

            <p :id="hintId" class="pocket-subtitle">
              {{
                isUploading
                  ? '正在载入工作台，请稍候…'
                  : isLoadingPreview
                    ? '正在后台解析首页预览，可直接开始校排'
                    : name
                      ? '点击更换，或拖入新 DOCX 覆盖'
                      : hint
              }}
            </p>
          </div>

          <!-- 右侧精密动作方键 + 格式印记 -->
          <div class="pocket-actions-col">
            <span v-if="!name" class="action-key action-key-primary" aria-hidden="true">
              <ArrowUpRight :size="15" :stroke-width="2" />
            </span>

            <div v-else class="pocket-loaded-actions">
              <button
                type="button"
                class="action-key action-key-sm"
                :aria-label="'更换' + label"
                title="更换文档"
                @click.stop="openFilePicker"
              >
                <RefreshCw :size="13" :stroke-width="1.9" />
              </button>
              <button
                type="button"
                class="action-key action-key-sm is-remove"
                :aria-label="'移除' + label"
                title="移出文稿"
                @click.stop="remove"
              >
                <X :size="14" :stroke-width="1.9" />
              </button>
            </div>

            <span class="pocket-format-tag">{{ formatTag }}</span>
          </div>
        </div>
      </div>
    </div>

    <p v-if="error" :id="errorId" class="slot-error" role="alert">{{ error }}</p>
  </fieldset>
</template>

<style scoped>
/* ==========================================================================
   极简实体档案文件夹（纯净画廊白浅色令牌）
   ========================================================================== */
.home-file-slot {
  --ease-spring: cubic-bezier(0.22, 1, 0.36, 1);

  /* 01 待修改文档：纯净浅灰背板 + 哑光纯白实体前袋 */
  --folio-bg: #ebebf0;
  --folio-border: #dcdce2;
  --folio-inner-shadow: rgba(17, 17, 20, 0.055);

  --sheet-back-bg: #f6f6f8;
  --sheet-front-bg: #ffffff;
  --sheet-border: rgba(17, 17, 20, 0.085);

  --pocket-bg: #ffffff;
  --pocket-bg-bottom: #f9f9fb;
  --pocket-border: #e0e0e6;
  --pocket-highlight: rgba(255, 255, 255, 0.98);
  --pocket-divider: rgba(17, 17, 20, 0.065);

  --btn-bg: #ffffff;
  --btn-border: #dfdfe5;
  --btn-shadow: 0 1px 2px rgba(17, 17, 20, 0.05);

  --folder-index-fg: var(--studio-accent);
  --folder-shadow:
    0 1px 2px rgba(17, 17, 20, 0.035),
    0 8px 20px -8px rgba(17, 17, 20, 0.07),
    0 20px 40px -18px rgba(17, 17, 20, 0.06);
  --folder-shadow-hover:
    0 2px 4px rgba(17, 17, 20, 0.045),
    0 14px 28px -10px rgba(17, 17, 20, 0.1),
    0 26px 48px -18px rgba(17, 17, 20, 0.08);

  container-type: inline-size;
  position: relative;
  z-index: 1;
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
  display: flex;
  flex-direction: column;
  user-select: none;
}

.home-file-slot:has(.template-picker-popover),
.home-file-slot:focus-within {
  z-index: 40;
}

/* 02 排版模板：同系略轻半阶 */
.home-file-slot.is-reference {
  --folio-bg: #f1f1f5;
  --folio-border: #e3e3e8;
  --pocket-bg: #ffffff;
  --pocket-bg-bottom: #fbfbfc;
  --pocket-border: #e6e6eb;
  --folder-index-fg: var(--studio-muted);
  --folder-shadow:
    0 1px 2px rgba(17, 17, 20, 0.025),
    0 6px 16px -8px rgba(17, 17, 20, 0.05);
}

.home-file-slot.has-error {
  --folio-border: var(--studio-accent);
  --pocket-border: var(--studio-accent);
}

/* ==================== 1. 顶部标签页 + 16×16 精密反圆角 ==================== */
.folder-top-row {
  position: relative;
  z-index: 30;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px;
}

.folder-tab {
  position: relative;
  z-index: 10;
  height: 34px;
  margin-bottom: -1px;
  padding: 0 13px;
  background-color: var(--folio-bg);
  border: 1px solid var(--folio-border);
  border-bottom: 0;
  border-radius: 11px 11px 0 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  transition: background-color 0.25s ease, border-color 0.25s ease;
}

.folder-tab-index {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--folder-index-fg);
}

.home-file-slot.is-reference.has-file .folder-tab-index,
.home-file-slot.is-reference.is-dragging .folder-tab-index {
  color: var(--studio-accent);
}

.folder-tab-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.015em;
  color: var(--studio-text);
  white-space: nowrap;
}

.folder-tab-badge {
  font-size: 10.5px;
  font-weight: 450;
  color: var(--studio-muted);
  white-space: nowrap;
}

.tab-fillet {
  position: absolute;
  left: calc(100% - 1px);
  bottom: 0;
  width: 16px;
  height: 16px;
  pointer-events: none;
  display: block;
}

.tab-fillet-fill {
  fill: var(--folio-bg);
  transition: fill 0.25s ease;
}

.tab-fillet-stroke {
  stroke: var(--folio-border);
  transition: stroke 0.25s ease;
}

.folder-shoulder-action {
  margin-inline-start: auto;
  padding-bottom: 4px;
  display: inline-flex;
  align-items: center;
}

@container (max-width: 265px) {
  .folder-top-row {
    flex-wrap: wrap;
    row-gap: 4px;
  }

  .folder-shoulder-action {
    margin-inline-start: 0;
  }
}

/* ==================== 2. 背板与内腔 ==================== */
.folder-backplate {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  background-color: var(--folio-bg);
  border: 1px solid var(--folio-border);
  border-radius: 0 15px 17px 17px;
  box-shadow: var(--folder-shadow);
  cursor: pointer;
  transition:
    background-color 0.25s ease,
    border-color 0.25s ease,
    box-shadow 0.4s var(--ease-spring);
}

.home-file-slot.is-disabled .folder-backplate {
  cursor: not-allowed;
  opacity: 0.68;
}

.folder-backplate:focus-visible {
  outline: 2px solid var(--studio-focus);
  outline-offset: 2px;
}

.home-file-slot:not(.is-disabled):hover .folder-backplate {
  box-shadow: var(--folder-shadow-hover);
}

.home-file-slot.is-dragging .folder-tab,
.home-file-slot.is-dragging .folder-backplate {
  border-color: color-mix(in srgb, var(--studio-accent) 55%, var(--folio-border));
}

.home-file-slot.is-dragging .tab-fillet-stroke {
  stroke: color-mix(in srgb, var(--studio-accent) 55%, var(--folio-border));
}

.home-file-slot.is-dragging .sheet-front {
  border-color: var(--studio-accent);
  box-shadow: 0 10px 22px -6px rgba(184, 58, 46, 0.16);
}

.folder-cavity {
  position: relative;
  height: 80px;
  border-radius: 0 14px 0 0;
  background: linear-gradient(180deg, transparent 35%, var(--folio-inner-shadow) 100%);
  overflow: hidden;
  pointer-events: none;
  transition: height 0.32s var(--ease-spring);
}

.home-file-slot.has-file .folder-cavity {
  height: 118px;
}

/* ==================== 3. 夹层文档纸张 ==================== */
.sheet-back {
  position: absolute;
  left: 50%;
  top: 18px;
  bottom: -18px;
  width: 80%;
  border-radius: 8px 8px 0 0;
  background-color: var(--sheet-back-bg);
  border: 1px solid var(--sheet-border);
  transform: translateX(-50%) rotate(-1deg);
  transform-origin: bottom center;
}

.sheet-front {
  position: absolute;
  left: 50%;
  top: 12px;
  bottom: -22px;
  width: 86%;
  padding: 10px 13px;
  border-radius: 9px 9px 0 0;
  background-color: var(--sheet-front-bg);
  border: 1px solid var(--sheet-border);
  box-shadow:
    0 6px 16px -4px rgba(17, 17, 20, 0.08),
    0 1px 3px rgba(17, 17, 20, 0.04);
  transform: translateX(-50%) translateY(0);
  overflow: hidden;
}

.sheet-front.is-loaded-sheet {
  top: 10px;
  width: 88%;
  padding: 0;
  background-color: #ffffff;
  border-color: rgba(17, 17, 20, 0.12);
}

.sheet-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  opacity: 0.42;
  transition: opacity 0.18s ease;
}

.sheet-empty.is-dimmed {
  opacity: 0;
}

.sheet-empty-bar {
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background-color: var(--studio-muted);
}

.sheet-empty-a4 {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  color: var(--studio-muted);
}

.sheet-dragging {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 12px 18px;
  background: color-mix(in srgb, var(--sheet-front-bg) 92%, transparent);
  backdrop-filter: blur(2px);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--studio-accent);
}

.sheet-front.is-loaded-sheet .sheet-dragging {
  background: rgba(255, 255, 255, 0.9);
}

.sheet-drag-badge {
  width: 19px;
  height: 19px;
  border-radius: 50%;
  background: var(--studio-accent-soft);
  color: var(--studio-accent);
  display: inline-grid;
  place-items: center;
}

.sheet-real-preview {
  position: relative;
  width: 100%;
  aspect-ratio: 210 / 297;
  background: #ffffff;
  overflow: hidden;
}

.slot-template-paper {
  --thumb-scale: 0.52;
  width: 100%;
  height: 100%;
}

/* ==================== 4. 严丝合缝的实体前袋 ==================== */
.folder-pocket {
  position: relative;
  z-index: 20;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  margin: 0 -1px -1px -1px;
  padding: 13px 16px 15px;
  border-radius: 14px 14px 17px 17px;
  background: linear-gradient(180deg, var(--pocket-bg) 0%, var(--pocket-bg-bottom) 100%);
  border: 1px solid var(--pocket-border);
  box-shadow:
    0 -8px 18px -6px rgba(17, 17, 20, 0.07),
    0 -1px 3px rgba(17, 17, 20, 0.03),
    inset 0 1px 0 var(--pocket-highlight);
  transition: border-color 0.25s ease, box-shadow 0.35s ease, background 0.25s ease;
}

.home-file-slot.is-dragging .folder-pocket {
  border-color: var(--studio-accent);
  box-shadow:
    0 -10px 22px -6px rgba(184, 58, 46, 0.14),
    inset 0 1px 0 var(--pocket-highlight);
}

.pocket-hairline {
  position: relative;
  height: 1px;
  width: 100%;
  margin-bottom: 20px;
  background-color: var(--pocket-divider);
  overflow: hidden;
}

.pocket-hairline.is-loading {
  height: 1.5px;
  background-color: color-mix(in srgb, var(--studio-accent) 16%, transparent);
}

.pocket-hairline.is-loading::after {
  content: '';
  position: absolute;
  inset: 0 auto 0 0;
  width: 38%;
  border-radius: 999px;
  background: var(--studio-accent);
  transform: translateX(-100%);
}

@media (prefers-reduced-motion: no-preference) {
  .pocket-hairline.is-loading::after {
    animation: pocket-progress-sweep 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  }

  @keyframes pocket-progress-sweep {
    0% {
      transform: translateX(-110%);
    }
    100% {
      transform: translateX(280%);
    }
  }
}

.pocket-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
}

.pocket-copy {
  min-width: 0;
  flex: 1;
}

.pocket-status-row {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 4px;
}

.pocket-ready-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--studio-success);
}

.pocket-ready-pill.is-loading {
  color: var(--studio-accent);
}

.pocket-ready-pill.is-muted {
  color: var(--studio-muted);
}

.pocket-spinner {
  --size: 11px;
  --thickness: 1.7px;
}

.pocket-ready-dot {
  width: 5.5px;
  height: 5.5px;
  border-radius: 50%;
  background: currentColor;
}

.pocket-status-meta {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--studio-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pocket-title {
  display: block;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.25;
  color: var(--studio-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.home-file-name {
  display: flex;
  justify-content: flex-start;
  width: 100%;
  min-inline-size: 0;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.015em;
  line-height: 1.3;
  color: var(--studio-text);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.home-file-name > span {
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  min-inline-size: 0;
}

.home-file-name.is-expanded {
  display: block;
  white-space: normal;
  overflow-wrap: anywhere;
}

.home-file-name.is-expanded > span {
  overflow: visible;
}

.pocket-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.35;
  color: var(--studio-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ==================== 5. 精密动作方键 + 格式印记 ==================== */
.pocket-actions-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex-shrink: 0;
}

.pocket-loaded-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.action-key {
  background-color: var(--btn-bg);
  border: 1px solid var(--btn-border);
  box-shadow: var(--btn-shadow);
  color: var(--studio-text);
  display: inline-grid;
  place-items: center;
  transition:
    background-color 0.22s var(--ease-spring),
    border-color 0.22s var(--ease-spring),
    color 0.22s var(--ease-spring),
    box-shadow 0.22s var(--ease-spring);
}

.action-key-primary {
  width: 34px;
  height: 34px;
  border-radius: 10px;
}

.action-key-sm {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  padding: 0;
  cursor: pointer;
}

.action-key-sm:hover {
  border-color: var(--studio-border-strong);
}

.action-key-sm.is-remove:hover {
  color: var(--studio-accent);
  border-color: color-mix(in srgb, var(--studio-accent) 40%, transparent);
}

.home-file-slot:not(.is-disabled):hover .action-key-primary {
  background-color: var(--studio-text);
  border-color: var(--studio-text);
  color: var(--pocket-bg);
  box-shadow: 0 6px 14px -4px rgba(17, 17, 20, 0.2);
}

.home-file-slot.is-dragging .action-key-primary {
  background-color: var(--studio-accent);
  border-color: var(--studio-accent);
  color: #ffffff;
}

.pocket-format-tag {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--studio-muted);
  opacity: 0.75;
}

/* ==================== 6. 克制弹性微动效（compositor only） ==================== */
@media (prefers-reduced-motion: no-preference) {
  .home-file-slot,
  .sheet-back,
  .sheet-front,
  .action-key-primary svg,
  .action-key-sm {
    transition:
      transform 0.42s var(--ease-spring),
      box-shadow 0.42s var(--ease-spring),
      border-color 0.22s ease,
      background-color 0.22s ease,
      color 0.22s ease;
  }

  .home-file-slot:not(.is-disabled):not(:has(.template-picker-popover)):hover {
    transform: translateY(-2px);
  }

  .home-file-slot:not(.is-disabled):hover .sheet-front {
    transform: translateX(-50%) translateY(-5px);
    box-shadow:
      0 10px 22px -4px rgba(17, 17, 20, 0.11),
      0 2px 6px rgba(17, 17, 20, 0.05);
  }

  .home-file-slot:not(.is-disabled):hover .sheet-back {
    transform: translateX(-50%) translateY(-3px) rotate(-1.5deg);
  }

  .home-file-slot.is-dragging .sheet-front {
    transform: translateX(-50%) translateY(-6px);
  }

  .home-file-slot.is-dragging .sheet-back {
    transform: translateX(-50%) translateY(-4px) rotate(-1.8deg);
  }

  .home-file-slot:not(.is-disabled):hover .action-key-primary svg {
    transform: translate(1.5px, -1.5px);
  }

  .action-key-sm:hover {
    transform: translateY(-1px);
  }

  @keyframes sheetDropIn {
    0% {
      transform: translateX(-50%) translateY(-10px);
      opacity: 0.5;
    }
    65% {
      transform: translateX(-50%) translateY(2px);
      opacity: 1;
    }
    100% {
      transform: translateX(-50%) translateY(0);
      opacity: 1;
    }
  }

  .sheet-animate-in {
    animation: sheetDropIn 0.46s var(--ease-spring);
  }
}

.slot-error {
  margin: 7px 2px 0;
  color: var(--studio-danger);
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .folder-cavity {
    height: 66px;
  }

  .folder-pocket {
    padding: 12px 14px 14px;
  }

  .pocket-hairline {
    margin-bottom: 16px;
  }

  .pocket-title {
    font-size: 15px;
  }
}
</style>
