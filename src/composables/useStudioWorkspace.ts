import { createWorkspaceDocumentIO, type DirectoryPreviewUpdate } from './workspace-document-io'
import { applyAgentActivity, applyReplyTextEvent } from './workspace-reply-stream'
import { bodyStoryRoot, storyParagraphs, paragraphTextOf, paraIdOf } from '@docx-editor.dev/core/store'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import type { DocxEditorRef } from '@docx-editor.dev/vue'
import { createBlankDocumentBytes } from '../../shared/blank-document.mjs'
import type { DocumentMeta, ChatLine } from '../types'
import { consumeEvents } from '../lib/api'
import type { useWorkspaceRequests } from './useWorkspaceRequests'
import { createDraftRefreshQueue } from '../lib/editor-events'
import { readStyleCatalog, type StyleCatalog } from '../lib/document-style-catalog'
import type { LayoutTemplate, SampleTemplate, TemplateDecision, TemplatePageDecision, TemplateTaskResult } from '../layoutTemplates'

export type SelectionContext = {
  text: string
  paragraphIndex?: number
  exact?: { index: number; paragraph: string; text: string }
}

const blankDraftId = 'local-blank-draft'
const docxContentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export function useStudioWorkspace(requests: ReturnType<typeof useWorkspaceRequests>, options?: {
  isDocumentViewActive?: () => boolean
  getEditorFrame?: () => HTMLElement | null
  onAccountRequired?: (status: number) => void
  onTaskSettled?: () => void
}) {
  const { api, fetchWorkspace } = requests
  const navigationReady = ref(false)
  onMounted(() => {
    navigationReady.value = true
  })

  const editorRef = ref<DocxEditorRef | null>(null)
  const inputRef = ref<HTMLInputElement | null>(null)
  const documentData = shallowRef<ArrayBuffer | 'blank'>('blank')
  const styleCatalog = shallowRef<StyleCatalog>(new Map())
  const documentKey = ref(0)
  const documents = ref<DocumentMeta[]>([])
  const unreadableDocumentCount = ref(0)
  const documentId = ref('')
  const fileName = ref('未打开文档')
  const revision = ref(0)
  const previewRevision = ref(0)
  const directoryPreviewUpdate = shallowRef<DirectoryPreviewUpdate | null>(null)
  const dirty = ref(false)
  const isBlankDraft = computed(() => documentId.value === blankDraftId)
  const needsSave = computed(() => isBlankDraft.value || dirty.value)
  const saving = ref(false)
  const deletingId = ref('')
  const aiBusy = ref(false)
  const documentBusy = ref(false)
  const refreshingAfterTask = ref(false)
  let editGeneration = 0
  const modelConfigured = ref(false)
  const backendReady = ref(false)
  const nativeTocPageCacheReady = ref(false)
  const assistantOpen = ref(true)
  const recentOpen = ref(false)
  const settingsOpen = ref(false)
  const modelName = ref('gpt-4o-mini')
  const modelBaseUrl = ref('https://api.openai.com/v1')
  const modelApiKey = ref('')
  const settingsSaving = ref(false)
  const errorMessage = ref('')
  const closeDialog = ref<HTMLDialogElement | null>(null)
  const switchAfterClose = ref<string | null>(null)
  const previewBehind = computed(
    () => Boolean(documentId.value) && previewRevision.value !== revision.value,
  )
  const closingBlocked = computed(
    () =>
      aiBusy.value ||
      saving.value ||
      documentBusy.value ||
      refreshingAfterTask.value ||
      previewBehind.value,
  )
  const chatInput = ref('')
  const layoutTemplates = ref<LayoutTemplate[]>([])
  const templatesLoading = ref(false)
  const selectedTemplate = ref<LayoutTemplate | null>(null)
  const selectedSample = ref<SampleTemplate | null>(null)
  let importedHomeFile: { file: File; id: string } | null = null
  const lastTemplateTask = ref<TemplateTaskResult | null>(null)
  const previewSyncFailed = ref(false)
  const pausing = ref(false)
  const selectionContext = ref<SelectionContext | null>(null)
  const agentBlockId = ref('')
  const agentBlockIds = ref<string[]>([])
  const agentSnippet = ref('')
  const agentActionText = ref('')
  const agentCursorActive = computed(
    () =>
      (aiBusy.value || refreshingAfterTask.value) &&
      Boolean(agentBlockIds.value.length || agentBlockId.value),
  )

  function clearAgentCursor() {
    agentBlockId.value = ''
    agentBlockIds.value = []
    agentSnippet.value = ''
    agentActionText.value = ''
  }

  function applyChangeTargetsToEditor(indices?: number[], summary?: string) {
    if (!indices?.length) return
    const editor = editorRef.value?.getEditor() as any
    const part = editor?.surface?.session?.part?.()
    const root = part && bodyStoryRoot(part)
    const paragraphs = root ? storyParagraphs(root) : []
    const ids = Array.from(
      new Set(
        indices
          .map((index) => paragraphs[index]?.id)
          .filter((id): id is string => Boolean(id)),
      ),
    )
    if (!ids.length) return
    agentBlockIds.value = ids
    agentBlockId.value = ids[0]!
    const firstText = (part && paragraphTextOf(part, ids[0]!)) || ''
    agentActionText.value =
      summary || firstText.trim().slice(0, 32) || '正在排版'
    agentSnippet.value =
      ids.length > 1 ? `共 ${ids.length} 个区域` : '当前段落'
  }

  function clearSelectionContext() {
    selectionContext.value = null
  }

  async function retryPreview() {
    if (!documentId.value || !previewBehind.value || aiBusy.value || refreshingAfterTask.value || dirty.value) return
    refreshingAfterTask.value = true
    errorMessage.value = ''
    try {
      await refreshMetadataOnly(documentId.value)
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '文档同步失败'
    } finally {
      refreshingAfterTask.value = false
    }
  }

  const messagesByDocument = ref<Record<string, ChatLine[]>>({})
  let stopEditorChange: (() => void) | null = null
  let stopSelectionChange: (() => void) | null = null

  watch(
    editorRef,
    (handle) => {
      stopEditorChange?.()
      stopSelectionChange?.()
      const editor = handle?.getEditor() as any
      stopEditorChange =
        editor?.on('change', (change: any) => {
          if (!change.source) markDirty()
        }) || null
      stopSelectionChange =
        editor?.on('selectionChange', (snapshot: any) => {
          if (aiBusy.value || documentBusy.value || !editor) return
          if (!snapshot || snapshot.selectionCollapsed) {
            selectionContext.value = null
            return
          }
          try {
            const raw = String(editor.query?.({ type: 'selectedText' }) || '').trim()
            if (!raw) {
              selectionContext.value = null
              return
            }
            let paragraphIndex: number | undefined
            const fromBlockId = snapshot.selection?.from?.blockId || snapshot.selection?.from?.paraId
            const part = editor.surface?.session?.part?.()
            const root = part && bodyStoryRoot(part)
            if (root && part) {
              const paragraphs = storyParagraphs(root)
              if (fromBlockId) {
                const idx = paragraphs.findIndex((node) => node.id === fromBlockId)
                if (idx >= 0) paragraphIndex = idx
              }
              if (paragraphIndex === undefined) {
                const snippet = raw.slice(0, 24)
                const idx = paragraphs.findIndex((node) =>
                  (paragraphTextOf(part, node.id) || '').includes(snippet),
                )
                if (idx >= 0) paragraphIndex = idx
              }
            }
            selectionContext.value = {
              text: raw.replace(/\s+/g, ' ').slice(0, 80),
              paragraphIndex,
            }
            const selected = currentStyleParagraph()
            if (selected && selected.text.length <= 12000 && raw.length <= 500) {
              selectionContext.value.exact = { index:selected.index, paragraph:selected.text, text:raw }
            }
          } catch {
            selectionContext.value = null
          }
        }) || null
    },
    { flush: 'post' },
  )

  onUnmounted(() => {
    stopEditorChange?.()
    stopSelectionChange?.()
  })

  const current = computed(() =>
    documents.value.find((d) => d.id === documentId.value),
  )
  const pendingTask = computed(() => current.value?.activeTask)
  const editingBlocked = computed(() => closingBlocked.value || pendingTask.value?.state === 'running')
  const exportBlocked = computed(() => {
    const update = directoryPreviewUpdate.value
    const directoryOnly = update?.id === documentId.value &&
      update.from === previewRevision.value && update.to === revision.value && !dirty.value
    return !documentId.value || candidateShown.value === documentId.value || saving.value || documentBusy.value || refreshingAfterTask.value ||
      (previewBehind.value && !directoryOnly) || (dirty.value && editingBlocked.value)
  })

  const chatLines = computed(
    () => messagesByDocument.value[documentId.value] || [],
  )
  const sendBlockedReason = computed(() => {
    if (aiBusy.value) return '正在处理，可先输入下一条需求'
    if (documentBusy.value || refreshingAfterTask.value || previewBehind.value)
      return '文档正在同步预览，请稍后发送'
    if (saving.value) return '文档正在保存，请稍后发送'
    if (!documentId.value) return '请先打开或新建文档'
    if (isBlankDraft.value) return '请先保存文档。'
    if (!backendReady.value)
      return '请更新本地服务后重试。'
    return ''
  })

  async function fetchDocument(id: string, preserveConversation = false) {
    clearAgentCursor()
    selectionContext.value = null
    selectedTemplate.value = null
    selectedSample.value = null
    lastTemplateTask.value = null
    const meta = await api<DocumentMeta>(`/api/documents/${id}`)
    // 编辑器只载入与元数据匹配的工作稿，避免把旧字节交给新修订的操作。
    const [file, history] = await Promise.all([
      fetchWorkspace(`/api/documents/${id}/file?revision=${meta.revision}`),
      api<{ messages: ChatLine[]; templateResult?: TemplateTaskResult | null }>(`/api/documents/${id}/chat`),
    ])
    if (!file.ok) throw new Error('无法读取当前工作稿')
    if (Number(file.headers.get('x-document-revision')) !== meta.revision)
      throw new Error('工作稿已更新，请重新打开')
    const loadedBytes = await file.arrayBuffer()
    documentId.value = meta.id
    revision.value = meta.revision
    previewRevision.value = meta.revision
    previewSyncFailed.value = false
    fileName.value = meta.name
    documentData.value = loadedBytes
    styleCatalog.value = readStyleCatalog(loadedBytes)
    documentKey.value++
    updateMetadata(meta)
    dirty.value = false
    if (!preserveConversation) messagesByDocument.value[id] = history.messages
    lastTemplateTask.value = history.templateResult ?? null
    errorMessage.value = ''
  }

  function updateMetadata(meta: DocumentMeta) {
    documents.value = documents.value.some((d) => d.id === meta.id)
      ? documents.value.map((d) => (d.id === meta.id ? meta : d))
      : [meta, ...documents.value]
    const last = lastTemplateTask.value
    if (last && last.state === 'complete' && meta.validation?.nativeTocPageCache && last.currentRevision !== undefined && meta.revision === last.currentRevision + 1) {
      lastTemplateTask.value = { ...last, currentRevision: meta.revision }
      return
    }
    if (last && last.taskId !== meta.activeTask?.id && !(last.templateApplication.sample && last.state === 'complete' && last.currentRevision === meta.revision)) lastTemplateTask.value = null
  }

  async function refreshMetadataOnly(id: string) {
    let meta = await api<DocumentMeta>(`/api/documents/${id}`)
    if (documentId.value !== id) return
    revision.value = Math.max(revision.value, meta.revision)
    if (previewRevision.value < revision.value) await syncPreview(id, revision.value)
    if (documentId.value !== id) return
    updateMetadata(meta)
  }

  async function refreshList() {
    const list = await api<{ documents: DocumentMeta[]; unavailable?: { reason: 'legacy' | 'invalid' }[] }>('/api/documents')
    documents.value = list.documents
    unreadableDocumentCount.value = list.unavailable?.filter(doc => doc.reason === 'invalid').length ?? 0
  }

  async function refreshTemplates() {
    templatesLoading.value = true
    try {
      const list = (await api<{ templates: LayoutTemplate[] }>('/api/templates')).templates
      layoutTemplates.value = list
      if (selectedTemplate.value) {
        selectedTemplate.value =
          list.find((item) => item.id === selectedTemplate.value!.id) || null
      }
    } finally {
      templatesLoading.value = false
    }
  }

  function syncSavedTemplate(saved: LayoutTemplate) {
    layoutTemplates.value = [
      saved,
      ...layoutTemplates.value.filter((item) => item.id !== saved.id),
    ]
    if (selectedTemplate.value?.id === saved.id) {
      selectedTemplate.value = saved
    }
  }

  function syncDeletedTemplate(id: string) {
    layoutTemplates.value = layoutTemplates.value.filter((item) => item.id !== id)
    if (selectedTemplate.value?.id === id) {
      selectedTemplate.value = null
    }
  }

  async function deleteDocument(id: string) {
    if (!id || deletingId.value || aiBusy.value || saving.value) return false
    deletingId.value = id
    errorMessage.value = ''
    try {
      await api<{ id: string; deleted: boolean }>(`/api/documents/${id}`, {
        method: 'DELETE',
      })
      documents.value = documents.value.filter((doc) => doc.id !== id)
      if (documentId.value === id) finishClose()
      return true
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '删除文档失败'
      return false
    } finally {
      deletingId.value = ''
    }
  }

  function createDocument() {
    if (!canLeaveDocument()) return
    resetDocument()
    const bytes = Uint8Array.from(createBlankDocumentBytes())
    documentData.value = bytes.buffer
    styleCatalog.value = readStyleCatalog(bytes)
    fileName.value = '未命名文档.docx'
    documentId.value = blankDraftId
  }

  async function openLocalFile(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (file) await uploadDocument(file)
  }

  async function uploadDocument(file: File) {
    if (!canLeaveDocument()) return
    if (
      !/\.docx$/i.test(file.name) ||
      file.size > 20 * 1024 * 1024 ||
      file.size === 0
    ) {
      errorMessage.value = '请选择非空且不超过 20 MB 的 DOCX 文档'
      return
    }
    documentBusy.value = true
    try {
      errorMessage.value = ''
      const meta = await api<DocumentMeta>(
        `/api/documents?name=${encodeURIComponent(file.name)}`,
        {
          method: 'POST',
          headers: {
            'content-type':
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          },
          body: await file.arrayBuffer(),
        },
      )
      await refreshList()
      await fetchDocument(meta.id)
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '文档打开失败'
    } finally {
      documentBusy.value = false
    }
  }

  async function launchFromHome(launchOptions: {
    file?: File | null
    prompt?: string
    template?: LayoutTemplate | null
    sampleFile?: File | null
    onFileError: (slot: 'source' | 'reference', message: string) => void
  }) {
    if (!canLeaveDocument()) return false
    const { file, prompt = '', template = null, sampleFile, onFileError } = launchOptions
    if (sampleFile && !file) return false
    const trimmedPrompt = prompt.trim()
    if (
      file &&
      (!/\.docx$/i.test(file.name) ||
        file.size > 20 * 1024 * 1024 ||
        file.size === 0)
    ) {
      onFileError('source', '请选择非空且不超过 20 MB 的 DOCX 文档。')
      return false
    }
    if (!file && !trimmedPrompt && !template) return false

    documentBusy.value = true
    errorMessage.value = ''
    let fileStage: 'source' | 'reference' | null = sampleFile ? 'reference' : null
    try {
      const sample = sampleFile ? await api<SampleTemplate>(`/api/templates/extract-local-sample?name=${encodeURIComponent(sampleFile.name)}`, {
        method: 'POST', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
        body: sampleFile,
      }) : null
      if (sample && (!Number.isSafeInteger(sample.omitted) || !Object.keys(sample.rules || {}).length)) throw new Error('未取得本地样板规则，请检查服务版本或更换样板。')
      fileStage = null
      let meta: DocumentMeta
      if (file && importedHomeFile?.file === file) {
        meta = await api<DocumentMeta>(`/api/documents/${importedHomeFile.id}`)
      } else if (file) {
        fileStage = 'source'
        meta = await api<DocumentMeta>(
          `/api/documents?name=${encodeURIComponent(file.name)}`,
          {
            method: 'POST',
            headers: {
              'content-type':
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
            body: await file.arrayBuffer(),
          },
        )
        importedHomeFile = {file,id:meta.id}
        fileStage = null
      } else {
        const derived = trimmedPrompt
          .replace(/[\\/\x00-\x1f:*?"<>|]/g, '')
          .replace(/\s+/g, ' ')
          .slice(0, 18)
          .trim()
        const docName = derived ? `${derived}.docx` : '未命名文档.docx'
        meta = await api<DocumentMeta>(
          `/api/documents?name=${encodeURIComponent(docName)}`,
          { method: 'POST' },
        )
      }

      documentId.value = meta.id
      fileName.value = meta.name
      revision.value = meta.revision
      previewRevision.value = meta.revision
      documents.value = [meta, ...documents.value.filter((d) => d.id !== meta.id)]

      await fetchDocument(meta.id)
      importedHomeFile = null
      documentBusy.value = false

      if (trimmedPrompt || template || sample) {
        chatInput.value = trimmedPrompt
        selectedTemplate.value = template
        selectedSample.value = sample
        await nextTick()
        void sendMessage()
      }
      return true
    } catch (error) {
      documentId.value = ''
      const message = error instanceof Error ? error.message : '启动文稿任务失败'
      if (fileStage) onFileError(fileStage, message)
      else errorMessage.value = message
      documentBusy.value = false
      return false
    }
  }

  function markDirty() {
    if (documentId.value && !aiBusy.value && !refreshingAfterTask.value) {
      dirty.value = true
      editGeneration++
    }
  }

  function canLeaveDocument() {
    if (closingBlocked.value) return false
    return (
      !dirty.value || window.confirm('当前文档有未保存更改。放弃更改并继续？')
    )
  }

  function closeDocument() {
    if (!documentId.value) return
    if (aiBusy.value || saving.value) {
      errorMessage.value = aiBusy.value
        ? '智能体正在处理文档，请先点击暂停后再关闭'
        : '文档正在保存中，请稍候'
      return
    }
    if (closingBlocked.value) return
    switchAfterClose.value = null
    if (dirty.value && closeDialog.value) {
      if (!closeDialog.value.open) closeDialog.value.showModal()
      return
    }
    finishClose()
  }

  function finishClose() {
    if (closingBlocked.value) return
    if (closeDialog.value?.open) closeDialog.value.close()
    const target = switchAfterClose.value
    switchAfterClose.value = null
    if (target) { void switchDocument(target, true); return }
    resetDocument()
    void refreshList().catch(() => {})
  }

  function resetDocument() {
    documentId.value = ''
    revision.value = 0
    previewRevision.value = 0
    previewSyncFailed.value = false
    dirty.value = false
    documentBusy.value = false
    refreshingAfterTask.value = false
    documentData.value = 'blank'
    styleCatalog.value = new Map()
    documentKey.value++
    fileName.value = '未打开文档'
    clearAgentCursor()
    selectionContext.value = null
    chatInput.value = ''
    selectedTemplate.value = null
    selectedSample.value = null
    lastTemplateTask.value = null
    errorMessage.value = ''
    recentOpen.value = false
  }

  async function saveAndClose() {
    if (await saveFile()) finishClose()
  }

  async function discardChanges() {
    if (!dirty.value || closingBlocked.value) return
    const prompt = isBlankDraft.value
      ? '放弃当前未保存的修改，恢复为空白文稿？'
      : '放弃当前未保存的修改，重新加载已保存的工作稿？'
    if (!window.confirm(prompt)) return
    if (isBlankDraft.value) {
      dirty.value = false
      selectionContext.value = null
      errorMessage.value = ''
      documentKey.value++
      return
    }
    documentBusy.value = true
    try {
      await fetchDocument(documentId.value, true)
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '恢复文档失败，未关闭文档'
    } finally {
      documentBusy.value = false
    }
  }

  async function switchDocument(id: string, discard = false) {
    if (id === documentId.value || closingBlocked.value) return
    if (dirty.value && !discard && closeDialog.value) {
      switchAfterClose.value = id
      if (!closeDialog.value.open) closeDialog.value.showModal()
      return
    }
    if (dirty.value && !discard) return
    const wasHome = !documentId.value
    const known = documents.value.find((doc) => doc.id === id)
    if (wasHome && known) {
      documentId.value = known.id
      fileName.value = known.name
      revision.value = known.revision
      previewRevision.value = known.revision
    }
    documentBusy.value = true
    try {
      await fetchDocument(id)
    } catch (error) {
      if (wasHome) {
        documentId.value = ''
        fileName.value = '未打开文档'
        revision.value = 0
        previewRevision.value = 0
      }
      errorMessage.value =
        error instanceof Error ? error.message : '文档切换失败'
    } finally {
      documentBusy.value = false
    }
  }

  function guardUnload(event: BeforeUnloadEvent) {
    if (dirty.value || saving.value) {
      event.preventDefault()
      event.returnValue = ''
    }
  }
  function onGlobalKeydown(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      if (!documentId.value) return
      if (options?.isDocumentViewActive && !options.isDocumentViewActive()) return
      event.preventDefault()
      if (needsSave.value && !editingBlocked.value) {
        void saveFile()
      }
    }
  }
  window.addEventListener('beforeunload', guardUnload)
  window.addEventListener('keydown', onGlobalKeydown)
  onUnmounted(() => {
    window.removeEventListener('beforeunload', guardUnload)
    window.removeEventListener('keydown', onGlobalKeydown)
  })

  function currentStyleParagraph() {
    const editor = editorRef.value?.getEditor() as DocxEditorInstance | undefined
    const selection = editor?.snapshot().selection
    if (!selection) return null
    const part = editor?.surface?.session.part()
    const root = part && bodyStoryRoot(part)
    if (!root || !part || root.kind !== 'body') return null
    const { from, to } = selection
    const paragraphs = storyParagraphs(root)
    const blocks = root.children.filter(node => ['paragraph','table','contentControl'].includes(node.kind))
    function paragraphId(position: typeof from) {
      if ('paraId' in position) {
        const matches = paragraphs.filter(node => paraIdOf(node) === position.paraId || node.id === position.paraId)
        return matches.length === 1 ? matches[0]!.id : null
      }
      if ('blockId' in position && typeof position.blockId === 'string') return position.blockId
      if (position.container.part !== 'body' || position.path.length !== 1) return null
      const node = blocks[position.path[0]!]
      return node?.kind === 'paragraph' ? node.id : null
    }
    const first = paragraphId(from)
    if (!first || first !== paragraphId(to)) return null
    const index = paragraphs.findIndex(node => node.id === first)
    return index < 0 ? null : { index, text: paragraphTextOf(part, first) || '' }
  }

  async function commitStyleChange(path: 'format' | 'style-update', input: object, id: string, expected: number) {
    if (isBlankDraft.value || documentId.value !== id || revision.value !== expected || editingBlocked.value || dirty.value) {
      throw new Error('工作稿已变化，请保存后重新打开样式操作。')
    }
    refreshingAfterTask.value = true
    try {
      const { document: meta } = await api<{ document: DocumentMeta }>(`/api/documents/${id}/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ revision: expected, ...input }),
      })
      revision.value = meta.revision
      updateMetadata(meta)
      await syncPreview(id, meta.revision)
    } finally {
      refreshingAfterTask.value = false
    }
  }

  async function readTemplateSource() {
    if (!documentId.value || previewBehind.value || aiBusy.value) return null
    if (isBlankDraft.value) return (await editorRef.value?.save()) ?? null
    if (dirty.value && editorRef.value) {
      const bytes = await editorRef.value.save()
      if (bytes) return bytes
    }
    const response = await fetchWorkspace(`/api/documents/${documentId.value}/file`)
    if (!response.ok) throw new Error('无法读取当前工作文档')
    return response.arrayBuffer()
  }

  function onComposerEnter(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void sendMessage()
  }

  function resumeTemplateTask(
    decisions: TemplateDecision[],
    pageDecision?: TemplatePageDecision,
  ) {
    if (lastTemplateTask.value) {
      void runMessage({
        resumeTemplate: { task: lastTemplateTask.value, decisions, pageDecision },
      })
    }
  }

  async function sendMessage() {
    await runMessage()
  }

  async function runMessage(runOptions?: {
    resumeTemplate?: {
      task: TemplateTaskResult
      decisions: TemplateDecision[]
      pageDecision?: TemplatePageDecision
    }
  }) {
    const resumeTemplate = runOptions?.resumeTemplate
    const template = resumeTemplate ? null : selectedTemplate.value
    const sample = resumeTemplate || template ? null : selectedSample.value
    const draft = chatInput.value.trim()
    const prompt =
      draft ||
      (resumeTemplate
        ? '继续此模板任务'
        : template || sample
          ? '按模板排版'
          : '')
    if (!prompt || isBlankDraft.value) return
    if (sendBlockedReason.value) return
    const activeSelection = selectionContext.value
    if (template && activeSelection && activeSelection.paragraphIndex === undefined) {
      errorMessage.value = '请重新选择可定位的正文段落，或取消选区后应用模板。'
      return
    }
    errorMessage.value = ''
    clearAgentCursor()
    aiBusy.value = true
    if (dirty.value && !(await saveFile())) {
      aiBusy.value = false
      return
    }
    const targetDocId = documentId.value
    let latestChangeTargets: number[] = []
    let latestChangeSummary = ''
    const wirePrompt =
      activeSelection && !template && !sample && !resumeTemplate
        ? `[当前编辑器选区提示：${activeSelection.paragraphIndex !== undefined ? `段落索引 ${activeSelection.paragraphIndex}，` : ''}选中文字“${activeSelection.text}”。若以下要求针对当前选中内容，请优先作用于该范围；若明确针对全文，则按全文执行。]\n${prompt}`
        : prompt
    messagesByDocument.value[targetDocId] ||= []
    const lines = messagesByDocument.value[targetDocId]!
    const templateLabel = sample ? {name:sample.name,version:1,sample:true} : template || resumeTemplate?.task.templateApplication
    lines.push({
      role: 'user',
      text: prompt,
      ...(templateLabel
        ? { template: { name: templateLabel.name, version: templateLabel.version, sample: 'sample' in templateLabel && templateLabel.sample === true } }
        : {}),
    })
    const reply = reactive<ChatLine>({
      role: 'assistant',
      text: '',
      status: '正在处理文档',
      activities: [],
      steps: [],
    })
    lines.push(reply)
    chatInput.value = ''
    selectionContext.value = null

    function restoreAccountInput(status: number) {
      if (documentId.value !== targetDocId) return
      if (!chatInput.value) chatInput.value = draft
      if (template && !selectedTemplate.value) selectedTemplate.value = template
      if (sample && !selectedSample.value) selectedSample.value = sample
      if (activeSelection && !selectionContext.value) selectionContext.value = activeSelection
      options?.onAccountRequired?.(status)
    }

    let firstCommitNoticeAt: number | undefined
    let measuredFirstPreview = false
    let wantedCandidate: { key: string; sequence: number } | undefined
    let loadedCandidate: typeof wantedCandidate
    performance.clearMeasures('studio:first-saved-draft-loaded')
    // 多个提交事件共享预览刷新队列，切换文档后旧队列停止刷新。
    const queuePreview = createDraftRefreshQueue(
      async () => {
        if (wantedCandidate) {
          const candidate = wantedCandidate
          const latest = await syncPreview(targetDocId, revision.value, candidate)
          loadedCandidate = {key:candidate.key, sequence:latest ?? candidate.sequence}
          return
        }
        const before = previewRevision.value
        await syncPreview(targetDocId, revision.value)
        loadedCandidate = undefined
        if (!measuredFirstPreview && firstCommitNoticeAt !== undefined && documentId.value === targetDocId && previewRevision.value > before) {
          measuredFirstPreview = true
          performance.measure('studio:first-saved-draft-loaded', { start: firstCommitNoticeAt, end: performance.now() })
        }
      },
      () => documentId.value === targetDocId && (wantedCandidate
        ? wantedCandidate.key !== loadedCandidate?.key || wantedCandidate.sequence > loadedCandidate.sequence
        : candidateShown.value === targetDocId || previewRevision.value < revision.value),
    )

    try {
      const response = await fetchWorkspace(`/api/documents/${targetDocId}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          message: wirePrompt,
          revision: revision.value,
          ...(nativeTocPageCacheReady.value && {directoryLayout:true}),
          ...(!template && !sample && !resumeTemplate && activeSelection?.exact ? {selection:activeSelection.exact} : {}),
          ...(sample ? {sampleTemplate:sample} : {}),
          ...(template
            ? {
                template: {
                  id: template.id,
                  version: template.version,
                  ...(activeSelection
                    ? {
                        paragraph: {
                          index: activeSelection.paragraphIndex,
                          text: activeSelection.text.slice(0, 500),
                        },
                      }
                    : {}),
                },
              }
            : {}),
          ...(resumeTemplate
            ? {
                resumeTemplateTaskId: resumeTemplate.task.taskId,
                templateDecisions: resumeTemplate.decisions,
                templatePageDecision: resumeTemplate.pageDecision,
              }
            : {}),
        }),
      })
      if (response.ok && template) {
        selectedTemplate.value = null
        lastTemplateTask.value = null
      } else if (response.status === 401 || response.status === 402) {
        restoreAccountInput(response.status)
      } else if (!response.ok && (template || sample || resumeTemplate)) {
        if (!chatInput.value) chatInput.value = draft
        if (!selectionContext.value && template) selectionContext.value = activeSelection
      }

      let completed = false
      const updateReplyChecklist = (items: { id: string; label: string; state: string; reason?: string; question?: string }[]) => {
        reply.steps = items.map(item => ({
          id: `requirement-${item.id}`,
          label: item.label,
          state: item.state,
          category: 'checklist',
          detail: [...new Set([item.reason, item.question].filter(Boolean))].join('；'),
        }))
      }
      const handleEvent = async (event: string, payload: any) => {
        if (event === 'status') {
          if (payload.state === 'running' && sample) { selectedSample.value = null; lastTemplateTask.value = null }
          if (payload.message) reply.status = payload.message
          else if (payload.state === 'running') reply.status = '正在处理文档'
        }
        applyAgentActivity(reply, event, payload)
        applyReplyTextEvent(reply, event, payload)
        if (event === 'checklist' && Array.isArray(payload.items)) updateReplyChecklist(payload.items)
        if (event === 'directory_layout' && payload.id === targetDocId && typeof payload.key === 'string' &&
          Number.isSafeInteger(payload.revision) && Array.isArray(payload.anchors) && payload.anchors.every((anchor:unknown) => typeof anchor === 'string')) {
          reply.status = '正在核对目录页码'
          return queuePreview().catch(() => {}).then(() => submitTaskDirectoryLayout(targetDocId, payload.revision, payload.key, payload.anchors))
        }
        if (event === 'candidate_preview' && payload.id === targetDocId && typeof payload.key === 'string') {
          if (payload.ended) {
            if (wantedCandidate?.key === payload.key) wantedCandidate = undefined
          } else if (Number.isSafeInteger(payload.sequence) && payload.sequence > 0) {
            wantedCandidate = { key: payload.key, sequence: payload.sequence }
          }
          return queuePreview().catch(() => { previewSyncFailed.value = true })
        }
        if (
          event === 'document' &&
          payload.id === targetDocId &&
          payload.revision > revision.value
        ) {
          wantedCandidate = undefined
          firstCommitNoticeAt ??= performance.now()
          revision.value = payload.revision
          reply.savedChanges = true
          if (Array.isArray(payload.changeTargets) && payload.changeTargets.length) {
            latestChangeTargets = payload.changeTargets
            latestChangeSummary = payload.summary || ''
          }
          return queuePreview()
            .then(() => {
              if (
                documentId.value === targetDocId &&
                previewRevision.value === revision.value &&
                latestChangeTargets.length
              ) {
                applyChangeTargetsToEditor(latestChangeTargets, latestChangeSummary)
              }
            })
            .catch(() => {
              previewSyncFailed.value = true
            })
        }
        if (event === 'task_result') {
          if (Number.isSafeInteger(payload.currentRevision) &&
            payload.verifiedRequirements?.itemIds?.includes('toc-page-numbers')) {
            markTaskDirectorySaved(targetDocId, payload.currentRevision)
          }
          reply.savedChanges = Boolean(payload.committedRevisions?.length) || reply.savedChanges
          if (Array.isArray(payload.checklist?.items)) updateReplyChecklist(payload.checklist.items)
          if (!reply.taskNote && !payload.templateApplication && payload.state === 'partial' &&
            !reply.steps?.some(step => step.category === 'checklist' && !['addressed', 'notApplicable', 'complete'].includes(step.state))) {
            reply.taskNote = payload.guidance
          }
        }
        if (event === 'task_result' && payload.templateApplication) {
          lastTemplateTask.value = payload
        }
        if (event === 'done') {
          completed = true
          reply.status =
            payload.state === 'paused'
              ? '已暂停'
              : payload.state === 'partial'
                ? '部分完成'
                : lastTemplateTask.value?.templateApplication.rulesVerified &&
                    (template || sample || resumeTemplate)
                  ? '模板已应用'
                  : reply.savedChanges ? '校排已完成' : '对话结束'
        }
        if (event === 'error') {
          const status = payload.status
          if (status === 401 || status === 402) restoreAccountInput(status)
          throw new Error(payload.message)
        }
      }
      await consumeEvents(response, handleEvent)
      if (!completed) throw new Error('连接提前结束，未收到任务完成确认')
    } catch (error) {
      reply.status = '未完成'
      reply.taskNote = error instanceof Error ? error.message : '处理失败，请重试。'
    } finally {
      // 回复结束后再读取宿主终态，确保任务状态和编辑器里的工作稿同步。
      options?.onTaskSettled?.()
      refreshingAfterTask.value = true
      aiBusy.value = false
      for (const activity of reply.activities ?? []) {
        if (activity.state === 'running') activity.state = 'cancelled'
      }
      if (!dirty.value && targetDocId) {
        try {
          await refreshMetadataOnly(targetDocId)
          if (documentId.value === targetDocId && candidateShown.value === targetDocId) {
            await syncPreview(targetDocId, revision.value)
          }
          if (
            (template || sample || resumeTemplate) &&
            !lastTemplateTask.value &&
            documentId.value === targetDocId
          ) {
            const { result } = await api<{ result: TemplateTaskResult | null }>(
              `/api/documents/${targetDocId}/task`,
            )
            if (result?.templateApplication) lastTemplateTask.value = result
          }
          await refreshList()
        } catch (error) {
          if (previewBehind.value) previewSyncFailed.value = true
          errorMessage.value =
            error instanceof Error ? error.message : '任务结束后同步失败'
        }
      }
      refreshingAfterTask.value = false
      clearAgentCursor()
      pausing.value = false
    }
  }

  async function saveModelSettings() {
    settingsSaving.value = true
    errorMessage.value = ''
    try {
      const settings = await api<{
        configured: boolean
        model: string
        baseUrl: string
      }>('/api/settings/model', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          apiKey: modelApiKey.value,
          model: modelName.value,
          baseUrl: modelBaseUrl.value,
        }),
      })
      modelConfigured.value = settings.configured
      modelName.value = settings.model
      modelBaseUrl.value = settings.baseUrl
      modelApiKey.value = ''
      settingsOpen.value = false
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '模型设置保存失败'
    } finally {
      settingsSaving.value = false
    }
  }

  async function pauseTask() {
    if (!aiBusy.value || pausing.value) return
    pausing.value = true
    try {
      await api(`/api/documents/${documentId.value}/pause`, { method: 'POST' })
    } catch (error) {
      pausing.value = false
      errorMessage.value =
        error instanceof Error ? error.message : '暂停请求失败'
    }
  }

  function formatTime(value: string) {
    return new Date(value).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  const { syncPreview, candidateShown, submitTaskDirectoryLayout, markTaskDirectorySaved, saveFile, exportFile, exporting } = createWorkspaceDocumentIO(requests, {
    editorRef, documentId, fileName, revision, previewRevision, directoryPreviewUpdate, dirty, saving,
    previewBehind, isBlankDraft, exportBlocked, pendingTask, errorMessage, styleCatalog,
    canRefreshDirectory: computed(() => nativeTocPageCacheReady.value && !aiBusy.value && !documentBusy.value && !refreshingAfterTask.value && !dirty.value && !saving.value && !pendingTask.value),
    previewSyncFailed, getEditGeneration: () => editGeneration, updateMetadata,
    getEditorFrame: options?.getEditorFrame,
  })

  onMounted(async () => {
    try {
      const [health, settings] = await Promise.all([
        api<{ modelConfigured: boolean; capabilities?: string[] }>(
          '/api/health',
        ),
        api<{ configured: boolean; model: string; baseUrl: string }>(
          '/api/settings/model',
        ),
      ])
      backendReady.value = [
        'east-asian-fonts',
        'text-range-format',
        'pagination-flags',
        'mixed-text-ranges',
        'explicit-line-spacing',
        'latin-font-slot',
        'document-commit-events',
        'single-working-document',
      ].every((capability) => health.capabilities?.includes(capability))
      if (!backendReady.value) {
        errorMessage.value = '请更新本地服务后重试。'
      }
      nativeTocPageCacheReady.value = health.capabilities?.includes('native-toc-page-cache') === true
      modelConfigured.value = health.modelConfigured
      modelName.value = settings.model
      modelBaseUrl.value = settings.baseUrl
      await Promise.all([refreshList(), refreshTemplates().catch(() => {})])
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '本地服务连接失败'
    }
  })

  return {
    navigationReady,
    editorRef,
    inputRef,
    documentData,
    styleCatalog,
    documentKey,
    documents,
    unreadableDocumentCount,
    documentId,
    fileName,
    revision,
    previewRevision,
    dirty,
    isBlankDraft,
    needsSave,
    saving,
    deletingId,
    aiBusy,
    documentBusy,
    refreshingAfterTask,
    modelConfigured,
    assistantOpen,
    recentOpen,
    settingsOpen,
    modelName,
    modelBaseUrl,
    modelApiKey,
    settingsSaving,
    errorMessage,
    exporting,
    closeDialog,
    closingBlocked,
    chatInput,
    switchAfterClose,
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
    editingBlocked,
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
    exportBlocked,
    currentStyleParagraph,
    commitStyleChange,
    onComposerEnter,
    sendMessage,
    saveModelSettings,
    pauseTask,
    formatTime,
  }
}
