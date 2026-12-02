<script setup lang="ts">
import { DocxEditor as NativeDocxEditor } from '@docx-editor.dev/vue'
import DocumentOutline from './DocumentOutline.vue'
import StudioStylePicker from './components/StudioStylePicker.vue'
import HomeDocumentSlot from './components/HomeDocumentSlot.vue'
import StudioStyleDialog, { type StyleEdit } from './components/StudioStyleDialog.vue'
import ChatMessages from './components/ChatMessages.vue'
import AgentActivityIndicator from './components/AgentActivityIndicator.vue'
import WorkspaceSettingsDialogs from './components/WorkspaceSettingsDialogs.vue'
import LayoutTemplatesPage from './components/LayoutTemplatesPage.vue'
import LayoutTemplateResult from './components/LayoutTemplateResult.vue'
import AgentCursor from './components/AgentCursor.vue'
import StudioBrand from './components/StudioBrand.vue'
import StudioMascot from './components/StudioMascot.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { VNode } from 'vue'
import baseZhCN from '@docx-editor.dev/i18n/zh-CN'
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  ChevronDown,
  FileText,
  FileUp,
  LayoutTemplate as LayoutTemplateIcon,
  ListTree,
  LoaderCircle,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Send,
  Settings,
  Square,
  SquarePen,
  Sun,
  Trash2,
  TriangleAlert,
  Undo2,
  X,
} from '@lucide/vue'
import '@docx-editor.dev/vue/styles.css'
import { blockBusyEditorInput, isComposerEnter, templatePickerKey } from './lib/editor-interaction'
import { useStudioWorkspace } from './composables/useStudioWorkspace'
import { useWorkspaceViewport } from './composables/workspace-viewport'
import type { DocumentMeta } from './types'
import { summarizeTemplateHuman } from './lib/template-presets'
import type { LayoutTemplate } from './layoutTemplates'

// Vite forwards this one slot to the pinned SDK's existing toolbar.
type EditorArgs = Parameters<typeof NativeDocxEditor>
type EditorSlots = NonNullable<EditorArgs[1]>['slots']
const DocxEditor = NativeDocxEditor as ((props: EditorArgs[0], context?: {
  slots: EditorSlots & { toolbarOverrides?: () => VNode[] }
}) => VNode) & Pick<typeof NativeDocxEditor, 'Toolbar'>

const zhCN = {
  ...baseZhCN,
  editor: {
    ...baseZhCN.editor,
    fontSubstitutionNotice:
      '预览替代显示字体：{fonts}（未修改原文档）',
  },
}

const templatesPageOpen = ref(false)
const templatesPageMounted = ref(false)
const templatesPageRef = ref<InstanceType<typeof LayoutTemplatesPage> | null>(null)
const editingTemplateId = ref<string | null>(null)
const templatePickerOpen = ref(false)
const templatePickerFromSlash = ref(false)
const templatePickerAnchorRef = ref<HTMLElement | null>(null)
const templatePickerIndex = ref(0)
const templateSlashFilter = ref('')
const styleEdit = ref<StyleEdit | null>(null)
function openStyleEdit(mode: StyleEdit['mode'], styleId: string | null, name: string) {
  if (!documentId.value || needsSave.value || editingBlocked.value) return
  const paragraph = mode === 'create' ? currentStyleParagraph() : null
  if (mode === 'create' && !paragraph?.text.trim()) {
    errorMessage.value = '请将光标放在单个非空正文段落，再另存为样式。'
    return
  }
  styleEdit.value = { mode, styleId, name, paragraph, id:documentId.value, revision:revision.value }
}

const editorFrameRef = ref<HTMLElement | null>(null)

const {
  editorRef,
  inputRef,
  documentData,
  styleCatalog,
  currentStyleParagraph,
  commitStyleChange,
  documentKey,
  documents,
  unreadableDocumentCount,
  documentId,
  fileName,
  isBlankDraft,
  needsSave,
  revision,
  dirty,
  saving,
  deletingId,
  aiBusy,
  documentBusy,
  refreshingAfterTask,
  modelConfigured,
  settingsOpen,
  modelName,
  modelBaseUrl,
  modelApiKey,
  settingsSaving,
  errorMessage,
  closeDialog,
  switchAfterClose,
  closingBlocked,
  chatInput,
  layoutTemplates,
  templatesLoading,
  selectedTemplate,
  selectedSample,
  lastTemplateTask,
  resumeTemplateTask,
  agentCursorActive,
  agentBlockId,
  agentBlockIds,
  agentSnippet,
  agentActionText,
  previewSyncFailed,
  retryPreview,
  pendingTask,
  editingBlocked,
  resumeTask,
  pausing,
  selectionContext,
  clearSelectionContext,
  chatLines,
  sendBlockedReason,
  createDocument,
  openLocalFile,
  uploadDocument,
  launchFromHome,
  refreshList,
  refreshTemplates,
  syncSavedTemplate,
  syncDeletedTemplate,
  deleteDocument,
  closeDocument,
  finishClose,
  saveAndClose,
  discardChanges,
  switchDocument,
  saveFile,
  readTemplateSource,
  exportFile,
  exporting,
  exportBlocked,
  onComposerEnter,
  sendMessage,
  saveModelSettings,
  pauseTask,
} = useStudioWorkspace({
  isDocumentViewActive: () => !templatesPageOpen.value,
  getEditorFrame: () => editorFrameRef.value,
})

// 首页居中对话起草台状态
const homePrompt = ref('')
const homeFile = ref<File | null>(null)
const homeSampleFile = ref<File | null>(null)
const homeTemplate = ref<LayoutTemplate | null>(null)
const homeFileErrors = ref({ source: '', reference: '' })
const homeTemplatePickerOpen = ref(false)
const homeTemplatePickerFromSlash = ref(false)
const homeTemplatePickerRef = ref<HTMLElement | null>(null)
const homeTemplateFilter = ref('')
const homeTemplateIndex = ref(0)
const homeLaunching = ref(false)
const homeComposerCardRef = ref<HTMLElement | null>(null)
const homeComposerTextareaRef = ref<HTMLTextAreaElement | null>(null)
const workspaceRootRef = ref<HTMLElement | null>(null)

let pendingEntrance: { kind: 'composer' | 'card'; rect: DOMRect | null } | null = null

const filteredPickerTemplates = computed(() => {
  const q = templateSlashFilter.value.trim().toLowerCase()
  if (!q) return layoutTemplates.value
  return layoutTemplates.value.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      summarizeTemplateHuman(item).toLowerCase().includes(q),
  )
})

const filteredHomeTemplates = computed(() => {
  const q = homeTemplateFilter.value.trim().toLowerCase()
  if (!q) return layoutTemplates.value
  return layoutTemplates.value.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      summarizeTemplateHuman(item).toLowerCase().includes(q),
  )
})

const homeActionLabel = computed(() => {
  if (homeLaunching.value) return '正在打开…'
  if (homeSampleFile.value && !homeFile.value) return '请先选待改文稿'
  if (homeFile.value && homeSampleFile.value && !homePrompt.value.trim()) return '按样板校排'
  const hasInstruction = Boolean(homePrompt.value.trim() || homeTemplate.value || homeSampleFile.value)
  if (homeFile.value && hasInstruction) return '开始校排'
  if (homeFile.value) return '打开文稿'
  if (hasInstruction) return '新建并校排'
  return '开始校排'
})

const canSubmitHome = computed(
  () => !homeLaunching.value && !documentBusy.value && (!homeSampleFile.value || Boolean(homeFile.value)) && Boolean(homeFile.value || homePrompt.value.trim() || homeTemplate.value),
)

function attachHomeFile(file: File, sample = false) {
  if (homeLaunching.value || documentBusy.value) return
  const slot = sample ? 'reference' : 'source'
  if (!/\.docx$/i.test(file.name) || file.size > 20 * 1024 * 1024 || file.size === 0) {
    homeFileErrors.value[slot] = '请选择非空且不超过 20 MB 的 DOCX 文件。'
    return
  }
  homeFileErrors.value[slot] = ''
  errorMessage.value = ''
  if (sample) {
    homeSampleFile.value = file
    homeTemplate.value = null
    homeTemplatePickerOpen.value = false
    homeTemplatePickerFromSlash.value = false
    homeTemplateFilter.value = ''
  } else homeFile.value = file
}

