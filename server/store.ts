import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicReplace } from './atomic-replace.ts'
import { createBlankDocument } from './document/package.ts'
import { writeNativeTocPageCache } from './document/directory/toc-cache.ts'
import { compareManualSave, withPackageCache } from './document/package.ts'
import { buildDocumentPreview } from './document/preview.ts'
import { committedParagraphTargets, qualityReport } from './document/quality-report.ts'
import { DocumentWorkflow } from './document/workflow.ts'
import {
  atomicWrite,
  publishWorkingFile,
  readWorkingFile,
  recoverWorkingCommit,
  workingFile,
  workingSchema,
} from './document/working-file.ts'
import { digest, inspect, problem } from './engine.ts'
import { preservesTaskIndices, taskLifecycleState } from './task-lifecycle.ts'
import { readTaskResult } from './task-result.ts'

const BASELINE_FILE = '.task-baseline'
const unfinishedError = () => problem('该文稿正在校排，请暂停后再操作', 409)
const conflictError = () => problem('工作稿已更新，请重新读取当前稿', 409)

export class DocumentStore {
  readonly root: string
  readonly taskContext = new AsyncLocalStorage<Record<string, any>>()
  readonly locks = new Set<string>()
  readonly fileOperations = new Map<string, Promise<unknown>>()
  readonly workflow: any
  readonly commitListeners = new Set<(commit: Record<string, any>) => void>()
  readonly candidatePreviews = new Map<string, { key: string; sequence: number; bytes: Uint8Array }>()

  constructor(root: string) {
    this.root = root
    this.workflow = new DocumentWorkflow(this)
  }

  withTask<T>(task: Record<string, any>, operation: () => T): T {
    return this.taskContext.run(task, operation)
  }

  withStep<T>(label: string, operation: () => T): T {
    const task = this.taskContext.getStore()
    return task ? this.withTask({ ...task, stepLabel: label }, operation) : operation()
  }

  onCommit(listener: (commit: Record<string, any>) => void): () => void {
    this.commitListeners.add(listener)
    return () => this.commitListeners.delete(listener)
  }

  readCandidatePreview(id: string, key: string | null) {
    const preview = this.candidatePreviews.get(id)
    if (!preview || preview.key !== key) throw problem('候选稿预览已更新', 404)
    return preview
  }

  folder(id: string): string {
    if (!/^[a-f0-9-]{36}$/u.test(id)) throw problem('文档 ID 无效')
    return join(this.root, id)
  }

  async withFiles<T>(id: string, operation: (folder: string) => Promise<T>): Promise<T> {
    const folder = this.folder(id)
    const previous = this.fileOperations.get(id)
    const pending = (previous || Promise.resolve()).then(() => operation(folder))
    const settled = pending.catch(() => {})
    this.fileOperations.set(id, settled)
    try {
      return await pending
    } finally {
      if (this.fileOperations.get(id) === settled) this.fileOperations.delete(id)
    }
  }

  async loadMetadata(id: string, folder: string): Promise<Record<string, any>> {
    let meta: any
    try {
      meta = JSON.parse(await readFile(join(folder, 'metadata.json'), 'utf8'))
    } catch (error: any) {
      if (error instanceof SyntaxError) throw problem('文档元数据无法读取', 422)
      if (error.code === 'ENOENT') throw problem('文档不存在', 404)
      throw error
    }

    if (meta?.schema && meta.schema !== workingSchema) {
      throw Object.assign(problem('此工作区使用不受支持的旧存储格式', 422), {
        reason: 'legacy',
        documentName: typeof meta.name === 'string' ? meta.name : undefined,
      })
    }
    if (
      meta?.schema !== workingSchema ||
      meta.id !== id ||
      typeof meta.name !== 'string' ||
      typeof meta.updatedAt !== 'string' ||
      !Number.isSafeInteger(meta.revision) ||
      meta.revision < 1 ||
      !/^[a-f0-9]{64}$/u.test(meta.current?.hash) ||
      !meta.current.validation
    ) {
      throw problem('文档元数据不完整', 422)
    }

    const current = await recoverWorkingCommit(folder, meta)
    await this.releaseBaseline(folder, current)
    return current
  }

  metadata(id: string): Promise<Record<string, any>> {
    return this.withFiles(id, (folder) => this.loadMetadata(id, folder))
  }

  async releaseBaseline(folder: string, meta: Record<string, any>): Promise<void> {
    await rm(join(folder, `${BASELINE_FILE}.tmp`), { force: true }).catch(() => {})
    if (!meta.activeTask?.baselineHash) {
      await rm(join(folder, BASELINE_FILE), { force: true }).catch(() => {})
    }
  }

