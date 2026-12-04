<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  FileInput,
  FileText,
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
import { useWorkspaceRequests } from '../composables/useWorkspaceRequests'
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
  TEMPLATE_STARTER_PRESETS,
  formatShortSize,
  summarizeTemplateHuman,
} from '../lib/template-presets'

const { api } = useWorkspaceRequests()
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
const mobileEditorTab = ref<'directory' | 'inspector' | 'preview'>('inspector')
const searchQuery = ref('')
const extractDragOver = ref(false)
const dirFilter = ref<'all' | 'configured'>('all')
const dirListRef = ref<HTMLElement | null>(null)
const inspectorScrollRef = ref<HTMLElement | null>(null)

type InspectorTarget = TemplateRuleId | 'automation'
const activeTarget = ref<InspectorTarget>('body')
const lastTextRole = ref<TextRuleId>('body')

type FormatCategory = {
  id: string
  label: string
  items: { id: InspectorTarget; label: string }[]
}

const FORMAT_CATEGORIES: FormatCategory[] = [
  {
    id: 'layout',
    label: '页面与结构',
    items: [
      { id: 'page', label: '页面设置' },
      { id: 'automation', label: '编号、目录与表格' },
    ],
  },
  {
    id: 'core',
    label: '正文与标题',
    items: [
      { id: 'title', label: templateRuleLabels.title },
      { id: 'subtitle', label: templateRuleLabels.subtitle },
      { id: 'englishTitle', label: templateRuleLabels.englishTitle },
      { id: 'body', label: templateRuleLabels.body },
      { id: 'heading1', label: templateRuleLabels.heading1 },
      { id: 'heading2', label: templateRuleLabels.heading2 },
      { id: 'heading3', label: templateRuleLabels.heading3 },
      { id: 'heading4', label: templateRuleLabels.heading4 },
    ],
  },
  {
    id: 'abstract',
    label: '摘要与关键词',
    items: [
      { id: 'abstract', label: templateRuleLabels.abstract },
      { id: 'chineseAbstractHeading', label: templateRuleLabels.chineseAbstractHeading },
      { id: 'chineseAbstract', label: templateRuleLabels.chineseAbstract },
      { id: 'englishAbstractHeading', label: templateRuleLabels.englishAbstractHeading },
      { id: 'englishAbstract', label: templateRuleLabels.englishAbstract },
      { id: 'chineseKeywordLabel', label: templateRuleLabels.chineseKeywordLabel },
      { id: 'chineseKeywords', label: templateRuleLabels.chineseKeywords },
      { id: 'englishKeywordLabel', label: templateRuleLabels.englishKeywordLabel },
      { id: 'englishKeywords', label: templateRuleLabels.englishKeywords },
    ],
  },
  {
    id: 'figures',
    label: '图表与表格',
    items: [
      { id: 'figureCaption', label: templateRuleLabels.figureCaption },
      { id: 'tableCaption', label: templateRuleLabels.tableCaption },
      { id: 'tableText', label: templateRuleLabels.tableText },
    ],
  },
  {
    id: 'backmatter',
    label: '目录与文后',
    items: [
      { id: 'contentsHeading', label: templateRuleLabels.contentsHeading },
      { id: 'figureListHeading', label: templateRuleLabels.figureListHeading },
      { id: 'tableListHeading', label: templateRuleLabels.tableListHeading },
      { id: 'referencesHeading', label: templateRuleLabels.referencesHeading },
      { id: 'references', label: templateRuleLabels.references },
      { id: 'acknowledgmentsHeading', label: templateRuleLabels.acknowledgmentsHeading },
      { id: 'appendixHeading', label: templateRuleLabels.appendixHeading },
      { id: 'researchRecordHeading', label: templateRuleLabels.researchRecordHeading },
    ],
  },
]

const totalFormatCount = FORMAT_CATEGORIES.reduce((sum, cat) => sum + cat.items.length, 0)

const activeTextRole = computed<TextRuleId>(() =>
  textRuleIds.includes(activeTarget.value as TextRuleId)
    ? (activeTarget.value as TextRuleId)
    : lastTextRole.value,
)

const isTextTarget = computed(() => textRuleIds.includes(activeTarget.value as TextRuleId))

const activeTargetMeta = computed(() => {
  for (const cat of FORMAT_CATEGORIES) {
    const found = cat.items.find((item) => item.id === activeTarget.value)
    if (found) return { category: cat.label, label: found.label }
  }
  return { category: '格式设置', label: templateRuleLabels[activeTextRole.value] }
})

