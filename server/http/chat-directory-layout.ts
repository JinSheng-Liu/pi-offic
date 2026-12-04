import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { problem } from '../engine.ts'
import { completeDirectoryPageGroups, directoryPagePlan, existingTocIdentity } from '../document/directory/toc-cache.ts'
import { templateChecklist, templateUpdatedDirectory } from '../document/templates/layout-template.ts'
import { tocPageNumbersId, tocPageNumbersReason } from '../task-lifecycle.ts'
import { sendSseEvent } from './http-utils.ts'

function requestDirectoryLayout({
  revision,
  signal,
  announce,
  timeoutMs = 18000,
}: {
  revision: number
  signal: AbortSignal
  announce: (payload: { key: string; revision: number }) => void
  timeoutMs?: number
}) {
  const key = randomUUID()
  const { promise, resolve } = Promise.withResolvers<any>()
  let accepted = false
  const stop = () => {
    accepted = true
    resolve(null)
  }
  const timer = setTimeout(stop, timeoutMs)
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  return {
    async read() {
      try {
        signal.throwIfAborted()
        announce({ key, revision })
        return await promise
      } finally {
        accepted = true
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
      }
    },
    accept(replyKey: string, replyRevision: number, pages: unknown) {
      if (accepted || signal.aborted || replyKey !== key || replyRevision !== revision) {
        throw problem('目录页码计算请求已结束或修订已变化。', 409)
      }
      if (pages !== null && !Array.isArray(pages)) {
        throw problem('目录页码计算结果无效。', 422)
      }
      accepted = true
      resolve(pages)
    },
  }
}

export interface DirectoryLayoutContext {
  id: string
  res: ServerResponse
  store: any
  task: Record<string, any>
  taskContext: Record<string, any>
  checklist: Record<string, any>
  template?: Record<string, any>
  intent: { restrictions: string[] }
  readOnly: boolean
  resumeReadOnly: boolean
  directoryLayoutEnabled?: boolean
  tocRefreshFingerprint?: string
  signal: AbortSignal
}

export async function runDirectoryLayoutPass(ctx: DirectoryLayoutContext): Promise<void> {
  const {
    id,
    res,
    store,
    task,
    taskContext,
    checklist,
    template,
    intent,
    readOnly,
    resumeReadOnly,
    directoryLayoutEnabled,
    tocRefreshFingerprint,
    signal,
  } = ctx

  if (readOnly || resumeReadOnly) return

  let item = checklist.items.find((entry: any) => entry.id === tocPageNumbersId)
  const captionReport = template?.results?.find(
    (entry: any) => entry.id === 'captionListPages' && entry.state === 'addressed' && entry.total > 0,
  )
  const keepsDirectory = Boolean(template?.preserveToc || intent.restrictions.some((clause) => /目录/u.test(clause)))

  if (!item && !keepsDirectory && templateUpdatedDirectory(template)) {
    item = {
      id: tocPageNumbersId,
      label: '重算并核对目录页码',
      host: true,
      state: 'blocked',
      reason: tocPageNumbersReason,
    }
    checklist.items.push(item)
  }

  if (!directoryLayoutEnabled) {
    if (captionReport) {
      Object.assign(captionReport, {
        state: 'awaitingVerification',
        verified: 0,
        reason: '已绑定题注，实际图表清单页码待核验。',
      })
      templateChecklist(template, checklist, (await store.metadata(id)).revision)
    }
    return
  }

  const captionLists = Boolean(captionReport)
  if (!item && !captionLists) return

  const requested = { mainDirectory: Boolean(item) && !keepsDirectory, captionLists }
  const { revision, bytes } = await store.readSnapshot(id)

  const markMainBlocked = (reason: string) => {
    Object.assign(item, { state: 'blocked', revision, reason })
    delete item.proof
  }
  const markCaptionBlocked = (reason: string) => {
    Object.assign(captionReport, { state: 'awaitingVerification', verified: 0, reason })
    templateChecklist(template, checklist, revision)
  }
  const markRequestedBlocked = (reason: string) => {
    if (requested.mainDirectory) markMainBlocked(reason)
    if (requested.captionLists) markCaptionBlocked(reason)
  }

  if (item && keepsDirectory) {
    markMainBlocked('本次同时要求保留目录和重算页码，目录保持原样。')
  }

  let plan: any
  try {
    plan = directoryPagePlan(bytes, requested)
  } catch (error: any) {
    if (error.status !== 422) throw error
    markRequestedBlocked(error.message)
    return
  }

  if (plan.errors.mainDirectory) markMainBlocked(plan.errors.mainDirectory)
  if (plan.errors.captionLists) markCaptionBlocked(plan.errors.captionLists)
  if (!plan.anchors.length) return

  const refreshMatches = Boolean(
    plan.targets.mainDirectory.length &&
      tocRefreshFingerprint &&
      existingTocIdentity(bytes).fingerprint === tocRefreshFingerprint,
  )

  const pending = requestDirectoryLayout({
    revision,
    signal,
    announce: (payload: Record<string, any>) =>
      sendSseEvent(res, 'directory_layout', { id, ...payload, anchors: plan.anchors }),
  })
  taskContext.directoryLayout = pending

  try {
    const reported = await pending.read()
    signal.throwIfAborted()
    const { scope, pages } = completeDirectoryPageGroups(plan, reported ?? []) as {
      scope: Record<string, boolean>
      pages: any[]
    }
    if (plan.targets.mainDirectory.length && !scope.mainDirectory) {
      markMainBlocked('编辑器未返回完整的主目录页码。')
    }
    if (plan.targets.captionLists.length && !scope.captionLists) {
      markCaptionBlocked('编辑器未返回完整的图表清单页码。')
    }
    if (!pages.length) return

    const saved = await store.saveTocPages(id, revision, pages, { task, signal, scope })
    const current = saved.revision
    if (current !== revision && scope.mainDirectory && refreshMatches) {
      await taskContext.recordTocRefresh(current)
    }

    if (template && template.verifiedRevision === revision) {
      const count = plan.targets.captionLists.length
      if (scope.captionLists) captionReport.reason = `已按编辑器分页回读 ${count} 项图表清单页码。`
      template.verifiedRevision = current
      templateChecklist(template, checklist, current)
      const captionItem =
        scope.captionLists && checklist.items.find((entry: any) => entry.id === 'template-captionListPages')
      if (captionItem) {
        captionItem.proof = {
          requirementId: captionItem.id,
          revision: current,
          hash: saved.current.hash,
          passed: true,
          checked: count,
        }
      }
    }

    if (scope.mainDirectory) {
      const checked = plan.targets.mainDirectory.length
      Object.assign(item, {
        state: 'addressed',
        revision: current,
        reason: `已按编辑器分页回读 ${checked} 项目录页码。`,
        proof: { requirementId: item.id, revision: current, hash: saved.current.hash, passed: true, checked },
      })
    }
  } catch (error: any) {
    if (error.status !== 422) throw error
    markRequestedBlocked(error.message)
  } finally {
    delete taskContext.directoryLayout
  }
}