  async list() {
    await mkdir(this.root, { recursive: true })
    const entries = await readdir(this.root, { withFileTypes: true })
    const documents: Array<Record<string, any>> = []
    const unavailable: Array<{ id: string; name: string; reason: string }> = []

    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/u.test(entry.name)) continue
      try {
        documents.push(await this.metadata(entry.name))
      } catch (error: any) {
        if (error.status === 404) continue
        if (error.status !== 422 && !['EACCES', 'EPERM', 'EISDIR'].includes(error.code)) throw error
        unavailable.push({
          id: entry.name,
          name: error.documentName || entry.name,
          reason: error.reason || 'invalid',
        })
      }
    }

    documents.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    unavailable.sort((left, right) => left.id.localeCompare(right.id))
    return { documents, unavailable }
  }

  atomicMetadata(meta: Record<string, any>) {
    return this.withFiles(meta.id, async (folder) => {
      await atomicWrite(folder, 'metadata.json', JSON.stringify(meta, null, 2))
      await this.releaseBaseline(folder, meta)
    })
  }

  async create(name?: string, bytes: Uint8Array = createBlankDocument()) {
    const inspected = await inspect(bytes)
    const id = randomUUID()
    const updatedAt = new Date().toISOString()
    const folder = this.folder(id)
    const safeName = String(name || '未命名文档.docx').replace(/[\\/\x00-\x1f]/gu, '_').slice(0, 160)
    await mkdir(folder, { recursive: true })

    try {
      const current = {
        hash: digest(bytes),
        validation: qualityReport(inspected, { checks: ['DOCX 解析成功'], limitations: [] }, { contentVerified: false }),
      }
      const meta = {
        schema: workingSchema,
        id,
        name: /\.docx$/iu.test(safeName) ? safeName : `${safeName}.docx`,
        revision: 1,
        updatedAt,
        current,
        preview: buildDocumentPreview(inspected, 1),
        activeTask: null,
      }
      await atomicWrite(folder, workingFile, bytes)
      await this.atomicMetadata(meta)
      return meta
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  async bytes(id: string, revision?: number): Promise<Uint8Array> {
    return (await this.readSnapshot(id, revision)).bytes
  }

  async saveSampleSource(bytes: Uint8Array): Promise<string> {
    const hash = digest(bytes)
    const folder = join(this.root, 'template-sources')
    await mkdir(folder, { recursive: true })
    const fileName = `${hash}.docx`
    const existing = await readFile(join(folder, fileName)).catch((error: any) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })

    if (!existing || digest(existing) !== hash) {
      const staging = `${randomUUID()}.docx`
      await atomicWrite(folder, staging, bytes)
      try {
        await atomicReplace(join(folder, staging), join(folder, fileName))
      } finally {
        await rm(join(folder, staging), { force: true })
      }
    } else {
      const now = new Date()
      await utimes(join(folder, fileName), now, now)
    }
    return hash
  }

  async sampleSource(hash: string): Promise<Uint8Array> {
    if (!/^[a-f0-9]{64}$/u.test(hash)) throw problem('样板来源无效，请重新上传', 422)
    const bytes = await readFile(join(this.root, 'template-sources', `${hash}.docx`)).catch((error: any) => {
      if (error.code === 'ENOENT') throw problem('找不到样板版式来源，请重新上传', 422)
      throw error
    })
    if (digest(bytes) !== hash) throw problem('样板版式来源与上传文件不匹配，请重新上传', 422)
    return bytes
  }

  readSnapshot(id: string, expected?: number) {
    return this.withFiles(id, async (folder) => {
      const meta = await this.loadMetadata(id, folder)
      if (expected !== undefined && expected !== meta.revision) throw conflictError()
      return {
        bytes: await readWorkingFile(folder, meta.current.hash),
        revision: meta.revision as number,
        validation: meta.current.validation,
      }
    })
  }

  async exclusive<T>(id: string, expected: number, operation: (meta: Record<string, any>) => Promise<T>): Promise<T> {
    this.folder(id)
    if (this.locks.has(id)) throw problem('文档正在处理中，请稍后重试', 409)
    this.locks.add(id)
    try {
      const meta = await this.metadata(id)
      if (expected !== meta.revision) throw conflictError()
      return await operation(meta)
    } finally {
      this.locks.delete(id)
    }
  }

  async stageDocument(
    id: string,
    revision: number,
    summary: string,
    signal: AbortSignal | undefined,
    operation: (draft: any) => Promise<any>,
  ) {
    return this.exclusive(id, revision, async (original) => {
      this.assertWritable(original)
      let meta = original
      let bytes = await this.bytes(id, revision)

      const applyToCurrent = async (documentId: string, expected: number | undefined, run: (m: any) => any) => {
        if (documentId !== id || (expected !== undefined && expected !== meta.revision)) throw conflictError()
        return run(meta)
      }

      const publishPreview = this.taskContext.getStore()?.publishPreview
      const key = publishPreview ? randomUUID() : undefined
      let previewed = false
      const notifyPreview = (preview: Record<string, any>) => {
        try {
          publishPreview(preview)
        } catch {
          // 预览流断开不影响稿件提交。
        }
      }

      const draft: Record<string, any> = {
        taskContext: this.taskContext,
        metadata: (documentId: string) => applyToCurrent(documentId, undefined, (value) => value),
        bytes: (documentId: string, expected?: number) => applyToCurrent(documentId, expected, () => bytes),
        exclusive: applyToCurrent,
        assertWritable: this.assertWritable.bind(this),
        withStep: this.withStep.bind(this),
        sampleSource: (hash: string) => this.sampleSource(hash),
        commit: async (previous: any, nextBytes: Uint8Array, stepSummary: string, validation: any) => {
          if (previous !== meta) throw conflictError()
          bytes = nextBytes
          meta = { ...meta, revision: meta.revision + 1, current: { hash: digest(bytes), validation } }
          if (key) {
            previewed = true
            const sequence = meta.revision - revision
            this.candidatePreviews.set(id, { key, sequence, bytes })
            notifyPreview({ id, key, sequence, summary: this.taskContext.getStore()?.stepLabel || stepSummary })
          }
          return meta
        },
      }
      draft.workflow = new DocumentWorkflow(draft)
      draft.apply = (documentId: string, expected: number, operations: unknown[], stageSignal?: AbortSignal) =>
        draft.workflow.execute(documentId, expected, { kind: 'format', operations }, stageSignal)

      try {
        const result = await operation(draft)
        signal?.throwIfAborted()
        if (meta.current.hash === original.current.hash) return { result, revision }
        const validation = { ...meta.current.validation }
        if (meta.revision > revision + 1) delete validation.operationReceipt
        const saved = await this.commit(original, bytes, summary, validation, this.taskContext.getStore())
        return { result, revision: saved.revision }
      } finally {
        if (previewed) {
          this.candidatePreviews.delete(id)
          notifyPreview({ id, key, ended: true })
        }
      }
    })
  }

  async beginTask(id: string, revision: number, task: Record<string, any>, resume = false) {
    return this.exclusive(id, revision, async (meta) => {
      if (resume && meta.activeTask?.id !== task.id) throw problem('找不到可继续的任务', 409)
      if (!resume && meta.activeTask?.state === 'running') throw unfinishedError()
      const activeTask = resume
        ? { ...meta.activeTask, state: 'running' }
        : { ...task, startRevision: revision, state: 'running', steps: [] }
      const next: Record<string, any> = { ...meta, activeTask }
      if (!resume) delete next.closedTask
      await this.atomicMetadata(next)
      return next
    })
  }

  taskStartBytes(meta: Record<string, any>, taskId: string) {
    return this.withFiles(meta.id, async (folder) => {
      const current = await this.loadMetadata(meta.id, folder)
      const task = current.activeTask
      if (task?.id !== taskId) throw unfinishedError()
      if (!task.steps.length) {
        if (current.revision !== task.startRevision) throw conflictError()
        return readWorkingFile(folder, current.current.hash)
      }
      const bytes = await readFile(join(folder, BASELINE_FILE)).catch((error: any) => {
        if (error.code === 'ENOENT') throw problem('任务验收基线缺失，请按当前稿重新发起任务', 422)
        throw error
      })
      if (digest(bytes) !== task.baselineHash) throw problem('任务验收基线校验失败，请按当前稿重新发起任务', 422)
      return bytes
    })
  }

  assertWritable(meta: Record<string, any>, task = this.taskContext.getStore()): void {
    if (
      task
        ? meta.activeTask?.id !== task.id || meta.activeTask.state !== 'running'
        : meta.activeTask?.state === 'running'
    ) {
      throw unfinishedError()
    }
  }

  async discardUnstartedTask(id: string, revision: number, taskId: string, isActive = () => false) {
    return this.exclusive(id, revision, async (current) => {
      const task = current.activeTask
      if (task?.id !== taskId || task.steps.length || !['running', 'paused'].includes(task.state)) return current
      const checkpoint = await readTaskResult(this.folder(id))
      if (checkpoint?.taskId === taskId || isActive()) return current
      const next = this.closeTask(current, 'closed')
      await this.atomicMetadata(next)
      return next
    })
  }

  async finishTask(id: string, task: Record<string, any>, result: Record<string, any>) {
    const meta = await this.metadata(id)
    return this.exclusive(id, meta.revision, async (current) => {
      if (current.activeTask?.id !== task.id) return current
      if (result.currentRevision !== undefined && current.revision !== result.currentRevision) throw conflictError()
      const state = taskLifecycleState(result)
      const next =
        state === 'finished'
          ? this.closeTask(current, state)
          : { ...current, activeTask: { ...current.activeTask, state } }
      await this.atomicMetadata(next)
      return next
    })
  }

  closeTask(meta: Record<string, any>, state: string) {
    return { ...meta, activeTask: null, closedTask: { id: meta.activeTask.id, state } }
  }

  async commit(
    meta: Record<string, any>,
    bytes: Uint8Array,
    summary: string,
    validation: Record<string, any>,
    task?: Record<string, any>,
    preview?: Record<string, any>,
  ) {
    this.assertWritable(meta, task)
    const hash = digest(bytes)
    const revision = meta.revision + 1
    const time = new Date().toISOString()
    const step = {
      revision,
      summary: task?.stepLabel || summary,
      time,
      ...(task ? { indicesPreserved: preservesTaskIndices(validation.operationReceipt) === true } : {}),
    }
    const firstTaskWrite = Boolean(task && !meta.activeTask.steps.length)
    const activeTask = task
      ? {
          ...meta.activeTask,
          steps: [...meta.activeTask.steps, step],
          ...(firstTaskWrite ? { baselineHash: meta.current.hash } : {}),
        }
      : null
    const base = !task && meta.activeTask ? this.closeTask(meta, 'closed') : meta
    const next = {
      ...base,
      revision,
      updatedAt: time,
      current: { hash, validation },
      activeTask,
      ...(preview ? { preview } : {}),
    }

    await this.withFiles(meta.id, async (folder) => {
      if (firstTaskWrite) {
        await atomicWrite(folder, BASELINE_FILE, await readWorkingFile(folder, meta.current.hash))
      }
      if (hash === meta.current.hash) {
        await atomicWrite(folder, 'metadata.json', JSON.stringify(next, null, 2))
      } else {
        await publishWorkingFile(folder, meta, next, bytes)
      }
      await this.releaseBaseline(folder, next)
    })

    for (const listener of this.commitListeners) {
      try {
        listener({ id: meta.id, revision, hash, summary, changeTargets: committedParagraphTargets(validation) })
      } catch {
        // 监听端断开不能回滚已落盘的文档提交。
      }
    }
    return next
  }

  async saveTocPages(
    id: string,
    revision: number,
    pages: any[],
    options: { task: Record<string, any>; signal?: AbortSignal; scope: Record<string, boolean> },
  ) {
    const { task, signal, scope } = options
    return this.exclusive(id, revision, async (meta) => {
      this.assertWritable(meta, task)
      const source = await this.bytes(id, revision)
      const { bytes, affected } = writeNativeTocPageCache(source, pages, scope)
      if (!affected) return meta

      const validation = {
        ...meta.current.validation,
        operationReceipt: { kind: 'toc-page-cache' },
        nativeTocPageCache: { entries: pages.length, source: 'studio-preview' },
      }
      const fullReceipt = validation.fullFormatReceipt
      if (fullReceipt?.verification?.revision === revision && fullReceipt.verification.hash === meta.current.hash) {
        const { packageHash: _previous, ...proof } = fullReceipt.verification
        validation.fullFormatReceipt = {
          ...fullReceipt,
          verification: { ...proof, revision: revision + 1, hash: digest(bytes) },
        }
      }

      const preview = meta.preview ? { ...meta.preview, revision: revision + 1 } : undefined
      signal?.throwIfAborted()
      return this.commit(meta, bytes, '保存目录页码', validation, task, preview)
    })
  }

  async save(id: string, revision: number, bytes: Uint8Array) {
    return this.exclusive(id, revision, async (meta) => {
      this.assertWritable(meta)
      const before = await this.bytes(id, revision)
      if (digest(before) === digest(bytes)) return meta
      const { validation, data } = (await withPackageCache(async () => ({
        validation: compareManualSave(before, bytes),
        data: await inspect(bytes),
      }))) as { validation: any; data: any }
      return this.commit(
        meta,
        bytes,
        '保存文稿',
        qualityReport(data, validation, { contentVerified: false }),
        undefined,
        buildDocumentPreview(data, revision + 1),
      )
    })
  }

  apply(id: string, revision: number, operations: unknown[], signal?: AbortSignal) {
    return this.workflow.execute(id, revision, { kind: 'format', operations }, signal)
  }

  addCaptions(id: string, revision: number, captions: unknown[], signal?: AbortSignal) {
    return this.workflow.execute(id, revision, { kind: 'captions', captions }, signal)
  }

  async remove(id: string) {
    this.folder(id)
    if (this.locks.has(id)) throw problem('文档正在处理中，请稍后重试', 409)
    this.locks.add(id)
    try {
      await this.withFiles(id, async (folder) => {
        await this.loadMetadata(id, folder)
        await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      })
      return { id, deleted: true }
    } finally {
      this.locks.delete(id)
    }
  }
}
