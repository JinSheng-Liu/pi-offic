<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  FileInput,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  X,
} from '@lucide/vue'
import TemplateRuleFields from './TemplateRuleFields.vue'
import TemplateStructureFields from './TemplateStructureFields.vue'
import TemplatePaperPreview from './TemplatePaperPreview.vue'
import WorkspaceDialog from './WorkspaceDialog.vue'
import { api } from '../lib/api'
import { isFontOnlyTemplateRule, structureRuleIds, templateRuleLabels, textRuleIds } from '../layoutTemplates'
import { mergeExtractedRules } from '../lib/template-rule-merge'
import { blankMargins, buildTemplateRules, makeGroups, millimeters } from '../lib/template-editor-rules'
import type {
  LayoutTemplate,
  PageTemplateRule,
  TemplateDraft,
  TemplateExtraction,
  TemplateRuleId,
  TemplateStructureRules,
  TextRuleId,
  TextTemplateRule,
} from '../layoutTemplates'
import {
  CORE_TEXT_ROLES,
  EXTRA_TEXT_ROLES,
  TEMPLATE_STARTER_PRESETS,
  summarizeTemplateHuman,
} from '../lib/template-presets'

const props = defineProps<{
  templates: LayoutTemplate[]
  loading?: boolean
  initialTemplateId?: string | null
  activeDocId?: string
  activeDocName?: string
  activeDocRevision?: number
  activeDocDirty?: boolean
  readActiveDoc?: () => Promise<ArrayBuffer | null | undefined>
}>()

const emit = defineEmits<{
  back: []
  saved: [template: LayoutTemplate]
  deleted: [id: string]
  apply: [template: LayoutTemplate]
}>()

const id = useId()
const view = ref<'gallery' | 'editor'>('gallery')
const mobileEditorTab = ref<'inspector' | 'preview'>('inspector')
const searchQuery = ref('')

type InspectorTarget = TemplateRuleId | 'automation'
const activeTarget = ref<InspectorTarget>('body')

const busy = ref(false)
const extracting = ref(false)
const error = ref('')
const notice = ref('')
const extractionDetails = ref<TemplateExtraction | null>(null)
const errorRef = ref<HTMLElement | null>(null)
const pageRootRef = ref<HTMLElement | null>(null)
const nameRef = ref<HTMLInputElement | null>(null)
const sampleInputRef = ref<HTMLInputElement | null>(null)

const editingId = ref<string | null>(null)
const editingVersion = ref<number>()
const confirmDelete = ref(false)
const galleryDeleteId = ref<string | null>(null)
const savedSnapshot = ref('')
const frontMatterSource = ref<string>()
const pendingLeaveToGallery = ref(false)
const pendingOpenTemplateId = ref<string | null>(null)
let editorGeneration = 0

const name = ref('')
const width = ref<number | ''>('')
const height = ref<number | ''>('')
const margins = ref<Record<'top' | 'right' | 'bottom' | 'left' | 'gutter', number | ''>>(blankMargins())
const groups = ref<Record<TextRuleId, TextTemplateRule>>(makeGroups())
const structure = ref<TemplateStructureRules>({})
const originalPageRule = ref<PageTemplateRule>()

const filteredTemplates = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return props.templates
  return props.templates.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      summarizeTemplateHuman(item).toLowerCase().includes(q),
  )
})

const editingTemplate = computed(() =>
  editingId.value ? props.templates.find((item) => item.id === editingId.value) || null : null,
)

const liveRules = computed(() => buildTemplateRules({
  width: width.value,
  height: height.value,
  margins: margins.value,
  groups: groups.value,
  structure: structure.value,
  originalPageRule: originalPageRule.value,
}))

const configuredCount = computed(() => Object.keys(liveRules.value).length)

const hasAutomationConfigured = computed(() =>
  Boolean(
    liveRules.value.numbering ||
      liveRules.value.toc ||
      liveRules.value.pageNumbers ||
      liveRules.value.tableLayout ||
      liveRules.value.furniture,
  ),
)

const isTextTarget = computed(() =>
  textRuleIds.includes(activeTarget.value as TextRuleId),
)

function serializeEditorState() {
  return JSON.stringify({
    name: name.value.trim(),
    rules: liveRules.value,
    frontMatterSource:frontMatterSource.value,
  })
}

const isEditorDirty = computed(
  () => view.value === 'editor' && serializeEditorState() !== savedSnapshot.value,
)