function isTargetConfigured(target: InspectorTarget): boolean {
  const rules = liveRules.value
  if (target === 'page') return Boolean(rules.page)
  if (target === 'automation') return structureRuleIds.some((key) => Boolean(rules[key]))
  return Boolean(rules[target as TextRuleId])
}

function getTargetShortSpec(target: InspectorTarget): string {
  const rules = liveRules.value
  if (target === 'page') {
    if (!rules.page) return ''
    if (rules.page.margins?.top) return `${millimeters(rules.page.margins.top)}mm`
    return '已设'
  }
  if (target === 'automation') {
    const count = structureRuleIds.filter((key) => Boolean(rules[key])).length
    return count ? `${count}项` : ''
  }
  const rule = rules[target as TextRuleId]
  if (!rule) return ''
  const parts: string[] = []
  if (rule.font?.name) parts.push(rule.font.name.replace(/_GB2312|简体/g, ''))
  if (rule.font?.size !== undefined) parts.push(formatShortSize(rule.font.size))
  if (parts.length) return parts.join(' ')
  return '已设'
}

const configuredTargetCount = computed(() =>
  FORMAT_CATEGORIES.reduce(
    (sum, cat) => sum + cat.items.filter((item) => isTargetConfigured(item.id)).length,
    0,
  ),
)

const visibleFormatCategories = computed(() => {
  if (dirFilter.value === 'all') return FORMAT_CATEGORIES
  return FORMAT_CATEGORIES.map((cat) => ({
    ...cat,
    items: cat.items.filter((item) => isTargetConfigured(item.id) || item.id === activeTarget.value),
  })).filter((cat) => cat.items.length > 0)
})

function selectFormatTarget(target: InspectorTarget) {
  if (textRuleIds.includes(target as TextRuleId)) {
    lastTextRole.value = target as TextRuleId
  }
  activeTarget.value = target
  inspectorScrollRef.value?.scrollTo({ top: 0 })
  if (typeof window !== 'undefined' && window.innerWidth <= 768) {
    mobileEditorTab.value = 'inspector'
  }
}

function onExtractDragOver(event: DragEvent) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.dataTransfer.dropEffect = extracting.value ? 'none' : 'copy'
  extractDragOver.value = !extracting.value
}

function onExtractDragLeave(event: DragEvent) {
  const next = event.relatedTarget
  if (!(next instanceof Node) || !(event.currentTarget as HTMLElement).contains(next)) {
    extractDragOver.value = false
  }
}

function onExtractDrop(event: DragEvent) {
  extractDragOver.value = false
  if (extracting.value) return
  const file = event.dataTransfer?.files?.[0]
  if (file) void extractSampleFile(file)
}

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

const liveRules = computed(() =>
  buildTemplateRules({
    width: width.value,
    height: height.value,
    margins: margins.value,
    groups: groups.value,
    structure: structure.value,
    originalPageRule: originalPageRule.value,
  }),
)

const configuredCount = computed(() => Object.keys(liveRules.value).length)

const isLandscapePaper = computed(
  () => typeof width.value === 'number' && typeof height.value === 'number' && width.value > height.value,
)

const isPortraitPaper = computed(
  () => typeof width.value === 'number' && typeof height.value === 'number' && height.value >= width.value,
)

const activeMarginPreset = computed<'standard' | 'official' | 'narrow' | ''>(() => {
  const { top, bottom, left, right } = margins.value
  if (top === 25.4 && bottom === 25.4 && left === 31.7 && right === 31.7) return 'standard'
  if (top === 37 && bottom === 35 && left === 28 && right === 26) return 'official'
  if (top === 20 && bottom === 20 && left === 22 && right === 22) return 'narrow'
  return ''
})

