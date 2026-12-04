import { runDocumentJob } from './document/document-jobs.ts'
import { problem } from './document/package.ts'
import { executeFormatPlan } from './document/tasks/format-plan.ts'
import { fullFormatPackageHash } from './document/tasks/full-format.ts'
import { canReuseTaskIndices } from './task-coordinator.ts'

const COVERAGE_ID = 'full-format-coverage'

export function requireFullFormat(checklist: Record<string, any>): void {
  if (!checklist.items.some((item: any) => item.id === COVERAGE_ID)) {
    checklist.items.push({ id: COVERAGE_ID, label: '全文格式覆盖', state: 'pending' })
  }
}

export interface CreateFullFormatTaskOptions {
  store: any
  id: string
  task: Record<string, any>
  checklist: Record<string, any>
  signal?: AbortSignal
  persist: () => Promise<void>
  progress?: (report: Record<string, any>) => void
  saved?: Record<string, any>
  allowAbstractSplit?: boolean
  keepSignaturesTogether?: boolean
}

export function createFullFormatTask({
  store,
  id,
  task,
  checklist,
  signal,
  persist,
  progress,
  saved,
  allowAbstractSplit = false,
  keepSignaturesTogether = false,
}: CreateFullFormatTaskOptions) {
  const state: Record<string, any> = saved || {}
  let cache: Record<string, any> | undefined
  let checkedAtomic: Record<string, any> | undefined

  const startBytesAt = (meta: Record<string, any>) => store.taskStartBytes(meta, task.id)

  const inspectAt = async (meta: Record<string, any>): Promise<Record<string, any>> => {
    if (cache && cache.revision === meta.revision) return cache
    const start = await startBytesAt(meta)
    const bytes = meta.revision === task.startRevision ? start : await store.bytes(id, meta.revision)
    const began = performance.now()
    const audit = (await runDocumentJob('full-audit', { start, bytes, manifest: state.manifest }, signal)) as Record<string, any>
    state.timings.auditMs += Math.round(performance.now() - began)
    const nextCache: Record<string, any> = { ...audit, revision: meta.revision }
    cache = nextCache
    return nextCache
  }

  const upsertChecklistItem = (item: Record<string, any>) => {
    const index = checklist.items.findIndex((previous: any) => previous.id === item.id)
    if (index === -1) checklist.items.push(item)
    else checklist.items[index] = item
  }

  function publish(audit: Record<string, any>, failure?: string) {
    const { revision, preservation, groups } = audit
    const total = groups.reduce((count: number, group: any) => count + group.total, 0)
    const passed = groups.reduce((count: number, group: any) => count + group.passed, 0)
    const pending =
      state.manifest.unresolved.length || (!state.manifest.skipUncertain && state.manifest.uncertain.length)
    const coveragePassed = audit.coveragePassed ?? (total > 0 && total === passed && !failure)

    const blocked = groups.flatMap((group: any) =>
      group.blocked.map((item: any) => ({ ...item, label: group.label })),
    )
    const blockedHint = blocked.length
      ? ` ${blocked.length} 项无法安全修改（${blocked
          .slice(0, 3)
          .map((item: any) => `${item.label}：段落索引 ${item.index}，${item.reason}`)
          .join('；')}）。`
      : ''

    const paragraphCoveragePassed = audit.structures?.length ? total === passed && !failure : coveragePassed
    upsertChecklistItem({
      id: COVERAGE_ID,
      label: '全文格式覆盖',
      revision,
      state: paragraphCoveragePassed ? 'addressed' : 'blocked',
      reason:
        failure ||
        `${passed}/${total} 项段落格式目标已回读符合。${!total && !audit.structures?.length ? '没有可安全定位的目标。' : ''}${blockedHint}`,
    })
    upsertChecklistItem({
      id: 'full-format-preservation',
      label: '任务起点与当前稿保真',
      revision,
      state: preservation.passed ? 'addressed' : 'blocked',
      reason: preservation.passed ? '正文、复杂结构和未授权格式未变。' : preservation.reason,
    })

    if (pending) {
      upsertChecklistItem({
        id: 'full-format-unresolved',
        label: '未决排版范围',
        revision,
        state: 'needsDecision',
        reason: '未确定的段落或规则已保留未改。',
        question:
          state.manifest.unresolved[0] || `有 ${state.manifest.uncertain.length} 段无法可靠归类，请查看不确定项。`,
      })
    }

    state.verification = {
      revision,
      coveragePassed,
      preservation,
      total,
      passed,
      visualVerified: false,
      groups: groups.map(({ steps: _steps, ...group }: any) => group),
      uncertain: state.manifest.uncertain.length,
      unresolved: state.manifest.unresolved,
      ...(failure ? { failure } : {}),
    }
    return state.verification
  }

  async function restoreAtomic(meta: Record<string, any>) {
    const receipt = meta.current.validation?.fullFormatReceipt
    const proof = receipt?.verification
    const matchesHash =
      proof?.hash !== undefined
        ? proof.hash === meta.current.hash
        : proof?.packageHash === fullFormatPackageHash(await store.bytes(id, meta.revision))

    if (receipt?.startHash === state.manifest.startHash && proof?.revision === meta.revision && matchesHash) {
      return proof
    }
    throw problem('当前稿与全文验收凭证不一致，不能自动重放或关闭任务', 409)
  }

  function publishAtomic(proof: Record<string, any>) {
    const report = publish(proof)
    for (const { role, label, state: status, reason } of proof.structures) {
      upsertChecklistItem({
        id: `full-format-${role}`,
        label,
        state: status,
        revision: proof.revision,
        reason: reason || '指定目标已写入并回读。',
      })
    }
    state.verification = { ...report, ...proof }
    return state.verification
  }

  return {
    state,

    async execute(args: Record<string, any>, options: { resume?: boolean } = {}) {
      const resume = options.resume ?? false
      let meta = await store.metadata(id)
      if (args.revision !== meta.revision) {
        throw problem('工作稿修订已变化，请按当前修订继续', 409)
      }

      if (!state.manifest) {
        if (args.splitInlineAbstracts === true && !allowAbstractSplit) {
          throw problem('拆分同段摘要需要用户明确允许，未写入', 422)
        }
        if (meta.revision !== task.startRevision) {
          throw problem('已有写入，不能在同一任务首次锁定全文范围；请按当前稿单独发起全文任务', 409)
        }
        const began = performance.now()
        const structure = keepSignaturesTogether ? { ...args.structure, keepSignaturesTogether } : args.structure
        state.manifest = await runDocumentJob(
          'full-freeze',
          {
            bytes: await startBytesAt(meta),
            rules: args.rules,
            revision: meta.revision,
            options: {
              atomic: true,
              structure,
              skipUncertain: args.skipUncertain === true,
              unresolved: args.unresolved,
              splitInlineAbstracts: args.splitInlineAbstracts === true,
            },
          },
          signal,
        )
        state.timings = {
          inventoryMs: Math.round(performance.now() - began),
          workerMs: 0,
          persistMs: 0,
          auditMs: 0,
        }
        requireFullFormat(checklist)
        for (const item of state.manifest.structurePreflight || []) {
          upsertChecklistItem({ ...item, id: `full-format-${item.role}`, revision: meta.revision })
        }
        await persist()
      } else if (
        args.rules ||
        args.structure ||
        args.unresolved ||
        args.skipUncertain !== undefined ||
        args.splitInlineAbstracts !== undefined
      ) {
        throw problem('全文目标已锁定；续跑仅提供当前修订，不得重新定义规则', 409)
      }

      if (state.manifest.schema === 2) {
        const cached = checkedAtomic ?? state.verification
        const previous =
          meta.revision === state.manifest.startRevision
            ? cached?.revision === meta.revision &&
              cached.hash === meta.current.hash &&
              cached.preservation?.passed &&
              Array.isArray(cached.structures)
              ? cached
              : undefined
            : await restoreAtomic(meta)

        let proof = previous
        if (!previous || (resume && previous.structures.some((item: any) => item.state === 'blocked'))) {
          const result = await store.workflow.execute(
            id,
            meta.revision,
            { kind: 'full-format', manifest: state.manifest, previous },
            signal,
          )
          proof = result.verification
          state.timings.workerMs += Math.round(result.timings.workerMs)
          state.timings.persistMs += Math.round(result.timings.persistMs)
        }

        checkedAtomic = proof
        const report = publishAtomic(proof)
        await persist()
        return {
          ...report,
          groups: report.groups.map(({ remaining, blocked, ...group }: any) => ({
            ...group,
            remaining: remaining.slice(0, 8),
            blocked: blocked.slice(0, 8),
          })),
          examples: state.manifest.uncertain.slice(0, 8),
          timings: state.timings,
        }
      }

      const before = await inspectAt(meta)
      const reusable = canReuseTaskIndices(meta.activeTask.steps, state.manifest.startRevision, meta.revision)
      let failure: string | undefined = !before.preservation.passed
        ? before.preservation.reason
        : !reusable
          ? '任务包含索引变化，必须重新定位后再处理。'
          : undefined

      if (!failure) {
        const operations = before.groups.flatMap((group: any) =>
          group.steps.map((operation: any) => ({ label: group.label, operation })),
        )
        const steps: Array<{ label: string; operations: any[] }> = []
        const batch: any[] = []
        for (const entry of operations) {
          if (entry.operation.scope === 'text') {
            if (batch.length) steps.push({ label: '全文段落格式', operations: batch.splice(0) })
            steps.push({ label: entry.label, operations: [entry.operation] })
          } else {
            batch.push(entry.operation)
          }
        }
        if (batch.length) steps.push({ label: '全文段落格式', operations: batch })

        for (let offset = 0; offset < steps.length; offset += 100) {
          const plan = await executeFormatPlan(
            store,
            id,
            meta.revision,
            steps.slice(offset, offset + 100),
            signal,
            progress as any,
            {
              audit: false,
              onTiming: (timing: Record<string, number>) => {
                state.timings.workerMs += Math.round(timing.workerMs)
                state.timings.persistMs += Math.round(timing.persistMs)
              },
            } as any,
          )
          signal?.throwIfAborted()
          meta = await store.metadata(id)
          if (plan.state !== 'executed') {
            failure = (plan.steps.find((step: any) => step.reason) as any)?.reason || '全文格式批次未执行完'
            break
          }
        }
      }

      const report = publish(await inspectAt(meta), failure)
      await persist()
      return {
        ...report,
        groups: report.groups.map(({ remaining, blocked, ...group }: any) => ({
          ...group,
          remaining: remaining.slice(0, 8),
          blocked: blocked.slice(0, 8),
        })),
        examples: state.manifest.uncertain.slice(0, 8),
        timings: state.timings,
      }
    },

    async recheck() {
      if (!state.manifest) return
      const meta = await store.metadata(id)
      if (state.manifest.schema === 2) {
        if (meta.revision !== state.manifest.startRevision) {
          const proof =
            checkedAtomic && checkedAtomic.revision === meta.revision && checkedAtomic.hash === meta.current.hash
              ? checkedAtomic
              : await restoreAtomic(meta)
          publishAtomic(proof)
        }
        return
      }
      const failure = state.verification?.revision === meta.revision ? state.verification.failure : undefined
      publish(await inspectAt(meta), failure)
    },
  }
}