function loadDraftIntoEditor(
  draft: TemplateDraft | null,
  existingId: string | null = null,
  version?: number,
  options?: { markDirty?: boolean; preserveSnapshot?: boolean },
) {
  editorGeneration++
  extractionDetails.value = null
  error.value = ''
  notice.value = ''
  confirmDelete.value = false
  pendingLeaveToGallery.value = false
  editingId.value = existingId
  editingVersion.value = version
  frontMatterSource.value = draft?.frontMatterSource
  name.value = draft?.name || ''
  originalPageRule.value = draft?.rules.page
  groups.value = makeGroups(draft?.rules)
  width.value = millimeters(draft?.rules.page?.page?.widthTwips)
  height.value = millimeters(draft?.rules.page?.page?.heightTwips)
  margins.value = blankMargins()
  for (const key of ['top', 'right', 'bottom', 'left', 'gutter'] as const) {
    margins.value[key] = millimeters(draft?.rules.page?.margins?.[key])
  }
  structure.value = {
    ...(draft?.rules.numbering ? { numbering: { ...draft.rules.numbering } } : {}),
    ...(draft?.rules.toc ? { toc: { ...draft.rules.toc } } : {}),
    ...(draft?.rules.pageNumbers ? { pageNumbers: { ...draft.rules.pageNumbers } } : {}),
    ...(draft?.rules.tableLayout ? { tableLayout: { ...draft.rules.tableLayout } } : {}),
    ...(draft?.rules.furniture ? { furniture: { ...draft.rules.furniture } } : {}),
  }
  if (!options?.preserveSnapshot) {
    activeTarget.value = 'body'
    savedSnapshot.value = options?.markDirty ? '' : serializeEditorState()
  }
  view.value = 'editor'
}

function openTemplateById(targetId: string | null) {
  if (!targetId) {
    pendingOpenTemplateId.value = null
    requestGallery()
    return
  }
  const found = props.templates.find((item) => item.id === targetId)
  if (found) {
    pendingOpenTemplateId.value = null
    if (
      view.value === 'editor' &&
      editingId.value === found.id &&
      (isEditorDirty.value || editingVersion.value === found.version)
    ) {
      return
    }
    loadDraftIntoEditor(found, found.id, found.version)
    return
  }
  pendingOpenTemplateId.value = targetId
}

function requestGallery() {
  galleryDeleteId.value = null
  confirmDelete.value = false
  if (view.value !== 'editor') {
    error.value = ''
    return
  }
  if (isEditorDirty.value) {
    pendingLeaveToGallery.value = true
    return
  }
  leaveToGalleryDiscard()
}

function leaveToGalleryDiscard() {
  editorGeneration++
  extractionDetails.value = null
  pendingLeaveToGallery.value = false
  confirmDelete.value = false
  error.value = ''
  notice.value = ''
  view.value = 'gallery'
}

async function saveAndReturnToGallery() {
  const ok = await save()
  if (ok) leaveToGalleryDiscard()
}

watch(
  [() => props.initialTemplateId, () => props.templates],
  ([targetId, list]) => {
    const wanted = pendingOpenTemplateId.value ?? targetId
    if (wanted) {
      const found = list.find((item) => item.id === wanted)
      if (found) {
        pendingOpenTemplateId.value = null
        if (view.value === 'editor' && editingId.value === found.id) return
        loadDraftIntoEditor(found, found.id, found.version)
      }
    }
  },
  { immediate: true },
)

function onPageKeydown(event: KeyboardEvent) {
  if (!pageRootRef.value?.offsetParent) return
  if (event.key === 'Escape') {
    if (pendingLeaveToGallery.value) return // The native dialog handles Escape.
    if (confirmDelete.value) {
      confirmDelete.value = false
      return
    }
    if (galleryDeleteId.value) {
      galleryDeleteId.value = null
    }
  }
}

onMounted(() => {
  document.addEventListener('keydown', onPageKeydown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onPageKeydown)
})

async function openNewBlank() {
  loadDraftIntoEditor(null, null)
  await nextTick()
  nameRef.value?.focus()
}

async function openStarterPreset(draft: TemplateDraft) {
  const copy = structuredClone(draft)
  for (const id of textRuleIds) {
    const rule = copy.rules[id]
    if (rule && (rule.font?.bold !== undefined || rule.font?.italic !== undefined)) rule.preserveInlineEmphasis = true
  }
  loadDraftIntoEditor(copy, null, undefined, { markDirty: true })
  await nextTick()
  nameRef.value?.focus()
}