function invalidHomeDrop(slot?: 'source' | 'reference') {
  if (slot) {
    homeFileErrors.value[slot] = '每次只拖入一份 DOCX 文件。'
    return
  }
  errorMessage.value = '请将待改文稿和样板分别拖到对应文件框，每框只放一份 DOCX。'
}

function toggleHomeTemplatePicker() {
  homeTemplatePickerOpen.value = !homeTemplatePickerOpen.value
  homeTemplatePickerFromSlash.value = false
  homeTemplateFilter.value = ''
  homeTemplateIndex.value = 0
  if (homeTemplatePickerOpen.value) void refreshTemplates().catch(() => {})
}

function selectHomeTemplate(template: LayoutTemplate) {
  homeTemplate.value = template
  homeSampleFile.value = null
  homeFileErrors.value.reference = ''
  homeTemplatePickerOpen.value = false
  homeTemplatePickerFromSlash.value = false
  if (homeTemplateFilter.value !== '' || /(?:^|\s)[@/][^\s]*$/.test(homePrompt.value)) {
    homePrompt.value = homePrompt.value.replace(/(?:^|\s)[@/][^\s]*$/, '').trimStart()
  }
  homeTemplateFilter.value = ''
  nextTick(() => homeComposerTextareaRef.value?.focus())
}

function onHomeInputUpdate() {
  const match = homePrompt.value.match(/(?:^|\s)[@/]([^\s]*)$/)
  if (match && !homeLaunching.value) {
    homeTemplateFilter.value = match[1] || ''
    homeTemplateIndex.value = 0
    homeTemplatePickerFromSlash.value = true
    if (!homeTemplatePickerOpen.value) {
      homeTemplatePickerOpen.value = true
      if (!layoutTemplates.value.length) void refreshTemplates().catch(() => {})
    }
  } else if (homeTemplatePickerFromSlash.value) {
    homeTemplateFilter.value = ''
    homeTemplatePickerFromSlash.value = false
    homeTemplatePickerOpen.value = false
  }
}

function handleTemplatePickerKeydown(
  event: KeyboardEvent, options: LayoutTemplate[], index: number,
  move: (index: number) => void, choose: (template: LayoutTemplate) => void,
) {
  const action = templatePickerKey(event, index, options.length)
  if (action === null) return false
  event.preventDefault()
  if (action === 'select') {
    const selected = options[index]
    if (selected) choose(selected)
  } else move(action)
  return true
}

function onHomeComposerKeydown(event: KeyboardEvent) {
  if (homeTemplatePickerOpen.value && handleTemplatePickerKeydown(event, filteredHomeTemplates.value,
    homeTemplateIndex.value, index => { homeTemplateIndex.value = index }, selectHomeTemplate)) return
  if (isComposerEnter(event)) {
    event.preventDefault()
    void submitHomeComposer()
  }
}

async function submitHomeComposer() {
  if (!canSubmitHome.value) return
  homeTemplatePickerOpen.value = false
  pendingEntrance = {
    kind: 'composer',
    rect: homeComposerCardRef.value?.getBoundingClientRect() || null,
  }
  homeLaunching.value = true
  const payload = {
    file: homeFile.value,
    prompt: homePrompt.value,
    template: homeTemplate.value,
    sampleFile: homeSampleFile.value,
  }
  try {
    if (payload.file) homeFileErrors.value.source = ''
    if (payload.sampleFile) homeFileErrors.value.reference = ''
    const ok = await launchFromHome({
      ...payload,
      onFileError: (slot, message) => { homeFileErrors.value[slot] = message },
    })
    if (ok) {
      if (isMobile.value && (payload.prompt.trim() || payload.template || payload.sampleFile)) {
        mobileDocPane.value = 'assistant'
      } else if (isMobile.value) {
        mobileDocPane.value = 'editor'
      }
      homeFile.value = null
      homePrompt.value = ''
      homeTemplate.value = null
      homeSampleFile.value = null
      homeFileErrors.value = { source: '', reference: '' }
    } else {
      pendingEntrance = null
    }
  } finally {
    homeLaunching.value = false
  }
}

function openSidebarDocument(id: string) {
  menuOpen.value = false
  templatePickerOpen.value = false
  homeTemplatePickerOpen.value = false
  if (id === documentId.value) {
    templatesPageOpen.value = false
    if (isMobile.value) mobileDocPane.value = 'editor'
    closeSidebarDrawer()
    return
  }
  pendingEntrance = {
    kind: 'card',
    rect: null,
  }
  templatesPageOpen.value = false
  if (isMobile.value) mobileDocPane.value = 'editor'
  closeSidebarDrawer()
  void switchDocument(id)
}

function openBlankDocument() {
  menuOpen.value = false
  templatePickerOpen.value = false
  homeTemplatePickerOpen.value = false
  pendingEntrance = {
    kind: 'card',
    rect: null,
  }
  templatesPageOpen.value = false
  if (isMobile.value) mobileDocPane.value = 'editor'
  createDocument()
}

