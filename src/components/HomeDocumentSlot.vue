<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { FileText, LayoutTemplate, RefreshCw, Trash2, Upload } from '@lucide/vue'
import HomeDocumentPreview from './HomeDocumentPreview.vue'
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
    error?: string
  }>(),
  {
    variant: 'source',
  },
)

const emit = defineEmits<{ choose: [file: File]; remove: []; invalid: [] }>()
const input = ref<HTMLInputElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const id = useId()
const dragging = ref(false)
const fullNameOpen = ref(false)

const name = computed(() => props.file?.name || props.alternative?.name || '')
const isTemplateRef = computed(() => !props.file && Boolean(props.alternative))
const dropHint = computed(() => '松开以添加' + props.label)
const errorId = id + '-error'
const hintId = id + '-hint'
const describedBy = computed(() => [name.value ? '' : hintId, props.error ? errorId : ''].filter(Boolean).join(' ') || undefined)
watch(name, () => { fullNameOpen.value = false })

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

async function pick(event: Event) {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  field.value = ''
  if (!file || props.disabled) return
  emit('choose', file)
  await nextTick()
  trigger.value?.focus({ preventScroll: true })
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
    :class="{
      'is-dragging': dragging,
      'is-filled': Boolean(name),
      'has-error': Boolean(error),
    }"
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

    <div class="slot-panel">
      <div class="slot-head">
        <div class="slot-head-label">
          <span class="slot-title" aria-hidden="true">
            <LayoutTemplate v-if="variant === 'reference'" :size="22" />
            <FileText v-else :size="22" />
            {{ label }}
          </span>
          <small v-if="variant === 'reference'" class="slot-optional">可选</small>
        </div>
        <div v-if="$slots.action" class="slot-head-action">
          <slot name="action" />
        </div>
      </div>

      <button
        v-if="!name"
        ref="trigger"
        type="button"
        class="slot-drop-area"
        :aria-label="action"
        :aria-describedby="describedBy"
        @click="input?.click()"
      >
        <span class="slot-file-icon" aria-hidden="true">
          <Upload v-if="dragging || variant === 'source'" :size="21" />
          <LayoutTemplate v-else :size="21" />
        </span>
        <span class="slot-drop-copy">
          <strong>{{ dragging ? dropHint : action }}</strong>
          <span :id="hintId">{{ hint }}</span>
        </span>
      </button>

      <div v-else class="slot-document">
        <div class="slot-paper">
          <HomeDocumentPreview v-if="file" :file="file" />
          <div v-else-if="alternative" class="slot-template-paper" aria-hidden="true">
            <TemplatePaperPreview :rules="alternative.rules" thumbnail />
          </div>
        </div>
        <div class="home-file-copy">
          <button
            type="button"
            class="home-file-name"
            :class="{ 'is-expanded': fullNameOpen }"
            :aria-label="name"
            :aria-expanded="fullNameOpen"
            :title="name"
            @click="fullNameOpen = !fullNameOpen"
          ><span>{{ splitName.stem }}</span>{{ splitName.ext }}</button>
          <small class="slot-submeta">
            {{ dragging ? dropHint : isTemplateRef ? '规则预览 · 来自模板库' : 'DOCX · ' + size }}
          </small>
          <div class="slot-row-actions">
            <button
              ref="trigger"
              type="button"
              class="button button-quiet button-compact slot-pick-btn"
              :aria-describedby="describedBy"
              :aria-label="'更换' + label"
              @click="input?.click()"
            >
              <RefreshCw :size="16" aria-hidden="true" />
              更换
            </button>
            <button
              type="button"
              class="button button-quiet button-compact slot-remove-btn"
              :aria-label="'移除' + label"
              @click="remove"
            >
              <Trash2 :size="16" aria-hidden="true" />
              移除
            </button>
          </div>
        </div>
      </div>
      <p v-if="error" :id="errorId" class="slot-error" role="alert">{{ error }}</p>
    </div>
  </fieldset>
</template>

<style scoped>
.home-file-slot {
  --paper-width: min(100%, 196px);
  container-type: inline-size;
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
  display: flex;
  flex-direction: column;
}

.slot-panel,
.slot-document {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
}

.slot-panel {
  flex: 1;
  padding: 11px 12px 12px;
  border: 1px solid var(--studio-border-strong);
  border-radius: 12px;
}

.slot-head {
  min-height: 23px;
  inline-size: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
}

.slot-head-label {
  display: flex;
  align-items: center;
  gap: 5px;
}

.slot-head-action {
  margin-inline-start: auto;
}

@container (max-width: 280px) {
  .slot-head-label {
    flex-basis: 100%;
  }
}

.slot-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--studio-text);
  font-size: 14px;
  font-weight: 650;
  white-space: nowrap;
}

.slot-title > svg {
  width: 16px;
  height: 16px;
  color: var(--studio-accent);
  flex: none;
}

.slot-optional {
  color: var(--studio-muted);
  font-size: 11px;
}

.slot-drop-area,
.slot-paper {
  flex: none;
  width: var(--paper-width);
  aspect-ratio: 210 / 297;
  border-radius: 6px;
}

.slot-drop-area {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 10px;
  border: 1px dashed var(--studio-border-strong);
  background: transparent;
  cursor: pointer;
  transition: border-color 0.16s ease;
}

.slot-drop-area:hover:not(:disabled),
.is-dragging :is(.slot-drop-area, .slot-paper),
.has-error :is(.slot-drop-area, .slot-paper) {
  border-color: var(--studio-accent);
}

.slot-drop-area:disabled {
  cursor: not-allowed;
  opacity: 0.7;
}

.slot-drop-copy {
  display: grid;
  gap: 3px;
  color: var(--studio-text);
  font-size: 13px;
  text-align: center;
}

.slot-drop-copy > span {
  color: var(--studio-muted);
  font-size: 11px;
}

.slot-file-icon {
  color: var(--studio-accent);
}

.slot-document {
  width: 100%;
}

.slot-paper {
  overflow: hidden;
  background: white;
  border: 1px solid var(--studio-border-strong);
  box-shadow: 0 3px 9px rgba(30, 22, 18, 0.09);
}

.slot-template-paper {
  --thumb-scale: 0.22;
  max-width: 100%;
  width: 122px;
  height: 100%;
  margin-inline: auto;
}

.home-file-copy {
  min-width: 0;
  width: 100%;
  display: grid;
  gap: 3px;
  text-align: center;
}

.home-file-name {
  display: flex;
  justify-content: center;
  width: 100%;
  min-inline-size: 0;
  padding: 0 2px;
  border: 0;
  background: transparent;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
  color: var(--studio-text);
  text-align: center;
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

.slot-submeta {
  color: var(--studio-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.slot-row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 5px;
  margin-block-start: 4px;
}

.slot-pick-btn,
.slot-remove-btn {
  min-height: 32px;
  gap: 4px;
  padding: 0 8px;
  font-size: 12px;
}

.home-file-slot button:focus-visible {
  outline: 2px solid var(--studio-focus);
  outline-offset: 2px;
}

.slot-error {
  margin: 0;
  color: var(--studio-danger);
  font-size: 12px;
  line-height: 1.45;
  text-align: center;
  overflow-wrap: anywhere;
}

@media (max-width: 480px) {
  .home-file-slot {
    --paper-width: min(100%, 132px);
  }

  .slot-panel {
    padding-inline: 8px;
  }

  .slot-template-paper {
    --thumb-scale: 0.19;
    width: 105px;
  }
}
</style>