function openExisting(template: LayoutTemplate) {
  loadDraftIntoEditor(template, template.id, template.version)
}

async function duplicateTemplate(template: LayoutTemplate) {
  loadDraftIntoEditor(
    {
      name: `${template.name} 副本`.slice(0, 80),
      rules: structuredClone(template.rules),
      frontMatterSource:template.frontMatterSource,
    },
    null,
    undefined,
    { markDirty: true },
  )
  await nextTick()
  nameRef.value?.focus()
}

function handlePreviewSelect(target: InspectorTarget) {
  activeTarget.value = target
  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
    mobileEditorTab.value = 'inspector'
  }
}

function clearCurrentTarget() {
  if (activeTarget.value === 'page') {
    width.value = ''
    height.value = ''
    margins.value = blankMargins()
  } else if (activeTarget.value === 'automation') {
    structure.value = {}
  } else if (isTextTarget.value) {
    groups.value[activeTarget.value as TextRuleId] = { font: {}, paragraph: {} }
  }
  notice.value = ''
}

function setPaper(preset: 'portrait' | 'landscape') {
  width.value = preset === 'portrait' ? 210 : 297
  height.value = preset === 'portrait' ? 297 : 210
}

function setMarginPreset(preset: 'standard' | 'narrow' | 'official') {
  if (preset === 'standard') {
    margins.value = { ...margins.value, top: 25.4, bottom: 25.4, left: 31.7, right: 31.7 }
  } else if (preset === 'narrow') {
    margins.value = { ...margins.value, top: 20, bottom: 20, left: 22, right: 22 }
  } else {
    margins.value = { ...margins.value, top: 37, bottom: 35, left: 28, right: 26 }
  }
}

async function reportError(cause: unknown, fallback: string) {
  let msg = cause instanceof Error ? cause.message : fallback
  if (msg.includes('/api/templates/extract') && msg.includes('模板或任务 ID 无效')) {
    msg = '服务需要更新，暂不能提取模板。'
  }
  error.value = msg
  notice.value = ''
  if (pendingLeaveToGallery.value) return
  await nextTick()
  errorRef.value?.focus()
}

const docxContentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

async function extractTemplate(request: (endpoint: string) => Promise<TemplateExtraction>) {
  if (extracting.value || busy.value) return
  const intoEditor = view.value === 'editor'
  const generation = editorGeneration
  extracting.value = true
  extractionDetails.value = null
  error.value = ''
  notice.value = ''
  try {
    const result = await request('/api/templates/extract-draft')
    if (generation !== editorGeneration) return
    if (intoEditor) {
      loadDraftIntoEditor({
        name: name.value.trim() ? name.value : result.name,
        rules: mergeExtractedRules(liveRules.value, result.rules),
        frontMatterSource:result.frontMatterSource ?? frontMatterSource.value,
      }, editingId.value, editingVersion.value, { preserveSnapshot: true })
    } else loadDraftIntoEditor(result,null,undefined,{markDirty:true})
    extractionDetails.value = result
  } catch (cause) {
    if (generation === editorGeneration) await reportError(cause, '模板提取失败')
  } finally {
    extracting.value = false
  }
}

function extractFromBytes(endpoint: string, bytes: ArrayBuffer, name: string) {
  return api<TemplateExtraction>(`${endpoint}?name=${encodeURIComponent(name)}`, {
    method: 'POST', headers: { 'content-type': docxContentType }, body: bytes,
  })
}

async function extractFromCurrentDoc() {
  const { activeDocId, activeDocName, activeDocRevision, activeDocDirty } = props
  if (!activeDocId) return
  await extractTemplate(async (endpoint) => {
    if (activeDocDirty) {
      const bytes = await props.readActiveDoc?.()
      if (!bytes || props.activeDocId !== activeDocId) throw new Error('无法读取当前文稿，请返回文稿后重试。')
      return extractFromBytes(endpoint, bytes, activeDocName || '当前文稿')
    }
    return api<TemplateExtraction>(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ documentId: activeDocId, revision: activeDocRevision }),
    })
  })
}

async function extractSampleFile(file: File) {
  if (extracting.value || busy.value || pendingLeaveToGallery.value) return
  if (!/\.docx$/i.test(file.name) || file.size > 20 * 1024 * 1024 || file.size === 0) {
    await reportError(new Error('请选择非空且不超过 20 MB 的 DOCX 样板文档'), '样板文件格式不支持')
    return
  }
  await extractTemplate(async (endpoint) => extractFromBytes(endpoint, await file.arrayBuffer(), file.name))
}