function animateEnter(
  el: HTMLElement | null,
  from: { x?: number; y?: number; scale?: number; opacity: number },
  durationMs: number,
  delayMs = 0,
) {
  if (!el || typeof el.animate !== 'function') return
  const parts: string[] = []
  if (from.x || from.y) parts.push(`translate3d(${from.x || 0}px, ${from.y || 0}px, 0)`)
  if (from.scale !== undefined) parts.push(`scale(${from.scale})`)
  el.animate(
    [
      { transform: parts.length ? parts.join(' ') : 'none', opacity: from.opacity },
      { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
    ],
    {
      duration: durationMs,
      delay: delayMs,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'backwards',
    },
  )
}

function playWorkspaceEntrance() {
  const entrance = pendingEntrance
  pendingEntrance = null
  const root = workspaceRootRef.value
  if (!root || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const topbar = root.querySelector<HTMLElement>('.doc-topbar')
  const outline = root.querySelector<HTMLElement>('.doc-outline-pane')
  const editorStage = root.querySelector<HTMLElement>('.editor-stage')
  const assistant = root.querySelector<HTMLElement>('.assistant-panel')

  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

  if (entrance?.kind === 'composer') {
    if (assistant) {
      let dx = -180
      let dy = 0
      if (entrance.rect) {
        const toRect = assistant.getBoundingClientRect()
        dx = clamp(
          entrance.rect.left + entrance.rect.width / 2 - (toRect.left + toRect.width / 2),
          -340,
          0,
        )
        dy = clamp(
          entrance.rect.top + entrance.rect.height / 2 - (toRect.top + toRect.height / 2),
          -48,
          48,
        )
      }
      animateEnter(assistant, { x: dx, y: dy, scale: 0.96, opacity: 0.72 }, 460)
    }
    animateEnter(editorStage, { opacity: 0, scale: 0.965, x: -20 }, 460, 40)
    animateEnter(topbar, { opacity: 0, y: -10 }, 340, 40)
    if (outline && outlineOpen.value) {
      animateEnter(outline, { opacity: 0, x: -20 }, 400, 70)
    }
    return
  }

  if (editorStage) {
    let dx = 0
    let dy = 24
    if (entrance?.rect) {
      const toRect = editorStage.getBoundingClientRect()
      dx = clamp(
        entrance.rect.left + entrance.rect.width / 2 - (toRect.left + toRect.width / 2),
        -220,
        220,
      )
      dy = clamp(
        entrance.rect.top + entrance.rect.height / 2 - (toRect.top + toRect.height / 2),
        -120,
        120,
      )
    }
    animateEnter(editorStage, { x: dx, y: dy, scale: 0.92, opacity: 0 }, 440)
  }
  animateEnter(assistant, { x: 32, opacity: 0 }, 420, 50)
  if (outline && outlineOpen.value) {
    animateEnter(outline, { x: -22, opacity: 0 }, 380, 50)
  }
  animateEnter(topbar, { y: -10, opacity: 0 }, 340, 30)
}

function openTemplateManager(templateId: string | null = null) {
  menuOpen.value = false
  templatePickerOpen.value = false
  templatePickerFromSlash.value = false
  homeTemplatePickerOpen.value = false
  homeTemplatePickerFromSlash.value = false
  templateSlashFilter.value = ''
  homeTemplateFilter.value = ''
  editingTemplateId.value = templateId
  templatesPageMounted.value = true
  templatesPageOpen.value = true
  void refreshTemplates().catch(() => {})
  void nextTick(() => {
    templatesPageRef.value?.openTemplateById(templateId)
  })
}

function handleTemplatesRailClick() {
  menuOpen.value = false
  templatePickerOpen.value = false
  templatePickerFromSlash.value = false
  homeTemplatePickerOpen.value = false
  homeTemplatePickerFromSlash.value = false
  templateSlashFilter.value = ''
  homeTemplateFilter.value = ''
  closeSidebarDrawer()
  if (templatesPageOpen.value) {
    // 已在模板页时点击左侧「排版模板」，返回第一层模板库画廊，而不是意外关闭模板页
    templatesPageRef.value?.requestGallery()
    return
  }
  templatesPageMounted.value = true
  templatesPageOpen.value = true
  void refreshTemplates().catch(() => {})
}

function switchToDocumentView() {
  if (!documentId.value) return
  menuOpen.value = false
  templatePickerOpen.value = false
  homeTemplatePickerOpen.value = false
  templatesPageOpen.value = false
  closeSidebarDrawer()
}

function handleTemplateSaved(saved: LayoutTemplate) {
  syncSavedTemplate(saved)
  if (homeTemplate.value?.id === saved.id) {
    homeTemplate.value = saved
  }
}

function handleTemplateDeleted(id: string) {
  syncDeletedTemplate(id)
  if (homeTemplate.value?.id === id) {
    homeTemplate.value = null
  }
}

watch(layoutTemplates, (list) => {
  if (homeTemplate.value) {
    homeTemplate.value = list.find((item) => item.id === homeTemplate.value!.id) || null
  }
})

function toggleTemplatePicker() {
  templatePickerOpen.value = !templatePickerOpen.value
  templatePickerFromSlash.value = false
  templateSlashFilter.value = ''
  templatePickerIndex.value = 0
  if (templatePickerOpen.value) {
    void refreshTemplates().catch(() => {})
  }
}

function selectLayoutTemplate(template: LayoutTemplate) {
  templatePickerOpen.value = false
  templatePickerFromSlash.value = false
  homeTemplatePickerOpen.value = false
  homeTemplatePickerFromSlash.value = false
  if (documentId.value) {
    selectedTemplate.value = template
    selectedSample.value = null
    if (isMobile.value) mobileDocPane.value = 'assistant'
    if (templateSlashFilter.value !== '' || /(?:^|\s)[@/][^\s]*$/.test(chatInput.value)) {
      chatInput.value = chatInput.value.replace(/(?:^|\s)[@/][^\s]*$/, '').trimStart()
    }
    templateSlashFilter.value = ''
    templatesPageOpen.value = false
    nextTick(() => {
      document.getElementById('chat-input')?.focus()
    })
  } else {
    homeTemplate.value = template
    homeSampleFile.value = null
    if (homeTemplateFilter.value !== '' || /(?:^|\s)[@/][^\s]*$/.test(homePrompt.value)) {
      homePrompt.value = homePrompt.value.replace(/(?:^|\s)[@/][^\s]*$/, '').trimStart()
    }
    homeTemplateFilter.value = ''
    templatesPageOpen.value = false
    nextTick(() => homeComposerTextareaRef.value?.focus())
  }
}

function onChatInputUpdate() {
  const match = chatInput.value.match(/(?:^|\s)[@/]([^\s]*)$/)
  if (match && documentId.value && !aiBusy.value) {
    templateSlashFilter.value = match[1] || ''
    templatePickerIndex.value = 0
    templatePickerFromSlash.value = true
    if (!templatePickerOpen.value) {
      templatePickerOpen.value = true
      if (!layoutTemplates.value.length) void refreshTemplates().catch(() => {})
    }
  } else if (templatePickerFromSlash.value) {
    templateSlashFilter.value = ''
    templatePickerFromSlash.value = false
    templatePickerOpen.value = false
  }
}

function onComposerKeydown(event: KeyboardEvent) {
  if (templatePickerOpen.value && handleTemplatePickerKeydown(event, filteredPickerTemplates.value,
    templatePickerIndex.value, index => { templatePickerIndex.value = index }, selectLayoutTemplate)) return
  if (isComposerEnter(event)) onComposerEnter(event)
}


const outlineTargetRef = ref<HTMLElement | null>(null)

function guardEditorInput(event: Event) {
  if (editingBlocked.value) blockBusyEditorInput(event)
}

const {
  isMobile, isCompactViewport, mobileDocPane, sidebarToggleRef, sidebarDrawerOpen, desktopOverlaySidebar,
  sidebarOverlayMode, sidebarOpen,
  toggleSidebar, closeSidebarDrawer, keepSidebarTabFocus,
  MIN_ASSISTANT_WIDTH, maxAssistantWidth, assistantWidth, resizingAssistant,
  onAssistantResizeStart, onAssistantResizeMove, onAssistantResizeEnd, resetAssistantWidth,
  onAssistantResizerKeydown, updateViewportWidth,
} = useWorkspaceViewport(documentId, templatesPageOpen)

const outlineOpen = ref(
  typeof window !== 'undefined' && window.innerWidth <= 1024
    ? false
    : localStorage.getItem('pi-docx-outline') !== 'closed',
)
const searchQuery = ref('')
const deleteTarget = ref<DocumentMeta | null>(null)
const deleteDialogOpen = computed({
  get: () => Boolean(deleteTarget.value),
  set: (open: boolean) => {
    if (!open && !deletingId.value) deleteTarget.value = null
  },
})
const stageDragOver = ref(false)
const menuOpen = ref(false)
const menuAnchorRef = ref<HTMLElement | null>(null)

const theme = ref<'light' | 'dark'>(
  localStorage.getItem('pi-docx-theme') === 'dark' ? 'dark' : 'light',
)

const filteredDocuments = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return documents.value
  return documents.value.filter(
    (doc) =>
      doc.name.toLowerCase().includes(q) ||
      Boolean(doc.preview?.title?.toLowerCase().includes(q)),
  )
})

const groupedSidebarDocuments = computed(() => {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 86400000
  const startOfWeek = startOfToday - 6 * 86400000

  const buckets: { label: string; items: DocumentMeta[] }[] = [
    { label: '今天', items: [] },
    { label: '昨天', items: [] },
    { label: '近 7 天', items: [] },
    { label: '更早', items: [] },
  ]

  for (const doc of filteredDocuments.value) {
    const ts = new Date(doc.updatedAt).getTime()
    if (ts >= startOfToday) buckets[0]!.items.push(doc)
    else if (ts >= startOfYesterday) buckets[1]!.items.push(doc)
    else if (ts >= startOfWeek) buckets[2]!.items.push(doc)
    else buckets[3]!.items.push(doc)
  }

  return buckets.filter((group) => group.items.length > 0)
})

function displayDocName(name: string) {
  return name.replace(/\.docx$/i, '')
}

function formatSidebarTime(value: string) {
  const date = new Date(value)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (date.getTime() >= startOfToday) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function formatSidebarMeta(doc: DocumentMeta) {
  const parts: string[] = []
  const preview = doc.preview
  if (preview) {
    if (preview.charCount <= 0) {
      parts.push('空白')
    } else if (preview.charCount >= 10000) {
      parts.push(`${(preview.charCount / 10000).toFixed(1)}万字`)
    } else {
      parts.push(`${preview.charCount}字`)
    }
  }
  parts.push(formatSidebarTime(doc.updatedAt))
  return parts.join(' · ')
}

watch(
  theme,
  (value) => {
    document.documentElement.dataset.theme = value
    localStorage.setItem('pi-docx-theme', value)
  },
  { immediate: true },
)

watch(outlineOpen, (open) => {
  localStorage.setItem('pi-docx-outline', open ? 'open' : 'closed')
})

watch(documentId, (id, prevId) => {
  if (id) {
    templatesPageOpen.value = false
    if (!prevId) {
      void nextTick(playWorkspaceEntrance)
    }
  }
})

watch(templatesPageOpen, (open) => {
  if (!open) {
    editingTemplateId.value = null
  }
})

function goHome() {
  menuOpen.value = false
  templatePickerOpen.value = false
  templatePickerFromSlash.value = false
  homeTemplatePickerOpen.value = false
  homeTemplatePickerFromSlash.value = false
  closeSidebarDrawer()
  if (!documentId.value) {
    templatesPageOpen.value = false
    return
  }
  templatesPageOpen.value = false
  closeDocument()
}

function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
}

