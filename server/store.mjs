import {committedParagraphTargets} from './document/change-targets.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import {atomicReplace} from './atomic-replace.mjs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DocumentWorkflow } from './document/workflow.mjs'
import { createBlankDocument } from './document/blank.mjs'
import { unpack, digest, problem, inspect, compareProtected } from './engine.mjs'
import { qualityReport } from './document/quality-report.mjs'
import { buildDocumentPreview, PREVIEW_VERSION } from './document/preview.mjs'
import { captureParts, materializeParts, changedParts } from './document/part-history.mjs'

const workFiles = ['agent-working-a.tmp', 'agent-working-b.tmp']
const isWorkingFile = file => workFiles.includes(file)

export class DocumentStore {
  constructor(root) { this.taskContext = new AsyncLocalStorage(); this.root = root; this.locks = new Set(); this.workflow = new DocumentWorkflow(this); this.commitListeners = new Set() }
  withTask(task, operation) { return this.taskContext.run(task, operation) }
  withStep(label, operation) { const task=this.taskContext.getStore(); return task?this.withTask({...task,stepLabel:label},operation):operation() }
  async finishTask(id,task,result) {
    const meta=await this.metadata(id)
    return this.exclusive(id,meta.revision,async current=>{
      const last = current.versions.at(-1)
      if(last?.task?.id !== task.id)return
      const incomplete = result.conversationState === 'failed'
        || result.plans?.some(plan => plan.state !== 'executed' || plan.audit?.planTargetsVerified !== true)
        || result.checklist?.items.some(item => ['pending', 'awaitingVerification', 'blocked', 'needsDecision'].includes(item.state))
        || result.structuralAudit?.some(check => !check.passed)
        || result.templateApplication?.rulesVerified === false
      const state = ['paused', 'cancelled'].includes(result.conversationState) ? result.conversationState : incomplete ? 'partial' : 'finished'
      const next = { ...current, tasks: { ...current.tasks, [task.id]: { ...task, state, finishedAt: result.finishedAt } } }
      if (state === 'finished') {
        const previous = (current.savedVersions || []).at(-1)
        const previousHash = current.versions.find(v => v.revision === previous?.revision)?.hash
        next.savedVersions = (current.savedVersions || []).filter(v => v.taskId !== task.id)
        if (last.hash !== previousHash) next.savedVersions.push({ revision: last.revision, summary: task.summary, kind: 'task', taskId: task.id, time: result.finishedAt || last.time })
        next.pendingWork = null
      } else {
        next.pendingWork = { taskId: task.id, startRevision: current.pendingWork?.startRevision ?? task.startRevision, revision: current.revision, summary: task.summary }
      }
      await this.atomicMetadata(next)
      if (state === 'finished') await this.clearWorkingFiles(next)
    })
  }