async function onSampleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await extractSampleFile(file)
}

async function save(): Promise<boolean> {
  if (busy.value || extracting.value) return false
  if (!name.value.trim()) {
    await reportError(new Error('请先在顶部为这份模板起一个名字。'), '请填写模板名称')
    nameRef.value?.focus()
    return false
  }
  if ((width.value !== '' && height.value === '') || (width.value === '' && height.value !== '')) {
    await reportError(new Error('请同时填写纸张宽度和高度。'), '纸张尺寸不完整')
    return false
  }
  if (!Object.keys(liveRules.value).length) {
    await reportError(new Error('请至少配置一项排版规则后再保存。'), '未配置规则')
    return false
  }
  error.value = ''
  notice.value = ''
  busy.value = true
  try {
    const currentId = editingId.value
    const saved = await api<LayoutTemplate>(
      currentId ? `/api/templates/${currentId}` : '/api/templates',
      {
        method: currentId ? 'PUT' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: name.value.trim(),
          rules: liveRules.value,
          frontMatterSource:frontMatterSource.value,
          version: editingVersion.value,
        }),
      },
    )
    editingId.value = saved.id
    editingVersion.value = saved.version
    confirmDelete.value = false
    pendingLeaveToGallery.value = false
    extractionDetails.value = null
    savedSnapshot.value = serializeEditorState()
    emit('saved', saved)
    notice.value = `已保存「${saved.name}」`
    return true
  } catch (cause) {
    await reportError(cause, '模板保存失败')
    return false
  } finally {
    busy.value = false
  }
}

function saveCurrent() {
  if (view.value === 'editor' && !busy.value && !pendingLeaveToGallery.value) {
    void save()
  }
}

defineExpose({
  requestGallery,
  openTemplateById,
  extractSampleFile,
  saveCurrent,
  isEditorDirty,
})