function closeMenu() {
  menuOpen.value = false
}

function handlePointerOutside(event: MouseEvent) {
  const target = event.target as Node
  if (menuOpen.value && menuAnchorRef.value && !menuAnchorRef.value.contains(target)) {
    menuOpen.value = false
  }
  if (
    templatePickerOpen.value &&
    templatePickerAnchorRef.value &&
    !templatePickerAnchorRef.value.contains(target)
  ) {
    templatePickerOpen.value = false
    templatePickerFromSlash.value = false
    templateSlashFilter.value = ''
  }
  if (
    homeTemplatePickerOpen.value &&
    homeTemplatePickerRef.value &&
    !homeTemplatePickerRef.value.contains(target)
  ) {
    homeTemplatePickerOpen.value = false
    homeTemplatePickerFromSlash.value = false
    homeTemplateFilter.value = ''
  }
}

let dragDepth = 0

function hasDraggedFiles(event: DragEvent) {
  const types = event.dataTransfer?.types
  return Boolean(types && Array.from(types).includes('Files'))
}

function resetStageDrag() {
  dragDepth = 0
  stageDragOver.value = false
}

function onStageDragEnter(event: DragEvent) {
  if (!hasDraggedFiles(event) || (!documentId.value && !templatesPageOpen.value)) return
  event.preventDefault()
  dragDepth += 1
  stageDragOver.value = true
}

function onStageDragOver(event: DragEvent) {
  if (!hasDraggedFiles(event)) return
  event.preventDefault()
  if (!documentId.value && !templatesPageOpen.value) return
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  stageDragOver.value = true
}

function onStageDragLeave(event: DragEvent) {
  if (!stageDragOver.value) return
  if (!hasDraggedFiles(event)) return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) stageDragOver.value = false
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (sidebarDrawerOpen.value) {
    if (document.querySelector('dialog[open]')) return
    if (event.key === 'Tab') {
      keepSidebarTabFocus(event)
      return
    }
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === 's' &&
    templatesPageOpen.value
  ) {
    event.preventDefault()
    templatesPageRef.value?.saveCurrent()
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key === '\\') {
    event.preventDefault()
    toggleSidebar()
    return
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === 'b' &&
    documentId.value &&
    !templatesPageOpen.value
  ) {
    event.preventDefault()
    outlineOpen.value = !outlineOpen.value
    return
  }
  if (event.key === 'Escape') {
    resetStageDrag()
    if (sidebarDrawerOpen.value) {
      event.preventDefault()
      closeSidebarDrawer()
      return
    }
    if (menuOpen.value) menuOpen.value = false
    if (templatePickerOpen.value) {
      templatePickerOpen.value = false
      templatePickerFromSlash.value = false
      templateSlashFilter.value = ''
    }
    if (homeTemplatePickerOpen.value) {
      homeTemplatePickerOpen.value = false
      homeTemplatePickerFromSlash.value = false
      homeTemplateFilter.value = ''
    }
  }
}

function onStageDrop(event: DragEvent) {
  if (!hasDraggedFiles(event)) {
    resetStageDrag()
    return
  }
  event.preventDefault()
  resetStageDrag()
  const file = event.dataTransfer?.files?.[0]
  if (!file) return
  if (templatesPageOpen.value) {
    void templatesPageRef.value?.extractSampleFile(file)
    return
  }
  if (!documentId.value) {
    invalidHomeDrop()
  } else {
    void uploadDocument(file)
  }
}

function handleWindowResize() {
  updateViewportWidth()
}

onMounted(() => {
  document.addEventListener('pointerdown', handlePointerOutside)
  document.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('resize', handleWindowResize)
  window.addEventListener('blur', resetStageDrag)
  if (documents.value.some((doc) => !doc.preview)) {
    void refreshList().catch(() => {})
  }
})

onUnmounted(() => {
  document.removeEventListener('pointerdown', handlePointerOutside)
  document.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('resize', handleWindowResize)
  window.removeEventListener('blur', resetStageDrag)
})

async function handleSendMessage() {
  if (sendBlockedReason.value && documentId.value) return
  await sendMessage()
}

async function applyPresetPrompt(promptText: string) {
  chatInput.value = promptText
  await sendMessage()
}

function requestDeleteDocument(doc: DocumentMeta) {
  if (documentBusy.value || deletingId.value) return
  deleteTarget.value = doc
}

async function confirmDeleteDocument() {
  const target = deleteTarget.value
  if (!target) return
  const ok = await deleteDocument(target.id)
  if (ok) deleteTarget.value = null
}
</script>

