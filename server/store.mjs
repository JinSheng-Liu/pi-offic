import { committedParagraphTargets } from './document/change-targets.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, readFile, readdir, rm, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicReplace } from './atomic-replace.mjs'
import { DocumentWorkflow } from './document/workflow.mjs'
import { createBlankDocument } from './document/blank.mjs'
import { digest, problem, inspect } from './engine.mjs'
import { compareManualSave, withPackageCache } from './document/package.mjs'
import { qualityReport } from './document/quality-report.mjs'
import { buildDocumentPreview } from './document/preview.mjs'
import { preservesTaskIndices, taskLifecycleState } from './task-lifecycle.mjs'
import { atomicWrite, publishWorkingFile, readWorkingFile, recoverWorkingCommit, workingFile, workingSchema } from './document/working-file.mjs'

const baselineFile = '.task-baseline'
const unfinished = () => problem('该文稿正在校排，请暂停后再操作', 409)
const conflict = () => problem('工作稿已更新，请重新读取当前稿', 409)

export class DocumentStore {
  constructor(root) {
    this.root = root
    this.taskContext = new AsyncLocalStorage()
    this.locks = new Set()
    this.fileOperations = new Map()
    this.workflow = new DocumentWorkflow(this)
    this.commitListeners = new Set()
  }

  withTask(task, operation) { return this.taskContext.run(task, operation) }
  withStep(label, operation) {
    const task = this.taskContext.getStore()
    return task ? this.withTask({ ...task, stepLabel: label }, operation) : operation()
  }
  onCommit(listener) { this.commitListeners.add(listener); return () => this.commitListeners.delete(listener) }
  folder(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw problem('文档 ID 无效')
    return join(this.root, id)
  }

  // Readers can run during Worker computation, but not across the physical publish boundary.
  async withFiles(id, operation) {
    const folder = this.folder(id)
    const previous = this.fileOperations.get(id)
    const pending = (previous || Promise.resolve()).then(() => operation(folder))
    const settled = pending.catch(() => {})
    this.fileOperations.set(id, settled)
    try { return await pending }
    finally { if (this.fileOperations.get(id) === settled) this.fileOperations.delete(id) }
  }

  async loadMetadata(id, folder) {
    let meta
    try { meta = JSON.parse(await readFile(join(folder, 'metadata.json'), 'utf8')) }
    catch (error) {
      if (error instanceof SyntaxError) throw problem('文档元数据无法读取', 422)
      if (error.code === 'ENOENT') throw problem('文档不存在', 404)
      throw error
    }
    if (meta?.schema && meta.schema !== workingSchema) {
      throw Object.assign(problem('此工作区使用不受支持的旧存储格式', 422), { reason: 'legacy', documentName: typeof meta.name === 'string' ? meta.name : undefined })
    }
    if (meta?.schema !== workingSchema || meta.id !== id || typeof meta.name !== 'string' ||
      typeof meta.updatedAt !== 'string' || !Number.isSafeInteger(meta.revision) || meta.revision < 1 ||
      !/^[a-f0-9]{64}$/.test(meta.current?.hash) || !meta.current.validation) {
      throw problem('文档元数据不完整', 422)
    }
    const current = await recoverWorkingCommit(folder, meta)
    await this.releaseBaseline(folder, current)
    return current
  }

  metadata(id) { return this.withFiles(id, folder => this.loadMetadata(id, folder)) }

  async releaseBaseline(folder, meta) {
    await rm(join(folder, `${baselineFile}.tmp`), { force: true }).catch(() => {})
    if (!meta.activeTask?.baselineHash) await rm(join(folder, baselineFile), { force: true }).catch(() => {})
  }

