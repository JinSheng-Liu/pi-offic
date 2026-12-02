import type { Ref, ShallowRef } from 'vue'
import { ref } from 'vue'
import { createDocumentRefresh } from '@docx-editor.dev/vue'
import type { DocxEditorRef } from '@docx-editor.dev/vue'
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import type { DocumentMeta } from '../types'
import { api } from '../lib/api'
import { keepDraftReadingPosition } from '../lib/draft-reading-position'
import { readStyleCatalog, type StyleCatalog } from '../lib/document-style-catalog'
import { exportDirectoryPages } from '../lib/directory-export'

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
  previewSyncFailed: Ref<boolean>
  getEditGeneration: () => number
  updateMetadata: (meta: DocumentMeta) => void
  getEditorFrame?: () => HTMLElement | null
}

const docxContentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export function createWorkspaceDocumentIO(state: WorkspaceDocumentState) {
  const exporting = ref(false)
  const { editorRef, documentId, fileName, revision, previewRevision, dirty, saving,
    previewBehind, isBlankDraft, exportBlocked, pendingTask, errorMessage, styleCatalog,
    previewSyncFailed, getEditGeneration, updateMetadata, getEditorFrame } = state


  async function syncPreview(id: string, targetRevision: number) {
    const editor = editorRef.value?.getEditor()
    if (!editor || !('surface' in editor) || !('mountGeneration' in editor))
      throw new Error('编辑器挂载实例尚未就绪')
    const isCurrent = () => documentId.value === id && editorRef.value?.getEditor() === editor
    const refresh = createDocumentRefresh(editor as DocxEditorInstance)
    const submission = await refresh.capture()
    let reading: ReturnType<typeof keepDraftReadingPosition> = null
    try {
      const response = await fetch(`/api/documents/${id}/file`)
      const confirmed = Number(response.headers.get('x-document-revision'))
      if (!response.ok || !Number.isSafeInteger(confirmed) || confirmed < targetRevision)
        throw new Error('无法读取已提交的工作稿')
      const bytes = await response.arrayBuffer()
      if (!isCurrent() || dirty.value) throw new Error('文档状态已变化，已停止刷新')
      if (confirmed < revision.value || confirmed <= previewRevision.value) return
      revision.value = Math.max(revision.value, confirmed)
      const frame = getEditorFrame?.()
      if (frame) reading = keepDraftReadingPosition(frame, editor as DocxEditorInstance)
      const result = await refresh.applyUpdate({
        submission,
        sequence: confirmed,
        bytes,
      })
      if (result.ok || result.recovered) await reading?.restore(isCurrent)
      if (!result.ok) throw new Error(`预览同步失败：${result.code}`)
      if (!isCurrent()) throw new Error('文档状态已变化，已停止刷新')
      styleCatalog.value = readStyleCatalog(bytes)
      previewRevision.value = confirmed
      previewSyncFailed.value = false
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


  async function exportFile() {
    if (!documentId.value || exportBlocked.value || exporting.value) return
    const id = documentId.value, name = fileName.value
    const local = isBlankDraft.value
    exporting.value = true
    errorMessage.value = ''
    try {
      if (!local && dirty.value && !(await saveFile())) return
      if (documentId.value !== id) return
      const expected = revision.value
      let buffer: ArrayBuffer
      let warning: string | undefined
      if (local) {
        const bytes = await editorRef.value?.save()
        if (!bytes) throw new Error('编辑器没有返回文档内容')
        buffer = bytes
      } else {
        const result = await exportDirectoryPages(id, expected)
        buffer = result.bytes
        warning = result.warning
      }
      const url = URL.createObjectURL(
        new Blob([buffer], { type: docxContentType }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      if (warning) errorMessage.value = `已导出「${name}」。部分页码沿用保存稿。原因：${warning}`
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'DOCX 导出失败'
      errorMessage.value = `「${name}」导出失败。 ${reason}`
    } finally {
      exporting.value = false
    }
  }

  return { syncPreview, saveFile, exportFile, exporting }
}
