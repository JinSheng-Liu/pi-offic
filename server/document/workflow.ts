import { runDocumentJob } from './document-jobs.ts'
import {problem} from './package.ts'

// 一次工具调用对应一个原子批次。取消时，之前已经提交的批次仍然有效。
export class DocumentWorkflow {
  constructor(store) { this.store = store }
  async execute(id, revision, batch, signal, verifyCandidate) {
    return this.store.exclusive(id, revision, async meta => {
      this.store.assertWritable(meta)
      signal?.throwIfAborted()
      if (batch.kind === 'swap-picture-media' && !verifyCandidate) throw problem('图片内容纠错缺少候选验证，未修改。', 422)
      const source = await this.store.bytes(id, revision)
      const reference = ['referenceCover', 'referenceAuthorization', 'referenceDeclaration'].includes(batch.kind)
        ? await this.store.bytes(batch.referenceId, batch.referenceRevision)
        : batch.kind === 'sample-front-matter' ? await this.store.sampleSource(batch.sourceHash) : undefined
      const workerStart = performance.now()
      const {result, summary, validation, inspection} = await runDocumentJob('batch', {source, reference, batch, revision}, signal)
      const workerMs = performance.now() - workerStart
      const structuralMapping=result.paragraphMap?{paragraphMap:result.paragraphMap,pictures:result.pictures}:undefined
      // 结构变化需要在锁内核验候选稿，回读通过后才能替换工作稿。
      if (verifyCandidate && result.hasChanges!==false) await verifyCandidate(result.bytes,meta,structuralMapping)
      if(structuralMapping&&!verifyCandidate)throw problem('结构修复缺少候选版面验证，未修改。',422)
      signal?.throwIfAborted()
      const persistStart = performance.now()
      // 没有实际改动时复用当前修订，避免使已有核验记录失效。
      const document = result.hasChanges===false ? meta : await this.store.commit(meta, result.bytes, summary, validation, this.store.taskContext.getStore())
      return {document, affected:result.affected, validation, hasChanges:result.hasChanges!==false,
        timings: {workerMs, persistMs: performance.now() - persistStart},
        ...(inspection && {inspection}),
        ...(result.verification ? {verification:result.verification} : {}),
        ...(result.verifiedCount!==undefined?{verifiedCount:result.verifiedCount}:{}),
        ...(result.auditOperations ? {auditOperations:result.auditOperations} : {}),
        ...(result.visualOperations ? {visualOperations:result.visualOperations} : {}),
        ...(structuralMapping ? {structuralMapping} : {}),
        ...(result.captions ? {captions:result.captions} : {})}
    })
  }
}