  async list() {
    await mkdir(this.root, { recursive: true })
    const entries = await readdir(this.root, { withFileTypes: true })
    const documents = [], unavailable = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue
      try { documents.push(await this.metadata(entry.name)) }
      catch (error) {
        if (error.status === 404) continue
        if (error.status !== 422 && !['EACCES', 'EPERM', 'EISDIR'].includes(error.code)) throw error
        unavailable.push({ id: entry.name, name: error.documentName || entry.name, reason: error.reason || 'invalid' })
      }
    }
    documents.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    unavailable.sort((a, b) => a.id.localeCompare(b.id))
    return { documents, unavailable }
  }

  atomicMetadata(meta) {
    return this.withFiles(meta.id, async folder => {
      await atomicWrite(folder, 'metadata.json', JSON.stringify(meta, null, 2))
      await this.releaseBaseline(folder, meta)
    })
  }

  async create(name, bytes = createBlankDocument()) {
    const inspected = await inspect(bytes)
    const id = randomUUID(), updatedAt = new Date().toISOString()
    const folder = this.folder(id)
    const safeName = String(name || '未命名文档.docx').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 160)
    await mkdir(folder, { recursive: true })
    try {
      const current = { hash: digest(bytes), validation: qualityReport(inspected, { checks: ['DOCX 解析成功'], limitations: [] }, { contentVerified: false }) }
      const meta = { schema: workingSchema, id, name: /\.docx$/i.test(safeName) ? safeName : `${safeName}.docx`,
        revision: 1, updatedAt, current, preview: buildDocumentPreview(inspected, 1), activeTask: null }
      await atomicWrite(folder, workingFile, bytes)
      await this.atomicMetadata(meta)
      return meta
    } catch (error) {
      await rm(folder, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  async bytes(id, revision) { return (await this.readSnapshot(id, revision)).bytes }

  async saveSampleSource(bytes) {
    const hash = digest(bytes)
    const folder = join(this.root,'template-sources')
    await mkdir(folder,{recursive:true})
    const name = `${hash}.docx`
    const alreadySaved = await readFile(join(folder,name)).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!alreadySaved || digest(alreadySaved) !== hash) {
      // The staging name is unique even when two tabs upload the same sample.
      const staging = `${randomUUID()}.docx`
      await atomicWrite(folder,staging,bytes)
      try {
        await atomicReplace(join(folder,staging),join(folder,name))
      } finally { await rm(join(folder,staging),{force:true}) }
    } else {
      const now = new Date()
      await utimes(join(folder,name), now, now)
    }
    return hash
  }

  async sampleSource(hash) {
    if (!/^[a-f0-9]{64}$/u.test(hash)) throw problem('样板来源无效，请重新上传',422)
    const bytes = await readFile(join(this.root,'template-sources',`${hash}.docx`)).catch(error => {
      if (error.code === 'ENOENT') throw problem('找不到样板版式来源，请重新上传',422)
      throw error
    })
    if (digest(bytes) !== hash) throw problem('样板版式来源与上传文件不匹配，请重新上传',422)
    return bytes
  }

  readSnapshot(id, expected) {
    return this.withFiles(id, async folder => {
      const meta = await this.loadMetadata(id, folder)
      if (expected !== undefined && expected !== meta.revision) throw conflict()
      return { bytes: await readWorkingFile(folder, meta.current.hash), revision: meta.revision, validation: meta.current.validation }
    })
  }

  async exclusive(id, expected, operation) {
    this.folder(id)
    if (this.locks.has(id)) throw problem('文档正在处理中，请稍后重试', 409)
    this.locks.add(id)
    try {
      const meta = await this.metadata(id)
      if (expected !== meta.revision) throw conflict()
      return await operation(meta)
    } finally { this.locks.delete(id) }
  }

  async beginTask(id, revision, task, resume = false) {
    return this.exclusive(id, revision, async meta => {
      if (resume && meta.activeTask?.id !== task.id) throw problem('找不到可继续的任务', 409)
      if (!resume && meta.activeTask?.state === 'running') throw unfinished()
      const activeTask = resume ? { ...meta.activeTask, state: 'running' }
        : { ...task, startRevision: revision, state: 'running', steps: [] }
      const next = { ...meta, activeTask }
      if (!resume) delete next.closedTask
      await this.atomicMetadata(next)
      return next
    })
  }

  taskStartBytes(meta, taskId) {
    return this.withFiles(meta.id, async folder => {
      const current = await this.loadMetadata(meta.id, folder)
      const task = current.activeTask
      if (task?.id !== taskId) throw unfinished()
      if (!task.steps.length) {
        if (current.revision !== task.startRevision) throw conflict()
        return readWorkingFile(folder, current.current.hash)
      }
      const bytes = await readFile(join(folder, baselineFile)).catch(error => {
        if (error.code === 'ENOENT') throw problem('任务验收基线缺失，请按当前稿重新发起任务', 422)
        throw error
      })
      if (digest(bytes) !== task.baselineHash) throw problem('任务验收基线校验失败，请按当前稿重新发起任务', 422)
      return bytes
    })
  }

  assertWritable(meta, task = this.taskContext.getStore()) {
    if (task ? meta.activeTask?.id !== task.id || meta.activeTask.state !== 'running' : meta.activeTask?.state === 'running') {
      throw unfinished()
    }
  }

  async finishTask(id, task, result) {
    const meta = await this.metadata(id)
    return this.exclusive(id, meta.revision, async current => {
      if (current.activeTask?.id !== task.id) return current
      if (result.currentRevision !== undefined && current.revision !== result.currentRevision) throw conflict()
      const state = taskLifecycleState(result)
      const next = state === 'finished' ? this.closeTask(current, state) : { ...current, activeTask: { ...current.activeTask, state } }
      await this.atomicMetadata(next)
      return next
    })
  }

  closeTask(meta, state) {
    return { ...meta, activeTask: null, closedTask: { id: meta.activeTask.id, state } }
  }

  async commit(meta, bytes, summary, validation, task, preview) {
    this.assertWritable(meta, task)
    const hash = digest(bytes)
    const revision = meta.revision + 1, time = new Date().toISOString()
    const step = { revision, summary: task?.stepLabel || summary, time, ...(task ? {indicesPreserved:preservesTaskIndices(validation.operationReceipt) === true} : {}) }
    const firstTaskWrite = task && !meta.activeTask.steps.length
    const activeTask = task ? { ...meta.activeTask, steps: [...meta.activeTask.steps, step],
      ...(firstTaskWrite && { baselineHash: meta.current.hash }) } : null
    const base = !task && meta.activeTask ? this.closeTask(meta, 'closed') : meta
    const next = { ...base, revision, updatedAt: time, current: { hash, validation }, activeTask,
      ...(preview ? { preview } : {}) }
    await this.withFiles(meta.id, async folder => {
      if (firstTaskWrite) await atomicWrite(folder, baselineFile, await readWorkingFile(folder, meta.current.hash))
      if (hash === meta.current.hash) await atomicWrite(folder, 'metadata.json', JSON.stringify(next, null, 2))
      else await publishWorkingFile(folder, meta, next, bytes)
      await this.releaseBaseline(folder, next)
    })
    for (const listener of this.commitListeners) {
      try { listener({ id: meta.id, revision, hash, summary, changeTargets: committedParagraphTargets(validation) }) }
      catch { /* A disconnected observer cannot roll back a commit. */ }
    }
    return next
  }

  async save(id, revision, bytes) {
    return this.exclusive(id, revision, async meta => {
      this.assertWritable(meta)
      const before = await this.bytes(id, revision)
      if (digest(before) === digest(bytes)) return meta
      const { validation, data } = await withPackageCache(async () => ({ validation: compareManualSave(before, bytes), data: await inspect(bytes) }))
      return this.commit(meta, bytes, '保存文稿', qualityReport(data, validation, { contentVerified: false }), undefined, buildDocumentPreview(data, revision + 1))
    })
  }
  async apply(id, revision, operations, signal) { return this.workflow.execute(id, revision, { kind: 'format', operations }, signal) }
  async addCaptions(id, revision, captions, signal) { return this.workflow.execute(id, revision, { kind: 'captions', captions }, signal) }
  async remove(id) {
    this.folder(id)
    if (this.locks.has(id)) throw problem('文档正在处理中，请稍后重试', 409)
    this.locks.add(id)
    try {
      await this.withFiles(id, async folder => {
        await this.loadMetadata(id, folder)
        await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      })
      return { id, deleted: true }
    } finally { this.locks.delete(id) }
  }
}