async function removeTemplate(template: LayoutTemplate) {
  busy.value = true
  error.value = ''
  try {
    const version = editingId.value === template.id ? editingVersion.value : template.version
    await api(`/api/templates/${template.id}?version=${version}`, { method: 'DELETE' })
    emit('deleted', template.id)
    confirmDelete.value = false
    galleryDeleteId.value = null
    if (editingId.value === template.id) {
      editorGeneration++
      editingId.value = null
      editingVersion.value = undefined
      pendingLeaveToGallery.value = false
      extractionDetails.value = null
      view.value = 'gallery'
    }
  } catch (cause) {
    await reportError(cause, '模板删除失败')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section ref="pageRootRef" class="templates-page" :aria-labelledby="`${id}-title`">
    <input
      ref="sampleInputRef"
      class="visually-hidden"
      type="file"
      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      @change="onSampleFileChange"
    />

    <!-- ==================== 第一层：模板画廊总览页 ==================== -->
    <template v-if="view === 'gallery'">
      <div class="gallery-scroll">
        <div class="gallery-content">
          <div v-if="activeDocName" class="gallery-back-row">
            <button
              class="button button-quiet button-compact"
              type="button"
              @click="emit('back')"
            >
              <ArrowLeft :size="14" />
              <span>返回文稿</span>
            </button>
          </div>

          <header class="gallery-head">
            <div class="gallery-title-block">
              <div class="section-title-group">
                <h1 :id="`${id}-title`" class="home-title">排版模板</h1>
                <span class="section-count-badge">{{ templates.length }}</span>
              </div>
            </div>

            <div class="gallery-head-actions">
              <button
                v-if="activeDocId"
                class="button button-quiet"
                type="button"
                :disabled="extracting"
                @click="extractFromCurrentDoc"
              >
                <LoaderCircle v-if="extracting" :size="14" class="spin" />
                <FileInput v-else :size="14" />
                <span>从当前文档提取</span>
              </button>
              <button
                class="button button-quiet"
                type="button"
                :disabled="extracting"
                @click="sampleInputRef?.click()"
              >
                <LoaderCircle v-if="extracting" :size="14" class="spin" />
                <FileInput v-else :size="14" />
                <span>从 DOCX 提取模板</span>
              </button>
              <button class="button button-primary" type="button" @click="openNewBlank">
                <Plus :size="15" />
                <span>新建模板</span>
              </button>
            </div>
          </header>

          <p v-if="extracting" class="template-feedback" role="status">正在提取样板规则…</p>

          <p v-if="error" ref="errorRef" class="template-feedback is-error" role="alert" tabindex="-1">
            {{ error }}
          </p>

          <!-- 快速起步预设区（带真实微缩纸页样张预览） -->
          <section class="starter-section" aria-label="预设起步">
            <div class="section-subhead">
              <span class="starter-label">预设起步</span>
            </div>

            <div class="starter-pills">
              <button
                v-for="preset in TEMPLATE_STARTER_PRESETS"
                :key="preset.id"
                type="button"
                class="starter-card"
                @click="openStarterPreset(preset.draft)"
              >
                <div class="starter-card-thumb" aria-hidden="true">
                  <div class="starter-paper-mini">
                    <TemplatePaperPreview :rules="preset.draft.rules" thumbnail />
                  </div>
                </div>
                <div class="starter-card-copy">
                  <div class="starter-card-top">
                    <strong>{{ preset.label }}</strong>
                    <ArrowRight :size="13" class="starter-card-arrow" aria-hidden="true" />
                  </div>
                  <span>{{ preset.badge }}</span>
                </div>
              </button>
            </div>
          </section>

          <!-- 我的模板区：有数据时展示对齐搜索与卡片网格；空态展示居中均衡引导卡 -->
          <section class="saved-templates-section" aria-label="已保存模板">
            <div v-if="templates.length" class="saved-section-bar">
              <div class="section-title-group">
                <h2 class="saved-section-title">我的模板</h2>
                <span class="section-count-badge">{{ filteredTemplates.length }}</span>
              </div>

              <label class="search-pill is-compact gallery-inline-search">
                <Search :size="14" />
                <input
                  v-model="searchQuery"
                  type="search"
                  placeholder="筛选已保存模板…"
                  aria-label="搜索排版模板"
                />
              </label>
            </div>

            <div v-if="loading && !templates.length" class="gallery-empty" role="status">
              正在读取已保存模板…
            </div>

            <div v-else-if="!templates.length" class="templates-empty-card">
              <div class="templates-empty-copy">
                <strong>暂无自定义模板</strong>
              </div>
            </div>

            <div v-else-if="searchQuery.trim() && !filteredTemplates.length" class="home-search-empty" role="status">
              <span>未找到包含“{{ searchQuery.trim() }}”的模板</span>
              <button class="button button-text" type="button" @click="searchQuery = ''">清空搜索</button>
            </div>

            <div v-else class="board-grid">
              <article v-for="tpl in filteredTemplates" :key="tpl.id" class="board-card tpl-card">
                <button class="board-card-main" type="button" @click="openExisting(tpl)">
                  <div class="doc-cover-tray" aria-hidden="true">
                    <div class="paper-sheet tpl-thumb-sheet">
                      <TemplatePaperPreview :rules="tpl.rules" thumbnail />
                    </div>
                  </div>
                  <div class="board-meta">
                    <span class="board-name" :title="tpl.name">{{ tpl.name }}</span>
                    <span class="board-sub">{{ summarizeTemplateHuman(tpl) }}</span>
                  </div>
                </button>

                <div class="tpl-card-tools">
                  <button
                    class="tpl-card-icon-btn"
                    type="button"
                    title="复制一份并编辑"
                    aria-label="复制模板"
                    @click.stop="duplicateTemplate(tpl)"
                  >
                    <Copy :size="13" />
                  </button>
                  <button
                    class="tpl-card-icon-btn is-danger"
                    type="button"
                    title="删除模板"
                    aria-label="删除模板"
                    @click.stop="galleryDeleteId = tpl.id"
                  >
                    <Trash2 :size="13" />
                  </button>
                </div>

                <!-- 卡片内轻量删除确认 -->
                <div v-if="galleryDeleteId === tpl.id" class="tpl-card-confirm" @click.stop>
                  <span>删除「{{ tpl.name }}」？</span>
                  <div>
                    <button class="button button-quiet button-compact" type="button" :disabled="busy" @click="galleryDeleteId = null">取消</button>
                    <button class="button button-primary button-compact" type="button" :disabled="busy" @click="removeTemplate(tpl)">删除</button>
                  </div>
                </div>
              </article>

            </div>
          </section>
        </div>
      </div>
    </template>

    <!-- ==================== 第二层：单模板所见即所得可视化编辑器 ==================== -->
    <template v-else>
      <header class="editor-topbar">
        <div class="editor-topbar-left">
          <button
            class="button button-text doc-back-btn"
            type="button"
            @click="requestGallery"
          >
            <ArrowLeft :size="15" />
            <span>模板库</span>
          </button>

          <span class="topbar-sep" aria-hidden="true">/</span>

          <div class="editor-name-wrap">
            <label class="visually-hidden" :for="`${id}-tpl-name`">模板名称</label>
            <input
              :id="`${id}-tpl-name`"
              ref="nameRef"
              v-model="name"
              class="topbar-name-input"
              maxlength="80"
              placeholder="输入模板名称"
              @input="error = ''; notice = ''; pendingLeaveToGallery = false"
            />
            <span v-if="!editingVersion" class="doc-rev-slot">新建</span>
            <span v-if="isEditorDirty" class="doc-dirty-dot" title="有未保存的模板修改" />
          </div>
        </div>

        <div class="editor-topbar-right">
          <button
            v-if="activeDocId"
            class="button button-quiet button-compact"
            type="button"
            :disabled="extracting || busy"
            title="从当前正在编辑的文档自动读取格式"
            @click="extractFromCurrentDoc"
          >
            <FileInput :size="13" />
            <span>从当前文档提取</span>
          </button>
          <button
            class="button button-quiet button-compact"
            type="button"
            :disabled="extracting || busy"
            title="选择一份排好版的 .docx 样本自动提取格式"
            @click="sampleInputRef?.click()"
          >
            <LoaderCircle v-if="extracting" :size="13" class="spin" />
            <FileInput v-else :size="13" />
            <span>从样板提取</span>
          </button>

          <button
            class="button button-primary button-compact"
            type="button"
            :disabled="busy || extracting"
            @click="save()"
          >
            <LoaderCircle v-if="busy" :size="13" class="spin" />
            <span>{{ busy ? '保存中…' : '保存模板' }}</span>
          </button>
        </div>
      </header>

      <WorkspaceDialog v-model:open="pendingLeaveToGallery" :labelled-by="`${id}-leave-title`" :busy="busy">
        <div class="settings-dialog">
          <header class="settings-header">
            <h2 :id="`${id}-leave-title`">返回前保存模板？</h2>
          </header>
          <p v-if="error" class="error-note" role="alert">{{ error }}</p>
          <div class="settings-actions">
            <button class="button button-quiet" type="button" autofocus :disabled="busy" @click="pendingLeaveToGallery = false">
              继续编辑
            </button>
            <button class="button button-quiet" type="button" :disabled="busy" @click="leaveToGalleryDiscard">
              放弃修改
            </button>
            <button class="button button-primary" type="button" :disabled="busy || extracting" @click="saveAndReturnToGallery">
              {{ busy ? '保存中…' : '保存并返回' }}
            </button>
          </div>
        </div>
      </WorkspaceDialog>

      <div v-if="error && !pendingLeaveToGallery" ref="errorRef" class="editor-banner is-error" role="alert" tabindex="-1">
        {{ error }}
      </div>
      <div v-else-if="notice" class="editor-banner is-success" role="status">
        <Check :size="13" />
        <span>{{ notice }}</span>
      </div>
      <div v-if="extracting || (extractionDetails && !error)" class="editor-extraction-wrap">
        <div class="extraction-notice is-compact" role="status">
          <div class="extraction-notice-head">
            <div class="extraction-notice-title">
              <span class="extraction-status-icon" :class="{ 'is-loading': extracting }">
                <LoaderCircle v-if="extracting" :size="14" class="spin" />
                <Check v-else :size="14" />
              </span>
              <span v-if="extracting">正在提取样板规则…</span>
              <span v-else-if="extractionDetails">已填入，待保存</span>
            </div>
            <div v-if="!extracting && extractionDetails" class="extraction-notice-actions">
              <button
                class="icon-button-compact"
                type="button"
                aria-label="关闭提取提示"
                title="关闭提示"
                @click="extractionDetails = null"
              >
                <X :size="14" />
              </button>
            </div>
          </div>
          <details v-if="!extracting && extractionDetails" class="extraction-disclosure">
            <summary>
              <ChevronRight :size="13" class="disclosure-chevron" aria-hidden="true" />
              <span>提取详情（{{ Object.keys(extractionDetails.rules).length }} 项规则{{ extractionDetails.issues?.length ? ` · ${extractionDetails.issues.length} 条说明` : '' }}）</span>
            </summary>
            <div class="extraction-disclosure-body">
              <div class="extraction-rule-chips">
                <span
                  v-for="ruleKey in Object.keys(extractionDetails.rules)"
                  :key="ruleKey"
                  class="extraction-rule-chip"
                >
                  {{ templateRuleLabels[ruleKey as TemplateRuleId] }}
                </span>
              </div>
              <ul v-if="extractionDetails.issues?.length" class="extraction-issue-list">
                <li v-for="item in extractionDetails.issues" :key="item.target">
                  <strong>{{ item.target }}：</strong>{{ item.reason }}
                </li>
              </ul>
            </div>
          </details>
        </div>
      </div>

      <!-- 移动端预览 / 样式切换条（仅 <= 768px 显示） -->
      <div class="mobile-tpl-tabs" role="tablist" aria-label="切换模板设置与样张预览">
        <button
          type="button"
          role="tab"
          :aria-selected="mobileEditorTab === 'inspector'"
          :class="{ 'is-active': mobileEditorTab === 'inspector' }"
          @click="mobileEditorTab = 'inspector'"
        >
          样式设置
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mobileEditorTab === 'preview'"
          :class="{ 'is-active': mobileEditorTab === 'preview' }"
          @click="mobileEditorTab = 'preview'"
        >
          A4 实时预览
        </button>
      </div>

      <!-- 主画布（左侧实时 A4 样张直点编辑 + 右侧 Word 风格检查器） -->
      <div class="visual-editor-grid" :class="`mobile-tab-${mobileEditorTab}`">
        <div class="preview-canvas">
          <TemplatePaperPreview
            :rules="liveRules"
            :selected="activeTarget"
            interactive
            @select="handlePreviewSelect"
          />
        </div>

        <aside class="inspector-pane" aria-label="样式属性检查器">
          <!-- 1. 全部角色与版式规则常驻展开，一目了然 -->
          <div class="inspector-nav">
            <div class="inspector-nav-row">
              <button
                type="button"
                class="nav-pill"
                :class="{ 'is-active': activeTarget === 'page', 'is-set': Boolean(liveRules.page) }"
                @click="activeTarget = 'page'"
              >
                <span v-if="Boolean(liveRules.page)" class="nav-dot" />
                <span>页面</span>
              </button>
              <button
                v-for="role in CORE_TEXT_ROLES"
                :key="role"
                type="button"
                class="nav-pill"
                :class="{ 'is-active': activeTarget === role, 'is-set': Boolean(liveRules[role]) }"
                @click="activeTarget = role"
              >
                <span v-if="Boolean(liveRules[role])" class="nav-dot" />
                <span>{{ role === 'title' ? '主标题' : role === 'body' ? '正文' : role === 'heading1' ? '一标' : role === 'heading2' ? '二标' : '三标' }}</span>
              </button>
            </div>

            <div class="extra-role-pills">
              <button
                v-for="role in EXTRA_TEXT_ROLES"
                :key="role"
                type="button"
                class="nav-pill is-small"
                :class="{ 'is-active': activeTarget === role, 'is-set': Boolean(liveRules[role]) }"
                @click="activeTarget = role"
              >
                <span v-if="Boolean(liveRules[role])" class="nav-dot" />
                <span>{{ templateRuleLabels[role] }}</span>
              </button>
              <button
                type="button"
                class="nav-pill is-small"
                :class="{ 'is-active': activeTarget === 'automation', 'is-set': hasAutomationConfigured }"
                @click="activeTarget = 'automation'"
              >
                <span v-if="hasAutomationConfigured" class="nav-dot" />
                <span>编号/表格/页码</span>
              </button>
            </div>
          </div>

          <!-- 2. 当前选中项标题 + 生效状态 + 重置 -->
          <div class="inspector-section-head">
            <div>
              <h2>
                {{
                  activeTarget === 'automation'
                    ? '自动编号、表格与页码'
                    : templateRuleLabels[activeTarget]
                }}
              </h2>
            </div>

            <button
              class="button button-text"
              type="button"
              title="清空此项规则（恢复保持原文档不变）"
              @click="clearCurrentTarget"
            >
              <span>清除此规则</span>
            </button>
          </div>

          <!-- 3. 当前项编辑内容 -->
          <div class="inspector-scroll">
            <!-- A. 可视化页面与四边页边距盒模型 -->
            <div v-if="activeTarget === 'page'" class="page-inspector">
              <div class="setting-field">
                <span>纸张规格</span>
                <div class="preset-inline-row">
                  <button
                    type="button"
                    class="button button-quiet button-compact"
                    @click="setPaper('portrait')"
                  >
                    A4 纵向
                  </button>
                  <button
                    type="button"
                    class="button button-quiet button-compact"
                    @click="setPaper('landscape')"
                  >
                    A4 横向
                  </button>
                </div>
              </div>

              <div class="inspector-row-2">
                <div class="setting-field">
                  <label :for="`${id}-pw`">宽 (mm)</label>
                  <input :id="`${id}-pw`" v-model.number="width" type="number" min="17.64" max="558.8" step="0.1" placeholder="210" />
                </div>
                <div class="setting-field">
                  <label :for="`${id}-ph`">高 (mm)</label>
                  <input :id="`${id}-ph`" v-model.number="height" type="number" min="17.64" max="558.8" step="0.1" placeholder="297" />
                </div>
              </div>

              <div class="setting-field">
                <div class="field-top-bar">
                  <span>四边页边距 (mm)</span>
                  <div class="preset-link-row">
                    <button type="button" @click="setMarginPreset('standard')">论文常规</button>
                    <button type="button" @click="setMarginPreset('official')">国标公文</button>
                    <button type="button" @click="setMarginPreset('narrow')">适中较窄</button>
                  </div>
                </div>

                <!-- 可视化纸框四边盒图 -->
                <div class="margin-box-diagram">
                  <div class="margin-edge is-top">
                    <span>上</span>
                    <input v-model.number="margins.top" type="number" min="0" max="200" step="0.1" placeholder="—" aria-label="上边距毫米" />
                  </div>
                  <div class="margin-edge-mid">
                    <div class="margin-edge is-left">
                      <span>左</span>
                      <input v-model.number="margins.left" type="number" min="0" max="200" step="0.1" placeholder="—" aria-label="左边距毫米" />
                    </div>
                    <div class="margin-paper-core" aria-hidden="true">版心区域</div>
                    <div class="margin-edge is-right">
                      <span>右</span>
                      <input v-model.number="margins.right" type="number" min="0" max="200" step="0.1" placeholder="—" aria-label="右边距毫米" />
                    </div>
                  </div>
                  <div class="margin-edge is-bottom">
                    <span>下</span>
                    <input v-model.number="margins.bottom" type="number" min="0" max="200" step="0.1" placeholder="—" aria-label="下边距毫米" />
                  </div>
                </div>
              </div>

              <div class="setting-field">
                <label :for="`${id}-gutter`">装订线 (mm)</label>
                <input :id="`${id}-gutter`" v-model.number="margins.gutter" type="number" min="0" max="100" step="0.5" placeholder="留空不改" />
              </div>
            </div>

            <!-- B. 自动编号 / 表格版式 / 页码 / 目录开关面板 -->
            <div v-else-if="activeTarget === 'automation'" class="automation-inspector">
              <div v-for="ruleId in structureRuleIds" :key="ruleId" class="auto-card">
                <TemplateStructureFields v-model="structure" :rule-id="ruleId" />
              </div>
            </div>

            <!-- C. Word 风格文字角色属性面板 -->
            <TemplateRuleFields
              v-else
              v-model="groups[activeTarget as TextRuleId]"
              :font-only="isFontOnlyTemplateRule(activeTarget)"
              :label="templateRuleLabels[activeTarget as TextRuleId]"
            />
          </div>

          <!-- 4. 检查器底部：已生效规则数 + 删除 -->
          <footer class="inspector-foot">
            <span class="inspector-foot-count">已启用 {{ configuredCount }} 项规则</span>

            <template v-if="editingTemplate && !confirmDelete">
              <button
                class="button button-text delete-trigger-btn"
                type="button"
                :disabled="busy"
                @click="confirmDelete = true"
              >
                <Trash2 :size="13" />
                <span>删除模板</span>
              </button>
            </template>
            <div v-else-if="editingTemplate && confirmDelete" class="inline-delete-confirm">
              <button class="button button-quiet button-compact" type="button" :disabled="busy" @click="confirmDelete = false">取消</button>
              <button class="button button-primary button-compact" type="button" :disabled="busy" @click="removeTemplate(editingTemplate)">确认删除</button>
            </div>
          </footer>
        </aside>
      </div>
    </template>
  </section>
</template>

<style scoped src="./LayoutTemplatesPage.css"></style>