function serializeEditorState() {
  return JSON.stringify({
    name: name.value.trim(),
    rules: liveRules.value,
    frontMatterSource: frontMatterSource.value,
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
    lastTextRole.value = 'body'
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
    if (pendingLeaveToGallery.value) return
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
  for (const roleId of textRuleIds) {
    const rule = copy.rules[roleId]
    if (rule && (rule.font?.bold !== undefined || rule.font?.italic !== undefined)) {
      rule.preserveInlineEmphasis = true
    }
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
      frontMatterSource: template.frontMatterSource,
    },
    null,
    undefined,
    { markDirty: true },
  )
  await nextTick()
  nameRef.value?.focus()
}

async function handlePreviewSelect(target: InspectorTarget) {
  if (textRuleIds.includes(target as TextRuleId)) {
    lastTextRole.value = target as TextRuleId
  }
  activeTarget.value = target
  inspectorScrollRef.value?.scrollTo({ top: 0 })
  if (typeof window !== 'undefined' && window.innerWidth <= 1120) {
    mobileEditorTab.value = 'inspector'
  }
  await nextTick()
  const activeBtn = dirListRef.value?.querySelector<HTMLElement>(`[data-target="${target}"]`)
  activeBtn?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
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
      loadDraftIntoEditor(
        {
          name: name.value.trim() ? name.value : result.name,
          rules: mergeExtractedRules(liveRules.value, result.rules),
          frontMatterSource: result.frontMatterSource ?? frontMatterSource.value,
        },
        editingId.value,
        editingVersion.value,
        { preserveSnapshot: true },
      )
    } else loadDraftIntoEditor(result, null, undefined, { markDirty: true })
    extractionDetails.value = result
  } catch (cause) {
    if (generation === editorGeneration) await reportError(cause, '模板提取失败')
  } finally {
    extracting.value = false
  }
}