<template>
  <main
    class="app-layout"
    :class="{ 'has-sidebar-rail-slot': desktopOverlaySidebar }"
    @dragenter="onStageDragEnter"
    @dragover="onStageDragOver"
    @dragleave="onStageDragLeave"
    @drop="onStageDrop"
  >
    <input
      ref="inputRef"
      class="visually-hidden"
      aria-label="选择 DOCX 文件"
      type="file"
      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      @change="openLocalFile"
    />

    <!-- 移动端或文档编辑态浮层展开遮罩 -->
    <Transition name="pill-fade">
      <div
        v-if="sidebarDrawerOpen"
        class="sidebar-backdrop"
        :class="{ 'is-subtle': desktopOverlaySidebar }"
        aria-hidden="true"
        @click="closeSidebarDrawer"
      />
    </Transition>

    <!-- 1. 左侧统一侧边栏：单 DOM 骨架平滑收起/展开，图标坐标与高亮态两态完全一致 -->
    <div
      id="studio-sidebar"
      class="agent-sidebar"
      :class="{
        'is-open': sidebarOpen,
        'is-collapsed': !sidebarOpen,
        'is-overlay': sidebarOverlayMode,
        'is-desktop-overlay': desktopOverlaySidebar,
      }"
      :role="sidebarDrawerOpen ? 'dialog' : 'complementary'"
      :aria-modal="sidebarDrawerOpen ? 'true' : undefined"
      aria-label="主导航与文稿"
    >
      <div class="sidebar-shell">
        <header class="sidebar-head">
          <button
            ref="sidebarToggleRef"
            class="sidebar-toggle-btn"
            type="button"
            :data-tooltip="sidebarOpen ? '收起侧边栏 (Ctrl+\\)' : '展开文稿列表 (Ctrl+\\)'"
            :aria-label="sidebarOpen ? '收起侧边栏' : '展开文稿列表'"
            :aria-expanded="sidebarOpen"
            aria-controls="studio-sidebar"
            @click="toggleSidebar"
          >
            <PanelLeftClose v-if="sidebarOpen" :size="17" />
            <PanelLeftOpen v-else :size="17" />
          </button>

          <div v-if="!documentId" class="sidebar-brand-clip" :aria-hidden="!sidebarOpen">
            <button
              class="sidebar-brand"
              type="button"
              :tabindex="sidebarOpen ? 0 : -1"
              aria-label="文序 · 新任务"
              @click="goHome"
            >
              <StudioBrand :size="21" />
              <span class="sidebar-brand-name">文序</span>
            </button>
          </div>
        </header>

        <nav v-if="!documentId || !templatesPageOpen" class="sidebar-primary-nav" aria-label="工作区导航">
          <button
            v-if="!documentId"
            class="sidebar-nav-row is-new-task"
            :class="{ 'is-active': !templatesPageOpen }"
            type="button"
            data-tooltip="新文稿任务"
            aria-label="新文稿任务"
            @click="goHome"
          >
            <span class="sidebar-nav-icon"><SquarePen :size="17" /></span>
            <span class="sidebar-nav-tail">
              <span class="sidebar-nav-label">新文稿任务</span>
            </span>
          </button>

          <button
            v-if="!documentId"
            class="sidebar-nav-row"
            :class="{ 'is-active': templatesPageOpen }"
            type="button"
            data-tooltip="排版模板"
            aria-label="管理排版模板"
            @click="handleTemplatesRailClick"
          >
            <span class="sidebar-nav-icon"><LayoutTemplateIcon :size="17" /></span>
            <span class="sidebar-nav-tail">
              <span class="sidebar-nav-label">排版模板</span>
              <span v-if="layoutTemplates.length" class="sidebar-nav-badge">{{ layoutTemplates.length }}</span>
            </span>
          </button>

          <button
            v-if="documentId && !templatesPageOpen"
            class="sidebar-nav-row"
            :class="{ 'is-active': outlineOpen }"
            type="button"
            data-tooltip="文档目录 (Ctrl+B)"
            aria-label="展开或收起文档目录"
            :aria-expanded="outlineOpen"
            @click="outlineOpen = !outlineOpen; closeSidebarDrawer()"
          >
            <span class="sidebar-nav-icon"><ListTree :size="17" /></span>
            <span class="sidebar-nav-tail">
              <span class="sidebar-nav-label">文档目录</span>
            </span>
          </button>
        </nav>

        <div class="sidebar-history-section" :inert="!sidebarOpen">
          <div class="sidebar-history-inner">
            <div class="sidebar-section-header">
              <span>文稿</span>
              <span class="sidebar-doc-count">{{ documents.length }}</span>
            </div>

            <label v-if="documents.length" class="sidebar-search">
              <Search :size="13" />
              <input
                v-model="searchQuery"
                type="search"
                :tabindex="sidebarOpen ? 0 : -1"
                placeholder="筛选文稿…"
                aria-label="筛选文稿"
              />
            </label>

            <div class="sidebar-doc-scroll">
              <div v-if="unreadableDocumentCount" class="sidebar-empty" role="status">
                <p>{{ unreadableDocumentCount }} 份文稿暂不可打开，原文件未改动。</p>
              </div>
              <div v-if="searchQuery.trim() && !groupedSidebarDocuments.length" class="sidebar-empty" role="status">
                <p>未找到“{{ searchQuery.trim() }}”</p>
                <button class="button button-text" type="button" @click="searchQuery = ''">清空搜索</button>
              </div>

              <div v-else-if="!documents.length" class="sidebar-empty">
                <p>暂无文稿</p>
              </div>

              <div v-else class="sidebar-doc-groups">
                <section
                  v-for="group in groupedSidebarDocuments"
                  :key="group.label"
                  class="sidebar-doc-group"
                >
                  <h3 class="sidebar-group-label">{{ group.label }}</h3>
                  <ul class="sidebar-doc-list">
                    <li
                      v-for="doc in group.items"
                      :key="doc.id"
                      class="sidebar-doc-item"
                      :class="{ 'is-active': documentId === doc.id && !templatesPageOpen }"
                    >
                      <button
                        class="sidebar-doc-btn"
                        type="button"
                        :disabled="documentBusy || deletingId === doc.id"
                        :title="doc.name"
                        @click="openSidebarDocument(doc.id)"
                      >
                        <span
                          class="sidebar-doc-icon"
                          :class="{
                            'is-busy': documentId === doc.id && aiBusy,
                            'is-dirty': documentId === doc.id && dirty && !aiBusy,
                          }"
                        >
                          <FileText :size="14" />
                        </span>
                        <span class="sidebar-doc-copy">
                          <span class="sidebar-doc-title">{{ displayDocName(doc.name) }}</span>
                          <span class="sidebar-doc-meta">{{ formatSidebarMeta(doc) }}</span>
                        </span>
                      </button>

                      <button
                        class="sidebar-doc-delete"
                        type="button"
                        :disabled="documentBusy || Boolean(deletingId)"
                        :aria-label="`永久删除 ${displayDocName(doc.name)}`"
                        title="永久删除文稿"
                        @click.stop="requestDeleteDocument(doc)"
                      >
                        <LoaderCircle v-if="deletingId === doc.id" :size="13" class="spin" />
                        <Trash2 v-else :size="13" />
                      </button>
                    </li>
                  </ul>
                </section>
              </div>
            </div>
          </div>
        </div>

        <footer class="sidebar-footer">
          <button
            class="sidebar-nav-row is-footer-row"
            type="button"
            :data-tooltip="theme === 'light' ? '切换深色模式' : '切换浅色模式'"
            :aria-label="theme === 'light' ? '切换深色模式' : '切换浅色模式'"
            @click="toggleTheme"
          >
            <span class="sidebar-nav-icon">
              <Moon v-if="theme === 'light'" :size="17" />
              <Sun v-else :size="17" />
            </span>
            <span class="sidebar-nav-tail">
              <span class="sidebar-nav-label">{{ theme === 'light' ? '深色模式' : '浅色模式' }}</span>
            </span>
          </button>

          <button
            class="sidebar-nav-row is-footer-row"
            :class="{ 'is-unconfigured': !modelConfigured }"
            type="button"
            :data-tooltip="modelConfigured ? `模型：${modelName}` : '配置模型服务'"
            aria-label="模型服务设置"
            @click="settingsOpen = true"
          >
            <span class="sidebar-nav-icon" :class="{ 'is-accent-dot': !modelConfigured }">
              <Settings :size="17" />
            </span>
            <span class="sidebar-nav-tail">
              <span class="sidebar-nav-label">{{ modelConfigured ? modelName : '配置模型' }}</span>
            </span>
          </button>
        </footer>
      </div>
    </div>

    <!-- 2. 右侧主内容区 -->
    <div class="main-column" :inert="sidebarDrawerOpen">

      <div
        v-if="errorMessage || (previewSyncFailed && !aiBusy && !refreshingAfterTask)"
        class="workspace-error"
        role="alert"
      >
        <TriangleAlert :size="15" />
        <span>{{ errorMessage || '已保存的工作稿尚未加载到编辑器' }}</span>
        <button
          v-if="previewSyncFailed && !aiBusy && !refreshingAfterTask"
          class="button button-quiet button-compact"
          type="button"
          @click="retryPreview"
        >
          重新同步文档
        </button>
        <button
          v-if="errorMessage"
          class="icon-button-compact"
          type="button"
          aria-label="关闭错误"
          @click="errorMessage = ''"
        >
          <X :size="14" />
        </button>
      </div>

      <!-- 移动端模板页顶部抽屉入口 -->
      <header v-if="isMobile && templatesPageOpen" class="mobile-chrome-bar">
        <button
          class="icon-button-compact"
          type="button"
          aria-label="展开文稿列表与导航"
          :aria-expanded="sidebarDrawerOpen"
          aria-controls="studio-sidebar"
          @click="toggleSidebar"
        >
          <PanelLeftOpen :size="18" />
        </button>
        <span class="mobile-chrome-title">排版模板</span>
        <button
          v-if="documentId"
          class="button button-quiet button-compact"
          type="button"
          @click="switchToDocumentView"
        >
          返回文稿
        </button>
      </header>

      <!-- A. 独立排版模板页面（首次打开后 v-show 保活，切回文稿对照不丢编辑草稿） -->
      <LayoutTemplatesPage
        v-if="templatesPageMounted"
        v-show="templatesPageOpen"
        ref="templatesPageRef"
        :templates="layoutTemplates"
        :loading="templatesLoading"
        :initial-template-id="editingTemplateId"
        :active-doc-id="documentId"
        :active-doc-name="documentId ? fileName : ''"
        :active-doc-revision="revision"
        :active-doc-dirty="needsSave"
        :read-active-doc="readTemplateSource"
        @back="switchToDocumentView"
        @saved="handleTemplateSaved"
        @deleted="handleTemplateDeleted"
        @apply="selectLayoutTemplate"
      />

      <!-- B. 纯净首页视图：居中对话起草台（历史文稿统一收纳在左侧边栏） -->
      <section v-if="!documentId && !templatesPageOpen" class="home-stage">

        <header v-if="isMobile" class="mobile-chrome-bar">
          <button
            class="icon-button-compact"
            type="button"
            aria-label="展开文稿列表与导航"
            :aria-expanded="sidebarDrawerOpen"
            aria-controls="studio-sidebar"
            @click="toggleSidebar"
          >
            <PanelLeftOpen :size="18" />
          </button>
          <span class="mobile-chrome-brand">
            <StudioBrand :size="19" />
            <span>文序</span>
          </span>
        </header>

        <div class="home-content is-pure-center">
          <div class="home-hero-zone">
            <div class="home-hero-heading">
              <StudioMascot :size="isMobile ? 31 : 38" :excited="homeLaunching" />
              <h1 class="home-hero-title">把文稿交给文序</h1>
            </div>

            <form
              ref="homeComposerCardRef"
              class="home-composer-card"
              :class="{ 'is-launching': homeLaunching }"
              @submit.prevent="submitHomeComposer"
            >
              <div class="home-file-grid">
                <HomeDocumentSlot
                  v-slot:action
                  label="待修改文档"
                  action="选择文档"
                  hint="或拖入 DOCX"
                  variant="source"
                  :file="homeFile"
                  :error="homeFileErrors.source"
                  :disabled="homeLaunching || documentBusy"
                  @choose="attachHomeFile($event)"
                  @remove="homeFile = null; homeFileErrors.source = ''"
                  @invalid="invalidHomeDrop('source')"
                >
                  <button
                    class="slot-head-link"
                    type="button"
                    :disabled="homeLaunching || documentBusy"
                    @click="openBlankDocument"
                  >
                    <Plus :size="12" aria-hidden="true" />
                    <span>新建空白文稿</span>
                  </button>
                </HomeDocumentSlot>

                <HomeDocumentSlot
                  v-slot:action
                  label="排版模板"
                  action="上传样稿"
                  hint="本机暂存，供校排和续做"
                  variant="reference"
                  :file="homeSampleFile"
                  :alternative="homeTemplate"
                  :error="homeFileErrors.reference"
                  :disabled="homeLaunching || documentBusy"
                  @choose="attachHomeFile($event, true)"
                  @remove="homeSampleFile = null; homeTemplate = null; homeFileErrors.reference = ''"
                  @invalid="invalidHomeDrop('reference')"
                >
                  <div ref="homeTemplatePickerRef" class="template-picker-anchor">
                    <button
                      class="slot-head-link is-picker"
                      :class="{ 'is-picked': Boolean(homeTemplate) || homeTemplatePickerOpen }"
                      type="button"
                      :disabled="homeLaunching"
                      :aria-expanded="homeTemplatePickerOpen"
                      @click="toggleHomeTemplatePicker"
                    >
                      <LayoutTemplateIcon :size="16" aria-hidden="true" />
                      <span>从模板库选择</span>
                      <ChevronDown :size="12" class="picker-caret" :class="{ 'is-open': homeTemplatePickerOpen }" aria-hidden="true" />
                    </button>

                    <Transition name="menu-pop">
                      <div
                        v-if="homeTemplatePickerOpen"
                        class="template-picker-popover is-downward"
                        role="dialog"
                        aria-label="选择要引用的排版模板"
                      >
                        <header class="template-picker-head">
                          <span>引用模板</span>
                          <button class="button button-text" type="button" @click="openTemplateManager()">
                            <span>管理模板</span>
                          </button>
                        </header>
                        <div class="template-picker-body">
                          <p v-if="templatesLoading && !layoutTemplates.length" class="template-picker-empty" role="status">
                            正在读取模板…
                          </p>
                          <div v-else-if="!filteredHomeTemplates.length" class="template-picker-empty">
                            <p>{{ homeTemplateFilter ? `未找到匹配“${homeTemplateFilter}”的模板` : '暂无模板' }}</p>
                          </div>
                          <ul v-else class="template-picker-list">
                            <li v-for="(tpl, idx) in filteredHomeTemplates" :key="tpl.id">
                              <button
                                type="button"
                                class="template-picker-item"
                                :class="{
                                  'is-selected': homeTemplate?.id === tpl.id,
                                  'is-highlighted': idx === homeTemplateIndex,
                                }"
                                @mouseenter="homeTemplateIndex = idx"
                                @click="selectHomeTemplate(tpl)"
                              >
                                <span class="template-picker-main">
                                  <strong :title="tpl.name">{{ tpl.name }}</strong>
                                  <small>{{ summarizeTemplateHuman(tpl) }}</small>
                                </span>
                                <span v-if="homeTemplate?.id === tpl.id" class="template-picker-right">
                                  <Check :size="13" class="template-picker-check" />
                                </span>
                              </button>
                            </li>
                          </ul>
                        </div>
                      </div>
                    </Transition>
                  </div>
                </HomeDocumentSlot>
              </div>

              <div class="home-prompt-panel">
                <div class="home-prompt-head">
                  <MessageSquare :size="20" aria-hidden="true" />
                  <label for="home-format-request" class="home-request-label">排版要求</label>
                </div>

                <div class="home-prompt-body">
                  <textarea
                    id="home-format-request"
                    ref="homeComposerTextareaRef"
                    v-model="homePrompt"
                    class="home-composer-textarea"
                    rows="3"
                    :placeholder="homeSampleFile || homeTemplate ? '可留空' : '例如：正文用宋体小四，标题自动编号。'"
                    :readonly="homeLaunching"
                    @input="onHomeInputUpdate"
                    @keydown="onHomeComposerKeydown"
                  />

                  <div class="home-composer-bar">
                    <span v-if="homePrompt.trim()" class="home-prompt-example">例如：正文用宋体小四，标题自动编号。</span>
                    <button
                      class="button button-primary home-submit-btn"
                      type="submit"
                      :disabled="!canSubmitHome"
                    >
                      <AgentActivityIndicator v-if="homeLaunching" :size="14" />
                      <span>{{ homeActionLabel }}</span>
                      <Send v-if="!homeLaunching" :size="15" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            </form>
          </div>
        </div>
      </section>

      <!-- C. 文档编辑与智能体校排工作台（切至模板页时 v-show 保活不丢编辑状态） -->
      <section v-if="documentId" v-show="!templatesPageOpen" ref="workspaceRootRef" class="main-column">
        <header class="doc-topbar">
          <div class="doc-topbar-left">
            <button
              v-if="isMobile"
              class="icon-button-compact"
              type="button"
              aria-label="展开文稿列表与导航"
              :aria-expanded="sidebarDrawerOpen"
              aria-controls="studio-sidebar"
              @click="toggleSidebar"
            >
              <PanelLeftOpen :size="17" />
            </button>

            <button
              v-if="isMobile"
              class="icon-button-compact"
              :class="{ 'is-active': outlineOpen }"
              type="button"
              aria-label="展开文档目录"
              @click="outlineOpen = !outlineOpen"
            >
              <ListTree :size="17" />
            </button>

            <button
              v-if="!isMobile"
              class="button button-text doc-back-btn"
              type="button"
              title="关闭当前文档并返回主页"
              @click="goHome"
            >
              <ArrowLeft :size="15" />
              <span>返回</span>
            </button>

            <div class="doc-name-pill">
              <span class="doc-title" :title="fileName">{{ fileName }}</span>
              <span v-if="dirty" class="doc-dirty-dot" title="有未保存更改" />
            </div>
          </div>

          <div class="doc-topbar-right">
            <!-- 移动端文稿 / 校排双视图快捷切换 -->
            <div v-if="isMobile" class="mobile-pane-switch" role="tablist" aria-label="切换文稿与校排">
              <button
                type="button"
                role="tab"
                :aria-selected="mobileDocPane === 'editor'"
                :class="{ 'is-active': mobileDocPane === 'editor' }"
                @click="mobileDocPane = 'editor'"
              >
                文稿
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="mobileDocPane === 'assistant'"
                :class="{ 'is-active': mobileDocPane === 'assistant' }"
                @click="mobileDocPane = 'assistant'"
              >
                <span>校排</span>
                <span v-if="aiBusy" class="mobile-pane-dot" aria-hidden="true" />
              </button>
            </div>

            <button
              class="button button-compact doc-save-btn"
              :class="needsSave ? 'button-primary' : 'button-quiet'"
              type="button"
              title="保存文档 (Ctrl+S)"
              :disabled="!needsSave || editingBlocked"
              @click="saveFile"
            >
              <LoaderCircle v-if="saving" :size="13" class="spin" />
              <span class="hide-on-xs">{{ saving ? '保存中' : needsSave ? '保存' : '已保存' }}</span>
            </button>

            <button
              class="button button-quiet button-compact hide-on-mobile"
              type="button"
              :title="dirty && !isBlankDraft ? '保存并导出 DOCX' : '导出 DOCX'"
              :disabled="exportBlocked || exporting"
              @click="exportFile"
            >
              <ArrowDownToLine :size="13" />
              <span>{{ exporting ? '正在导出…' : dirty && !isBlankDraft ? '保存并导出' : '导出' }}</span>
            </button>

            <div v-if="isMobile || dirty" ref="menuAnchorRef" class="menu-anchor">
              <button
                class="icon-button-compact"
                type="button"
                aria-label="更多选项"
                title="更多选项"
                :aria-expanded="menuOpen"
                @click="menuOpen = !menuOpen"
              >
                <MoreHorizontal :size="16" />
              </button>
              <Transition name="menu-pop">
                <div v-if="menuOpen" class="menu-popover" role="menu">
                  <button
                    v-if="isMobile"
                    class="button"
                    type="button"
                    role="menuitem"
                    :disabled="exportBlocked || exporting"
                    @click="closeMenu(); exportFile()"
                  >
                    <ArrowDownToLine :size="14" />
                    <span>{{ dirty && !isBlankDraft ? '保存并导出 DOCX' : '导出 DOCX' }}</span>
                  </button>
                  <button
                    v-if="dirty"
                    class="button"
                    type="button"
                    role="menuitem"
                    :disabled="closingBlocked"
                    @click="discardChanges(); closeMenu()"
                  >
                    <Undo2 :size="14" />
                    <span>放弃未保存修改</span>
                  </button>
                  <button
                    v-if="isMobile"
                    class="button"
                    type="button"
                    role="menuitem"
                    @click="goHome"
                  >
                    <ArrowLeft :size="14" />
                    <span>返回首页</span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>
        </header>

        <!-- 独立并列三区：目录列 + 隔离编辑器画布 + 可左右拖拽缩放的右侧校排栏 -->
        <div
          class="doc-workspace"
          :class="{
            'outline-hidden': !outlineOpen,
            'is-resizing': resizingAssistant,
            'mobile-pane-editor': isMobile && mobileDocPane === 'editor',
            'mobile-pane-assistant': isMobile && mobileDocPane === 'assistant',
          }"
          :style="isMobile ? undefined : { '--assistant-width': `${assistantWidth}px` }"
        >
          <div
            v-if="isCompactViewport && outlineOpen"
            class="outline-drawer-backdrop"
            aria-hidden="true"
            @click="outlineOpen = false"
          />

          <aside class="doc-outline-pane" aria-label="文档目录">
            <header class="outline-pane-header">
              <span>文档目录</span>
              <button
                class="icon-button-compact"
                type="button"
                aria-label="收起目录"
                title="收起目录 (Ctrl+B)"
                @click="outlineOpen = false"
              >
                <X :size="14" />
              </button>
            </header>
            <div id="document-navigation" ref="outlineTargetRef" class="docx-editor" />
          </aside>

          <div
            class="editor-stage"
            :aria-busy="aiBusy || refreshingAfterTask || documentBusy"
            @pointerdown.capture="guardEditorInput"
            @beforeinput.capture="guardEditorInput"
            @keydown.capture="guardEditorInput"
            @paste.capture="guardEditorInput"
            @cut.capture="guardEditorInput"
            @drop.capture="guardEditorInput"
            @click.capture="guardEditorInput"
            @dblclick.capture="guardEditorInput"
            @compositionstart.capture="guardEditorInput"
          >
            <div
              ref="editorFrameRef"
              class="editor-frame"
              :class="{
                'is-ai-processing': aiBusy || refreshingAfterTask,
              }"
            >
              <div v-if="aiBusy || refreshingAfterTask" class="editor-processing-bar" aria-hidden="true" />

              <div v-if="documentBusy" class="editor-loading" role="status">
                <div class="loading-lines"><i /><i /><i /></div>
                <p>正在同步文档…</p>
              </div>

              <DocxEditor
                v-if="!documentBusy"
                :key="documentKey"
                ref="editorRef"
                :document="documentData"
                :title="fileName"
                :rulers="false"
                :navigation="false"
                :color-mode="theme"
                :i18n="zhCN"
                :mode="editingBlocked ? 'view' : 'edit'"
                locale="zh-CN"
              >
                <template #toolbarOverrides>
                  <DocxEditor.Toolbar.Slot slot-id="styles.style">
                    <StudioStylePicker :catalog="styleCatalog" :actions-disabled="editingBlocked || needsSave" @edit="openStyleEdit" />
                  </DocxEditor.Toolbar.Slot>
                </template>
                <template #titleBarLeft>
                  <Teleport v-if="outlineTargetRef" :to="outlineTargetRef">
                    <DocumentOutline :file-name="fileName" />
                  </Teleport>
                </template>
              </DocxEditor>

              <AgentCursor
                :active="agentCursorActive"
                :block-id="agentBlockId"
                :block-ids="agentBlockIds"
                :action-text="agentActionText"
                :snippet-text="agentSnippet"
                :frame-element="editorFrameRef"
              />
            </div>
          </div>

          <!-- 右侧校排智能体边栏（左边缘支持左右拖拽调宽 + 快捷宽窄切换） -->
          <aside class="assistant-panel">
            <div
              v-if="!isMobile"
              class="assistant-resizer"
              :class="{ 'is-active': resizingAssistant }"
              role="separator"
              aria-orientation="vertical"
              aria-label="左右拖动调整对话区宽度"
              :aria-valuenow="assistantWidth"
              :aria-valuemin="MIN_ASSISTANT_WIDTH"
              :aria-valuemax="maxAssistantWidth"
              tabindex="0"
              title="左右拖动调整宽度 · 双击恢复默认"
              @pointerdown="onAssistantResizeStart"
              @pointermove="onAssistantResizeMove"
              @pointerup="onAssistantResizeEnd"
              @pointercancel="onAssistantResizeEnd"
              @dblclick="resetAssistantWidth"
              @keydown="onAssistantResizerKeydown"
            />
            <header class="panel-header-integrated">
              <h2 class="assistant-title">校排</h2>

            </header>

            <div class="assistant-tab-body">
              <ChatMessages
                id="chat-panel"
                class="chat-scroll"
                :lines="chatLines"
                :busy="aiBusy"
                :has-document="Boolean(documentId)"
                @select-preset="applyPresetPrompt"
              />

              <div v-if="pendingTask && !lastTemplateTask && !aiBusy && !refreshingAfterTask" class="pending-task-banner">
                <button type="button" class="button button-quiet button-compact" :disabled="Boolean(sendBlockedReason) || dirty" @click="resumeTask">
                  继续处理上次未完成项
                </button>
              </div>

              <LayoutTemplateResult
                v-if="lastTemplateTask"
                :result="lastTemplateTask"
                :disabled="Boolean(sendBlockedReason) || dirty"
                @resume="resumeTemplateTask"
              />
              <form class="agent-composer" @submit.prevent="handleSendMessage">
                <div class="composer-inner">
                  <div v-if="selectionContext || selectedSample || selectedTemplate" class="composer-context">
                    <Transition name="pill-fade">
                      <div v-if="selectionContext" class="selection-context-chip" role="status">
                        <span class="selection-tag">
                          {{ selectionContext.paragraphIndex !== undefined ? `第 ${selectionContext.paragraphIndex + 1} 段` : '已选中' }}
                        </span>
                        <span class="selection-text" :title="selectionContext.text">“{{ selectionContext.text }}”</span>
                        <button
                          class="selection-clear"
                          type="button"
                          aria-label="取消选中范围"
                          @click="clearSelectionContext"
                        >
                          <X :size="11" />
                        </button>
                      </div>
                    </Transition>

                    <div v-if="selectedSample" class="selection-context-chip template-ref-chip" role="status">
                      <span class="selection-tag">本次样板</span>
                      <span class="selection-text" :title="selectedSample.name">{{ selectedSample.name }}</span>
                      <button type="button" class="selection-clear" aria-label="移除本次样板" @click="selectedSample = null"><X :size="11" /></button>
                    </div>
                    <Transition name="pill-fade">
                      <div v-if="selectedTemplate" class="selection-context-chip template-ref-chip" role="status">
                        <span class="selection-tag">引用模板</span>
                        <button
                          type="button"
                          class="template-ref-name-btn"
                          :title="`点击编辑模板「${selectedTemplate.name}」`"
                          @click="openTemplateManager(selectedTemplate.id)"
                        >
                          {{ selectedTemplate.name }}
                        </button>
                        <button class="selection-clear" type="button" aria-label="移除本次模板" @click="selectedTemplate = null">
                          <X :size="11" />
                        </button>
                      </div>
                    </Transition>
                  </div>
                  <textarea
                    id="chat-input"
                    v-model="chatInput"
                    aria-label="输入排版要求"
                    :aria-describedby="!aiBusy && sendBlockedReason && documentId ? 'composer-blocked-reason' : undefined"
                    rows="2"
                    :placeholder="
                      selectedTemplate
                        ? '补充排版要求，或直接应用模板…'
                        : selectionContext
                          ? '输入针对选中内容的修改要求…'
                          : '输入排版要求，或 @ 引用模板…'
                    "
                    @input="onChatInputUpdate"
                    @keydown="onComposerKeydown"
                  />
                  <div v-if="!aiBusy && sendBlockedReason && documentId" id="composer-blocked-reason" class="composer-blocked-note" role="status">
                    {{ sendBlockedReason }}
                  </div>
                  <div class="composer-toolbar">
                    <span class="composer-key-hint" aria-hidden="true">Shift + Enter 换行</span>
                    <div class="composer-tools-right">
                      <div ref="templatePickerAnchorRef" class="template-picker-anchor">
                        <button
                          class="button button-quiet button-compact composer-template-button"
                          :class="{ 'is-picked': Boolean(selectedTemplate) || templatePickerOpen }"
                          type="button"
                          :disabled="!documentId || aiBusy"
                          aria-label="引用排版模板"
                          :aria-expanded="templatePickerOpen"
                          @click="toggleTemplatePicker"
                        >
                          <LayoutTemplateIcon :size="13" aria-hidden="true" />
                          <span>模板</span>
                        </button>

                        <Transition name="menu-pop">
                          <div
                            v-if="templatePickerOpen"
                            class="template-picker-popover"
                            role="dialog"
                            aria-label="选择要引用的排版模板"
                          >
                            <header class="template-picker-head">
                              <span>引用模板</span>
                              <button
                                class="button button-text"
                                type="button"
                                @click="openTemplateManager()"
                              >
                                <span>管理模板</span>
                              </button>
                            </header>

                            <div class="template-picker-body">
                              <p v-if="templatesLoading && !layoutTemplates.length" class="template-picker-empty" role="status">
                                正在读取模板…
                              </p>
                              <div v-else-if="!filteredPickerTemplates.length" class="template-picker-empty">
                                <p>{{ templateSlashFilter ? `未找到匹配“${templateSlashFilter}”的模板` : '暂无模板' }}</p>
                              </div>
                              <ul v-else class="template-picker-list">
                                <li v-for="(tpl, tplIdx) in filteredPickerTemplates" :key="tpl.id">
                                  <button
                                    type="button"
                                    class="template-picker-item"
                                    :class="{
                                      'is-selected': selectedTemplate?.id === tpl.id,
                                      'is-highlighted': tplIdx === templatePickerIndex,
                                    }"
                                    @mouseenter="templatePickerIndex = tplIdx"
                                    @click="selectLayoutTemplate(tpl)"
                                  >
                                    <span class="template-picker-main">
                                      <strong :title="tpl.name">{{ tpl.name }}</strong>
                                      <small>{{ summarizeTemplateHuman(tpl) }}</small>
                                    </span>
                                    <span v-if="selectedTemplate?.id === tpl.id" class="template-picker-right">
                                      <Check :size="13" class="template-picker-check" />
                                    </span>
                                  </button>
                                </li>
                              </ul>
                            </div>
                          </div>
                        </Transition>
                      </div>
                      <button
                        v-if="aiBusy"
                        class="send-button stop-button"
                        type="button"
                        :title="pausing ? '正在暂停' : '暂停处理'"
                        :aria-label="pausing ? '正在暂停' : '暂停处理'"
                        :disabled="pausing"
                        @click="pauseTask"
                      >
                        <Square :size="12" />
                      </button>
                      <button
                        v-else
                        class="send-button"
                        :class="{ 'is-template-send': selectedTemplate || selectedSample }"
                        type="submit"
                        :disabled="(!chatInput.trim() && !selectedTemplate && !selectedSample) || Boolean(documentId && sendBlockedReason)"
                        :title="sendBlockedReason || (selectedSample ? '按样板校排' : selectedTemplate ? '应用模板' : '发送')"
                        :aria-label="selectedSample ? '按样板校排' : selectedTemplate ? '应用模板' : '发送'"
                      >
                        <span v-if="selectedSample">按样板校排</span>
                        <span v-else-if="selectedTemplate">应用模板</span>
                        <Send v-else :size="13" />
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            </div>
          </aside>
        </div>
      </section>
    </div>

    <!-- 全屏拖拽落纸感应 -->
    <Transition name="pill-fade">
      <div v-if="stageDragOver" class="drop-veil" aria-hidden="true">
        <div class="drop-veil-inner">
          <FileUp :size="28" class="drop-veil-icon" />
          <strong>
            {{
              templatesPageOpen
                ? '松开以提取样板 .docx'
                : !documentId
                  ? '松开以附加到对话'
                  : '松开以导入 .docx'
            }}
          </strong>
        </div>
      </div>
    </Transition>

    <!-- 模型设置弹窗 -->
    <StudioStyleDialog :edit="styleEdit" :commit="commitStyleChange" @close="styleEdit = null" />

    <WorkspaceSettingsDialogs
      v-model:settings-open="settingsOpen"
      v-model:model-base-url="modelBaseUrl"
      v-model:model-name="modelName"
      v-model:model-api-key="modelApiKey"
      v-model:delete-dialog-open="deleteDialogOpen"
      :model-configured="modelConfigured"
      :settings-saving="settingsSaving"
      :deleting-id="deletingId"
      :delete-name="deleteTarget ? displayDocName(deleteTarget.name) : null"
      @save-settings="saveModelSettings"
      @confirm-delete="confirmDeleteDocument"
    />

    <!-- 返回前未保存确认弹窗 -->
    <dialog
      ref="closeDialog"
      class="close-document-dialog"
      aria-labelledby="close-document-title"
      @cancel="saving && $event.preventDefault()"
      @click="(e) => { if (!saving && e.target === closeDialog) closeDialog?.close() }"
    >
      <h2 id="close-document-title">{{ switchAfterClose ? '切换文稿前保存修改？' : '返回前保存修改？' }}</h2>
      <p>“{{ fileName }}”有未保存的修改。</p>
      <p v-if="errorMessage" role="alert" class="error-note">{{ errorMessage }}</p>
      <div class="settings-actions">
        <button class="button button-quiet" type="button" :disabled="saving" @click="closeDialog?.close()">取消</button>
        <button class="button button-quiet" type="button" :disabled="saving" @click="finishClose">不保存</button>
        <button class="button button-primary" type="button" :disabled="saving" @click="saveAndClose">
          {{ saving ? '正在保存…' : switchAfterClose ? '保存并切换' : '保存并返回' }}
        </button>
      </div>
    </dialog>
  </main>
</template>