  async publishPartial(id, revision) {
    return this.exclusive(id, revision, async meta => {
      if (!meta.pendingWork) throw problem('没有待保存的部分结果', 409)
      const next = { ...meta, pendingWork: null, savedVersions: [...(meta.savedVersions || []), {
        revision, summary: meta.pendingWork.summary, kind: 'partial', time: new Date().toISOString(),
      }] }
      await this.atomicMetadata(next)
      await this.clearWorkingFiles(next)
      return next
    })
  }
  onCommit(listener) { this.commitListeners.add(listener); return () => this.commitListeners.delete(listener) }
  folder(id) { if (!/^[a-f0-9-]{36}$/.test(id)) throw problem('文档 ID 无效'); return join(this.root, id) }
  async metadata(id) {
    try {
      const meta = JSON.parse(await readFile(join(this.folder(id), 'metadata.json'), 'utf8'))
      if (!meta.savedVersions) {
        meta.savedVersions = meta.versions.filter(v => !v.task || (
          meta.tasks?.[v.task.id]?.state === 'finished' &&
          meta.versions.filter(item => item.task?.id === v.task.id).at(-1)?.revision === v.revision
        )).map(v => ({ revision: v.revision, summary: v.task?.summary || v.summary, kind: v.task ? 'task' : 'manual', time: v.time }))
      }
      return meta
    }
    catch (e) { if (e.code === 'ENOENT') throw problem('文档不存在', 404); throw e }
  }
  async list() {
    await mkdir(this.root, { recursive: true })
    const entries = await readdir(this.root, { withFileTypes: true })
    const docs = []
    for (const e of entries) if (e.isDirectory() && /^[a-f0-9-]{36}$/.test(e.name)) {
      try {
        let meta = await this.metadata(e.name)
        if ((!meta.preview || meta.preview.revision !== meta.revision || meta.preview.version !== PREVIEW_VERSION) && !this.locks.has(meta.id)) {
          try {
            const bytes = await this.bytes(meta.id, meta.revision)
            const preview = buildDocumentPreview(await inspect(bytes), meta.revision)
            meta = await this.exclusive(meta.id, meta.revision, async latest => {
              const updated = { ...latest, preview }
              await this.atomicMetadata(updated)
              return updated
            })
          } catch {
            // 封面摘要补算失败不影响列表正常返回
          }
        }
        docs.push(meta)
      } catch (error) { if (error.status !== 404) throw error }
    }
    return docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }
  async atomicMetadata(meta) {
    const path = join(this.folder(meta.id), `metadata-${randomUUID()}.tmp`)
    try {
      await writeFile(path, JSON.stringify(meta, null, 2), { encoding: 'utf8', flag: 'wx', flush: true })
      await atomicReplace(path, join(this.folder(meta.id), 'metadata.json'))
    } finally { await rm(path, { force: true }).catch(() => {}) }
  }
  async create(name, bytes) {
    if (!bytes) {
      bytes = createBlankDocument()
    }
    unpack(bytes)
    const inspected = await inspect(bytes)
    const id = randomUUID(), now = new Date().toISOString()
    await mkdir(this.folder(id), { recursive: true })
    const file = 'original.docx'
    await writeFile(join(this.folder(id), file), bytes, { flag: 'wx' })
    const parts = await captureParts(this.folder(id), bytes)
    const safeName = String(name || '未命名文档.docx').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 160)
    const meta = { id, name: safeName.endsWith('.docx') ? safeName : `${safeName}.docx`, revision: 1, updatedAt: now,
      preview: buildDocumentPreview(inspected, 1),
      savedVersions: [{ revision: 1, summary: '原始文档', kind: 'original', time: now }],
      versions: [{ revision: 1, file, parts, hash: digest(bytes), size: bytes.length, time: now, summary: '原始文档',
        validation: qualityReport(inspected, { checks: ['DOCX 解析成功'], limitations: [] }, {contentVerified:false}) }] }
    await this.atomicMetadata(meta)
    return meta
  }
  async bytes(id, revision) {
    return (await this.readSnapshot(id, revision)).bytes
  }
  async readSnapshot(id, revision) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const meta = await this.metadata(id)
      const version = meta.versions.find(v => v.revision === (revision ?? meta.revision))
      if (!version) throw problem('版本不存在', 404)
      if (version.parts) {
        if (version.file) {
          const bytes = await readFile(join(this.folder(id), version.file)).catch(error => {
            if (error.code === 'ENOENT') return null
            throw error
          })
          if (bytes && digest(bytes) === version.hash) return { bytes, revision: version.revision }
        }
        return { bytes: await materializeParts(this.folder(id), version.parts), revision: version.revision }
      }
      if (!version.file) throw problem('中间工作稿已更新，请读取最新文稿', 410)
      const bytes = await readFile(join(this.folder(id), version.file)).catch(error => {
        if (isWorkingFile(version.file) && error.code === 'ENOENT') return null
        throw error
      })
      if (bytes && digest(bytes) === version.hash) return { bytes, revision: version.revision }
      if (!isWorkingFile(version.file)) throw problem('版本文件哈希不匹配，请恢复其他版本', 422)
    }
    throw problem('工作稿已变化，请重新读取', 409)
  }
  async clearWorkingFiles(meta) {
    const current = meta.versions.at(-1)?.file
    await Promise.all(workFiles.filter(file => file !== current).map(file =>
      rm(join(this.folder(meta.id), file), { force: true }).catch(() => {}),
    ))
  }
  async exclusive(id, expected, operation) {
    this.folder(id)
    if (this.locks.has(id)) throw problem('文档正在处理中，请稍后重试', 409)
    this.locks.add(id)
    try {
      const meta = await this.metadata(id)
      if (!Number.isInteger(expected) || expected !== meta.revision) throw problem('文档版本已变化，请重新加载后重试', 409)
      return await operation(meta)
    } finally { this.locks.delete(id) }
  }
  async commit(meta, bytes, summary, validation, task, preview) {
    const previous = meta.versions.at(-1)
    if (task && meta.pendingWork && task.id !== meta.pendingWork.taskId) {
      throw problem('请先继续、保留或撤销上一项未完成的校排', 409)
    }
    const revision = meta.revision + 1, time = new Date().toISOString(), hash = digest(bytes)
    const versions = []
    for (const version of meta.versions) {
      const parts = version.parts || (version.file ? await captureParts(this.folder(meta.id), await this.bytes(meta.id, version.revision)) : undefined)
      versions.push({ ...version, parts, ...(version.file === 'working.docx' || isWorkingFile(version.file) ? { file: undefined } : {}) })
    }
    const parts = await captureParts(this.folder(meta.id), bytes, versions.at(-1)?.parts)
    const file = 'working.docx'
    versions.push({ revision, file, parts, changedParts: changedParts(versions.at(-1)?.parts, parts), hash, size: bytes.length, time, summary, validation, ...(task ? { task } : {}) })
    const next = { ...meta, revision, updatedAt: time, ...(preview ? { preview } : {}), versions }
    next.pendingWork = task ? { taskId: task.id, startRevision: meta.pendingWork?.startRevision ?? task.startRevision, revision, summary: task.summary } : null
    if (!task && hash !== previous.hash) {
      next.savedVersions = [...(meta.savedVersions || []), { revision, summary, kind: 'manual', time }]
      next.pendingWork = null
    }
    await this.atomicMetadata(next)
    // The durable manifest is authoritative; a failed materialization can be rebuilt.
    const temporary = join(this.folder(meta.id), `working-${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, bytes, { flag: 'wx' })
      await atomicReplace(temporary, join(this.folder(meta.id), file))
    } catch { /* Reads rebuild the confirmed state from its immutable parts. */ }
    finally { await rm(temporary, { force: true }).catch(() => {}) }
    await this.clearWorkingFiles(next)
    for (const listener of this.commitListeners) { try { listener({id:meta.id, revision, summary, changeTargets: committedParagraphTargets(validation)}) } catch { /* A disconnected observer cannot roll back a committed version. */ } }
    return next
  }
  async save(id, revision, bytes) {
    return this.exclusive(id, revision, async meta => {
      const before = await this.bytes(id)
      if (digest(before) === digest(bytes)) return meta
      const validation = compareProtected(before, bytes, { formatting: false })
      const data = await inspect(bytes)
      return this.commit(meta, bytes, '保存文稿', qualityReport(data, validation, {contentVerified:false}), undefined, buildDocumentPreview(data, meta.revision + 1))
    })
  }
  async apply(id, revision, operations, signal) {
    return this.workflow.execute(id, revision, {kind:'format', operations}, signal)
  }
  async addCaptions(id, revision, captions, signal) {
    return this.workflow.execute(id, revision, {kind:'captions', captions}, signal)
  }
  async restore(id, revision, target) {
    return this.exclusive(id, revision, async meta => {
      const bytes = await this.bytes(id, target)
      unpack(bytes)
      const validation = meta.versions.find(version => version.revision === target).validation
      return this.commit(meta, bytes, '恢复工作文稿', { ...validation, checks: [...validation.checks, '回溯记录完整性校验'], limitations: [...validation.limitations, '恢复不重新验证排版'] })
    })
  }
  async remove(id) {
    const dir = this.folder(id)
    if (this.locks.has(id)) throw problem('文档正在处理中，请稍后重试', 409)
    this.locks.add(id)
    try {
      await this.metadata(id)
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      return { id, deleted: true }
    } finally {
      this.locks.delete(id)
    }
  }
}