function extractFromBytes(endpoint: string, bytes: ArrayBuffer, fileName: string) {
  return api<TemplateExtraction>(`${endpoint}?name=${encodeURIComponent(fileName)}`, {
    method: 'POST',
    headers: { 'content-type': docxContentType },
    body: bytes,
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
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
          frontMatterSource: frontMatterSource.value,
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

async function prepareLogout() {
  if (busy.value || extracting.value) return false
  return !isEditorDirty.value || (await save())
}

defineExpose({
  prepareLogout,
  hasUnsavedChanges: () => isEditorDirty.value,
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

    <!-- ==================== 第一层：极简原生办公模板列表 ==================== -->
    <template v-if="view === 'gallery'">
      <header class="simple-topbar">
        <div class="topbar-left">
          <button
            v-if="activeDocName"
            class="button button-text"
            type="button"
            @click="emit('back')"
          >
            <ArrowLeft :size="14" />
            <span>返回文稿</span>
          </button>
        </div>
        <div class="topbar-right">
          <slot name="topbar-extra" />
        </div>
      </header>

      <div class="gallery-scroll">
        <div class="gallery-container">
          <header class="gallery-hero-row">
            <div>
              <h1 :id="`${id}-title`" class="gallery-title">排版模板</h1>
              <p class="gallery-subtitle">保存常用字体、段落与页边距规范，在对话中一键套用。</p>
            </div>

            <div class="gallery-actions">
              <button
                v-if="activeDocId"
                class="button button-quiet button-compact"
                type="button"
                :disabled="extracting"
                @click="extractFromCurrentDoc"
              >
                <LoaderCircle v-if="extracting" :size="13" class="spin" />
                <FileInput v-else :size="13" />
                <span>从当前文档提取</span>
              </button>
              <button
                class="button button-quiet button-compact"
                type="button"
                :disabled="extracting"
                @click="sampleInputRef?.click()"
              >
                <LoaderCircle v-if="extracting" :size="13" class="spin" />
                <FileInput v-else :size="13" />
                <span>从 DOCX 提取</span>
              </button>
              <button class="button button-primary button-compact" type="button" @click="openNewBlank">
                <Plus :size="13" />
                <span>新建模板</span>
              </button>
            </div>
          </header>

          <p v-if="extracting" class="inline-feedback" role="status">正在提取 DOCX 排版规则…</p>
          <p v-if="error" ref="errorRef" class="inline-feedback is-error" role="alert" tabindex="-1">{{ error }}</p>

          <!-- 1. 我的模板（Notion / 飞书风格干净列表） -->
          <section class="list-section" aria-label="我的模板">
            <div class="list-section-head">
              <h2>我的模板</h2>
              <label v-if="templates.length" class="list-search-box">
                <Search :size="13" aria-hidden="true" />
                <input
                  v-model="searchQuery"
                  type="search"
                  placeholder="搜索模板…"
                  aria-label="搜索排版模板"
                />
              </label>
            </div>

            <div v-if="loading && !templates.length" class="list-empty-note" role="status">
              正在读取模板…
            </div>

            <div
              v-else-if="!templates.length"
              class="list-empty-drop"
              :class="{ 'is-dragging': extractDragOver }"
              @dragenter.prevent.stop="onExtractDragOver"
              @dragover.prevent.stop="onExtractDragOver"
              @dragleave.stop="onExtractDragLeave"
              @drop.prevent.stop="onExtractDrop"
            >
              <p>{{ extractDragOver ? '松开即可自动提取排版规则' : '还没有保存的模板，可以直接拖入一份排好版的 .docx，或从下方标准规范开始。' }}</p>
              <button class="button button-quiet button-compact" type="button" @click="sampleInputRef?.click()">
                选择 DOCX 提取
              </button>
            </div>

            <div v-else-if="searchQuery.trim() && !filteredTemplates.length" class="list-empty-note" role="status">
              <span>未找到包含“{{ searchQuery.trim() }}”的模板</span>
              <button class="button button-text" type="button" @click="searchQuery = ''">清空搜索</button>
            </div>

            <div v-else class="tpl-list" role="list">
              <div v-for="tpl in filteredTemplates" :key="tpl.id" class="tpl-list-row" role="listitem">
                <button type="button" class="tpl-row-main" @click="openExisting(tpl)">
                  <FileText :size="15" class="tpl-row-icon" aria-hidden="true" />
                  <span class="tpl-row-text">
                    <strong>{{ tpl.name }}</strong>
                    <span>{{ summarizeTemplateHuman(tpl) }}</span>
                  </span>
                </button>

                <div v-if="galleryDeleteId === tpl.id" class="tpl-row-confirm">
                  <span>确认删除？</span>
                  <button class="button button-quiet button-compact" type="button" :disabled="busy" @click="galleryDeleteId = null">取消</button>
                  <button class="button button-primary button-compact" type="button" :disabled="busy" @click="removeTemplate(tpl)">删除</button>
                </div>

                <div v-else class="tpl-row-actions">
                  <button
                    v-if="activeDocId"
                    class="row-text-btn"
                    type="button"
                    @click.stop="emit('apply', tpl)"
                  >
                    引用
                  </button>
                  <button
                    class="row-icon-btn"
                    type="button"
                    title="复制模板"
                    aria-label="复制模板"
                    @click.stop="duplicateTemplate(tpl)"
                  >
                    <Copy :size="13" />
                  </button>
                  <button
                    class="row-icon-btn is-danger"
                    type="button"
                    title="删除模板"
                    aria-label="删除模板"
                    @click.stop="galleryDeleteId = tpl.id"
                  >
                    <Trash2 :size="13" />
                  </button>
                </div>
              </div>
            </div>
          </section>

          <!-- 2. 标准起手模板（极简三列文本卡片，无灰盒与多余标签） -->
          <section class="list-section" aria-label="常用标准模板">
            <div class="list-section-head">
              <h2>从标准规范开始</h2>
            </div>

            <div class="starter-row-grid">
              <button
                v-for="preset in TEMPLATE_STARTER_PRESETS"
                :key="preset.id"
                type="button"
                class="starter-item-card"
                @click="openStarterPreset(preset.draft)"
              >
                <div class="starter-item-top">
                  <strong>{{ preset.label }}</strong>
                  <ArrowUpRight :size="14" class="starter-item-arrow" aria-hidden="true" />
                </div>
                <span>{{ preset.badge }}</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </template>

    <!-- ==================== 第二层：清爽两栏模板编辑器（左安静预览 + 右清晰设置） ==================== -->
    <template v-else>
      <header class="simple-topbar">
        <div class="topbar-left">
          <button class="button button-text" type="button" @click="requestGallery">
            <ArrowLeft :size="14" />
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
            <span v-if="isEditorDirty" class="doc-dirty-dot" title="有未保存的修改" />
          </div>
        </div>

        <div class="topbar-right">
          <button
            v-if="activeDocId"
            class="button button-quiet button-compact"
            type="button"
            :disabled="extracting || busy"
            @click="extractFromCurrentDoc"
          >
            <FileInput :size="13" />
            <span>从当前文档提取</span>
          </button>
          <button
            class="button button-quiet button-compact"
            type="button"
            :disabled="extracting || busy"
            @click="sampleInputRef?.click()"
          >
            <LoaderCircle v-if="extracting" :size="13" class="spin" />
            <FileInput v-else :size="13" />
            <span>从 DOCX 提取</span>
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
          <slot name="topbar-extra" />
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
        <div class="extraction-notice" role="status">
          <div class="extraction-notice-head">
            <div class="extraction-notice-title">
              <LoaderCircle v-if="extracting" :size="13" class="spin" />
              <Check v-else :size="13" />
              <span v-if="extracting">正在提取规则…</span>
              <span v-else-if="extractionDetails">已提取 {{ Object.keys(extractionDetails.rules).length }} 项规则，调整后保存即可</span>
            </div>
            <button
              v-if="!extracting && extractionDetails"
              class="icon-button-compact"
              type="button"
              aria-label="关闭提取提示"
              @click="extractionDetails = null"
            >
              <X :size="14" />
            </button>
          </div>
          <details v-if="!extracting && extractionDetails?.issues?.length" class="extraction-disclosure">
            <summary>
              <ChevronRight :size="12" class="disclosure-chevron" aria-hidden="true" />
              <span>查看 {{ extractionDetails.issues.length }} 条说明</span>
            </summary>
            <ul class="extraction-issue-list">
              <li v-for="item in extractionDetails.issues" :key="item.target">
                <strong>{{ item.target }}：</strong>{{ item.reason }}
              </li>
            </ul>
          </details>
        </div>
      </div>

      <!-- 窄屏切换 -->
      <div class="mobile-tpl-tabs" role="tablist" aria-label="切换目录、设置与预览">
        <button
          type="button"
          role="tab"
          class="tab-dir-only-sm"
          :aria-selected="mobileEditorTab === 'directory'"
          :class="{ 'is-active': mobileEditorTab === 'directory' }"
          @click="mobileEditorTab = 'directory'"
        >
          格式目录
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mobileEditorTab === 'inspector'"
          :class="{ 'is-active': mobileEditorTab === 'inspector' }"
          @click="mobileEditorTab = 'inspector'"
        >
          格式编辑
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mobileEditorTab === 'preview'"
          :class="{ 'is-active': mobileEditorTab === 'preview' }"
          @click="mobileEditorTab = 'preview'"
        >
          纸面预览
        </button>
      </div>

      <!-- 清爽三段工作台：左分类格式目录 | 中全展开格式编辑 | 右安静 A4 实时预览 -->
      <div class="clean-editor-grid" :class="`mobile-tab-${mobileEditorTab}`">
        <!-- 1. 常驻全量分类格式目录（无下拉隐藏，无折叠） -->
        <nav class="format-dir-pane" aria-label="全部格式分类目录">
          <div class="format-dir-head">
            <span class="format-dir-title">全部格式</span>
            <div class="dir-filter-pills" role="group" aria-label="筛选格式">
              <button
                type="button"
                :class="{ 'is-active': dirFilter === 'all' }"
                @click="dirFilter = 'all'"
              >
                全部 {{ totalFormatCount }}
              </button>
              <button
                type="button"
                :class="{ 'is-active': dirFilter === 'configured' }"
                @click="dirFilter = 'configured'"
              >
                已设 {{ configuredTargetCount }}
              </button>
            </div>
          </div>

          <div ref="dirListRef" class="format-dir-scroll">
            <div v-for="category in visibleFormatCategories" :key="category.id" class="format-cat-group">
              <div class="format-cat-label">{{ category.label }}</div>
              <ul class="format-cat-list">
                <li v-for="item in category.items" :key="item.id">
                  <button
                    type="button"
                    class="format-dir-item"
                    :data-target="item.id"
                    :class="{
                      'is-active': activeTarget === item.id,
                      'is-configured': isTargetConfigured(item.id),
                    }"
                    @click="selectFormatTarget(item.id)"
                  >
                    <span class="dir-item-name">{{ item.label }}</span>
                    <span v-if="isTargetConfigured(item.id)" class="dir-item-meta">
                      <span class="dir-item-spec">{{ getTargetShortSpec(item.id) }}</span>
                      <span class="dir-item-dot" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </nav>

        <!-- 2. 全展开格式编辑面板（无折叠面板） -->
        <aside class="inspector-pane" aria-label="当前格式设置">
          <div class="inspector-header-bar">
            <div class="inspector-title-wrap">
              <span class="inspector-cat-crumb">{{ activeTargetMeta.category }}</span>
              <div class="inspector-item-title-row">
                <h2 class="inspector-item-title">{{ activeTargetMeta.label }}</h2>
                <span v-if="isTextTarget && isFontOnlyTemplateRule(activeTextRole)" class="font-only-hint">
                  仅字体
                </span>
              </div>
            </div>
            <button class="reset-text-btn" type="button" @click="clearCurrentTarget">重置此项</button>
          </div>

          <div ref="inspectorScrollRef" class="inspector-scroll">
            <div v-if="activeTarget === 'page'" class="page-inspector">
              <div class="prop-group">
                <div class="prop-group-head">
                  <span class="prop-group-label">纸张方向与尺寸</span>
                </div>
                <div class="segmented-inline">
                  <button type="button" :class="{ 'is-active': isPortraitPaper }" @click="setPaper('portrait')">A4 纵向</button>
                  <button type="button" :class="{ 'is-active': isLandscapePaper }" @click="setPaper('landscape')">A4 横向</button>
                </div>
                <div class="inspector-row-2">
                  <div class="setting-field">
                    <label :for="`${id}-pw`">宽度</label>
                    <div class="unit-input">
                      <input :id="`${id}-pw`" v-model.number="width" type="number" min="17.64" max="558.8" step="0.1" placeholder="210" />
                      <span>mm</span>
                    </div>
                  </div>
                  <div class="setting-field">
                    <label :for="`${id}-ph`">高度</label>
                    <div class="unit-input">
                      <input :id="`${id}-ph`" v-model.number="height" type="number" min="17.64" max="558.8" step="0.1" placeholder="297" />
                      <span>mm</span>
                    </div>
                  </div>
                </div>
              </div>

              <div class="prop-group">
                <span class="prop-group-label">页边距</span>
                <div class="segmented-inline is-triple">
                  <button type="button" :class="{ 'is-active': activeMarginPreset === 'standard' }" @click="setMarginPreset('standard')">论文常规</button>
                  <button type="button" :class="{ 'is-active': activeMarginPreset === 'official' }" @click="setMarginPreset('official')">国标公文</button>
                  <button type="button" :class="{ 'is-active': activeMarginPreset === 'narrow' }" @click="setMarginPreset('narrow')">适中较窄</button>
                </div>
                <div class="inspector-row-2">
                  <div class="setting-field">
                    <label :for="`${id}-mt`">上边距</label>
                    <div class="unit-input">
                      <input :id="`${id}-mt`" v-model.number="margins.top" type="number" min="0" max="200" step="0.1" placeholder="25.4" />
                      <span>mm</span>
                    </div>
                  </div>
                  <div class="setting-field">
                    <label :for="`${id}-mb`">下边距</label>
                    <div class="unit-input">
                      <input :id="`${id}-mb`" v-model.number="margins.bottom" type="number" min="0" max="200" step="0.1" placeholder="25.4" />
                      <span>mm</span>
                    </div>
                  </div>
                  <div class="setting-field">
                    <label :for="`${id}-ml`">左边距</label>
                    <div class="unit-input">
                      <input :id="`${id}-ml`" v-model.number="margins.left" type="number" min="0" max="200" step="0.1" placeholder="31.7" />
                      <span>mm</span>
                    </div>
                  </div>
                  <div class="setting-field">
                    <label :for="`${id}-mr`">右边距</label>
                    <div class="unit-input">
                      <input :id="`${id}-mr`" v-model.number="margins.right" type="number" min="0" max="200" step="0.1" placeholder="31.7" />
                      <span>mm</span>
                    </div>
                  </div>
                </div>
              </div>

              <div class="prop-group is-last">
                <div class="setting-field">
                  <label :for="`${id}-gutter`">装订线</label>
                  <div class="unit-input">
                    <input :id="`${id}-gutter`" v-model.number="margins.gutter" type="number" min="0" max="100" step="0.5" placeholder="留空不改" />
                    <span>mm</span>
                  </div>
                </div>
              </div>
            </div>

            <div v-else-if="activeTarget === 'automation'" class="automation-inspector">
              <div v-for="ruleId in structureRuleIds" :key="ruleId" class="auto-section">
                <TemplateStructureFields v-model="structure" :rule-id="ruleId" />
              </div>
            </div>

            <TemplateRuleFields
              v-else
              v-model="groups[activeTextRole]"
              :font-only="isFontOnlyTemplateRule(activeTextRole)"
              :label="templateRuleLabels[activeTextRole]"
            />
          </div>

          <footer class="inspector-foot">
            <span class="inspector-foot-count">已配置 {{ configuredCount }} 项规则</span>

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

        <!-- 3. 安静 A4 实时预览 -->
        <div class="preview-canvas">
          <p class="canvas-hint">点击纸面对应区域可直接定位左侧格式</p>
          <TemplatePaperPreview
            :rules="liveRules"
            :selected="activeTarget"
            interactive
            @select="handlePreviewSelect"
          />
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped src="./LayoutTemplatesPage.css"></style>
