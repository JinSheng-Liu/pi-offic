import type { Ref, ShallowRef } from 'vue'
import { onUnmounted, ref } from 'vue'
import { createDocumentRefresh } from '@docx-editor.dev/vue'
import type { DocxEditorRef } from '@docx-editor.dev/vue'
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import type { DocumentMeta } from '../types'
import type { useWorkspaceRequests } from './useWorkspaceRequests'
import { readNativeDirectoryLayout } from '../lib/native-directory-layout'
import { keepDraftReadingPosition } from '../lib/draft-reading-position'
import { readStyleCatalog, type StyleCatalog } from '../lib/document-style-catalog'

export type WorkspaceDocumentState = {
  editorRef: Ref<DocxEditorRef | null>
  documentId: Ref<string>
  fileName: Ref<string>
  revision: Ref<number>
  previewRevision: Ref<number>
  dirty: Ref<boolean>
  saving: Ref<boolean>
  previewBehind: Readonly<Ref<boolean>>
  isBlankDraft: Readonly<Ref<boolean>>
  exportBlocked: Readonly<Ref<boolean>>
  pendingTask: Readonly<Ref<{ state: string } | null | undefined>>
  errorMessage: Ref<string>
  styleCatalog: ShallowRef<StyleCatalog>
  candidateShown: Ref<string>
  previewSyncFailed: Ref<boolean>
  getEditGeneration: () => number
  updateMetadata: (meta: DocumentMeta) => void
  getEditorFrame?: () => HTMLElement | null
  onFirstSave: (id: string) => void
}

const docxContentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export function createWorkspaceDocumentIO(requests: ReturnType<typeof useWorkspaceRequests>, state: WorkspaceDocumentState) {
  const { api, fetchWorkspace, isWorkspaceActive } = requests
  const exporting = ref(false)
  const { editorRef, documentId, fileName, revision, previewRevision, dirty, saving,
    previewBehind, isBlankDraft, exportBlocked, pendingTask, errorMessage, styleCatalog,
    candidateShown, previewSyncFailed, getEditGeneration, updateMetadata, getEditorFrame, onFirstSave } = state


  let previewSequence = 0
  type Candidate = { key: string; sequence: number }

  async function syncPreview(id: string, targetRevision: number, candidate?: Candidate) {
    const editor = editorRef.value?.getEditor()
    if (!editor || !('surface' in editor) || !('mountGeneration' in editor))
      throw new Error('编辑器挂载实例尚未就绪')
    const isCurrent = () => documentId.value === id && editorRef.value?.getEditor() === editor
    const refresh = createDocumentRefresh(editor as DocxEditorInstance)
    const submission = await refresh.capture()
    let reading: ReturnType<typeof keepDraftReadingPosition> = null
    try {
      const path = candidate ? '/candidate-preview?key=' + encodeURIComponent(candidate.key) : '/file'
      const response = await fetchWorkspace('/api/documents/' + id + path)
      if (candidate && response.status === 404) return
      const confirmed = Number(response.headers.get(candidate ? 'x-candidate-sequence' : 'x-document-revision'))
      if (!response.ok || !Number.isSafeInteger(confirmed) || confirmed < (candidate?.sequence ?? targetRevision))
        throw new Error('无法读取当前文档预览')
      const bytes = await response.arrayBuffer()
      if (!isCurrent() || dirty.value) throw new Error('文档状态已变化，已停止刷新')
      if (!candidate && (confirmed < revision.value ||
        (confirmed <= previewRevision.value && candidateShown.value !== id))) return
      if (!candidate) revision.value = Math.max(revision.value, confirmed)
      const frame = getEditorFrame?.()
      if (frame) reading = keepDraftReadingPosition(frame, editor as DocxEditorInstance)
      const result = await refresh.applyUpdate({
        submission,
        sequence: ++previewSequence,
        bytes,
      })
      if (result.ok || result.recovered) await reading?.restore(isCurrent)
      if (!result.ok) throw new Error(`预览同步失败：${result.code}`)
      if (!isCurrent()) throw new Error('文档状态已变化，已停止刷新')
      styleCatalog.value = readStyleCatalog(bytes)
      candidateShown.value = candidate ? id : ''
      if (!candidate) previewRevision.value = confirmed
      previewSyncFailed.value = false
      return confirmed
    } catch (error) {
      previewSyncFailed.value = true
      throw error
    } finally {
      reading?.dispose()
      refresh.finish(submission)
    }
  }


  async function saveFile() {
    if (
      !documentId.value ||
      !editorRef.value ||
      saving.value ||
      previewBehind.value ||
      pendingTask.value?.state === 'running'
    )
      return false
    const generation = getEditGeneration()
    const firstSave = isBlankDraft.value
    saving.value = true
    errorMessage.value = ''
    try {
      const bytes = await editorRef.value.save()
      if (!bytes) throw new Error('编辑器没有返回文档内容')
      const headers: Record<string, string> = { 'content-type': docxContentType }
      const endpoint = firstSave
        ? `/api/documents?name=${encodeURIComponent(fileName.value)}`
        : `/api/documents/${documentId.value}/file`
      if (!firstSave) headers['x-document-revision'] = String(revision.value)
      const meta = await api<DocumentMeta>(endpoint, {
        method: firstSave ? 'POST' : 'PUT',
        headers,
        body: bytes,
      })
      revision.value = meta.revision
      previewRevision.value = meta.revision
      styleCatalog.value = readStyleCatalog(bytes)
      updateMetadata(meta)
      if (firstSave) {
        onFirstSave(meta.id)
        documentId.value = meta.id
        fileName.value = meta.name
      }
      dirty.value = getEditGeneration() !== generation
      return !dirty.value
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : '文档保存失败'
      return false
    } finally {
      saving.value = false
    }
  }


  let disposed = false

  async function waitForDirectoryPages(editor: DocxEditorInstance, isCurrent: () => boolean, anchors: readonly string[]) {
    const deadline = performance.now() + 15000
    while (isCurrent()) {
      const pages = readNativeDirectoryLayout(editor,anchors)
      if (pages !== undefined) return pages
      if (performance.now() >= deadline) break
      await new Promise(resolve => setTimeout(resolve,100))
    }
    return null
  }

  async function submitTaskDirectoryLayout(id: string, expected: number, key: string, anchors: readonly string[]) {
    const editor = editorRef.value?.getEditor() as DocxEditorInstance | undefined
    const isCurrent = () => !disposed && documentId.value === id && revision.value === expected &&
      previewRevision.value === expected && candidateShown.value !== id && editorRef.value?.getEditor() === editor && !dirty.value
    const pages = editor && isCurrent() ? await waitForDirectoryPages(editor,isCurrent,anchors) : null
    const response = await fetchWorkspace(`/api/documents/${id}/task-directory-layout`, {
      method:'PUT', headers:{'content-type':'application/json','x-document-revision':String(expected)},
      body:JSON.stringify({key,pages:isCurrent() ? pages : null}),
    })
    if (!response.ok && response.status !== 409) throw new Error('无法提交目录页码。')
  }

  onUnmounted(() => { disposed = true })

  async function exportFile() {
    if (!documentId.value || candidateShown.value === documentId.value || exportBlocked.value || exporting.value) return
    const id = documentId.value, name = fileName.value
    const local = isBlankDraft.value
    exporting.value = true
    errorMessage.value = ''
    try {
      if (!local && dirty.value && !(await saveFile())) return
      if (documentId.value !== id) return
      const expected = revision.value
      let buffer: ArrayBuffer
      if (local) {
        const bytes = await editorRef.value?.save()
        if (!bytes) throw new Error('编辑器没有返回文档内容')
        buffer = bytes
      } else {
        const response = await fetchWorkspace(`/api/documents/${id}/file?revision=${expected}`)
        if (response.status === 409) throw new Error('文档已更新，请同步后再导出')
        if (!response.ok || Number(response.headers.get('x-document-revision')) !== expected)
          throw new Error('无法读取已保存的文档')
        buffer = await response.arrayBuffer()
      }
      // 已保存稿按请求中的文档 ID 和修订下载，切换到同账号的其他文稿仍可完成。
      if (!isWorkspaceActive() || (local && documentId.value !== id)) return
      const url = URL.createObjectURL(
        new Blob([buffer], { type: docxContentType }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'DOCX 导出失败'
      errorMessage.value = `「${name}」导出失败。 ${reason}`
    } finally {
      exporting.value = false
    }
  }

  return { syncPreview, submitTaskDirectoryLayout, saveFile, exportFile, exporting }
}
