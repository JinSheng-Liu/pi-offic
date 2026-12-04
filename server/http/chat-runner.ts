import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TaskMode } from '../../shared/studio-contract.types.ts'
import type { AccountClient } from '../accounts/client.ts'
import { resolveChatTask, resolveChatTemplate, validateChatRequest } from '../chat-request.ts'
import { existingTocIdentity } from '../document/directory/toc-cache.ts'
import { readFormatChecklist, verifiedFormatProgress } from '../document/tasks/format-checklist.ts'
import { requestsSignatureTogether, scopedTableWidthRequest, singleDocumentOperation } from '../document/tasks/task-intent.ts'
import { retiredTemplateItems, templateChecklist } from '../document/templates/layout-template.ts'
import { problem } from '../engine.ts'
import { createFullFormatTask, requireFullFormat } from '../full-format-task.ts'
import {
  buildTaskGuidance,
  createDocumentLoopGuard,
  createTaskReadCache,
  createTaskResultPager,
  DOCUMENT_READ_OPERATIONS,
  FULL_FORMAT_OPERATIONS,
  resolveActiveToolsForTask,
  resolveOrdinaryOperations,
  TEMPLATE_OPERATIONS,
} from '../pi/index.ts'
import type { DocumentSessionEntry, ModelSettingsConfig } from '../pi/pi.types.ts'
import { finishBoundTables } from '../tabular-task.ts'
import {
  createChecklist,
  isDirectoryPageCommand,
  refreshChecklistEvidence,
  resumeChecklist,
  runToTaskBoundary,
} from '../task-checklist.ts'
import { createEvidenceRevalidator, finalizeTask, recoverTaskFinalization } from '../task-coordinator.ts'
import { tocPageNumbersId } from '../task-lifecycle.ts'
import { readTaskResult, saveTaskResult, taskResult } from '../task-result.ts'
import { buildTaskTargets, createTaskAuditReader } from './chat-audit.ts'
import { runDirectDirectoryPath, runDirectTableOrLocalPath, runDirectTemplatePath } from './chat-direct-paths.ts'
import { runDirectoryLayoutPass } from './chat-directory-layout.ts'
import { createChatEventHandler } from './chat-events.ts'
import { resolveChatScopeAndRequirements } from './chat-scope.ts'
import { buildConfiguredModel, readRequestJson, sanitizeTaskResult, sendSseEvent } from './http-utils.ts'

export interface ChatRunnerDeps {
  store: any
  templates: any
  activeTasks: Set<string>
  taskPlans: Map<string, any[]>
  planListeners: Map<string, any>
  taskChecklists: Map<string, any>
  modelSettings: ModelSettingsConfig
  accountClient?: AccountClient
  getSession: (id: string) => Promise<DocumentSessionEntry & { cancel?: (() => void) | null }>
}

export function createChatRunner(deps: ChatRunnerDeps) {
  const { store, templates, activeTasks, taskPlans, planListeners, taskChecklists, modelSettings, accountClient, getSession } = deps

  async function executeChat(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    const input = await readRequestJson(req)
    const selection = validateChatRequest(input)
    const previousTask = await readTaskResult(store.folder(id))
    const document = await recoverTaskFinalization(store, await store.metadata(id), previousTask)
    if (!Number.isInteger(input.revision) || input.revision !== document.revision) {
      throw problem('文档版本已变化，请重新加载后重试', 409)
    }

    const { active, continuing, resumed, resumedTableWidth } = await resolveChatTask({
      input,
      id,
      document,
      previousTask,
      store,
    })
    const template = await resolveChatTemplate(input, resumed, templates)
    const entry = await getSession(id)
    if (entry.active) throw problem('该文档已有 AI 任务运行中', 409)

    const abort = new AbortController()
    abort.signal.addEventListener('abort', () => void entry.session.abort(), { once: true })
    const disconnect = () => abort.abort()
    const interrupted = 'paused'

    let finish: ((state: string, error?: string) => Promise<any>) | undefined
    let stopCommits: (() => void) | undefined
    let unsubscribe: (() => void) | undefined
    let previousTools: string[] | undefined
    let modelAccountError: (Error & { status?: number }) | undefined

    entry.active = true
    try {
      req.on('aborted', disconnect)
      res.on('close', disconnect)
      entry.cancel = disconnect
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive' })
      res.flushHeaders()

      const task = {
        id: active?.id || randomUUID(),
        summary: active?.summary || (template ? `模板「${template.template.name}」` : input.message.trim().replace(/\s+/gu, ' ').slice(0, 100)),
        startRevision: active?.startRevision ?? input.revision,
        startedAt: active?.startedAt || new Date().toISOString(),
        ...(template ? { template: { name: template.template.name, version: template.template.version } } : {}),
      }

      const requestHistory = continuing && resumed ? [...(resumed.requestHistory || []), resumed.request].filter(Boolean) : []
      const commits = active?.steps.map(({ revision, summary }: any) => ({ revision, summary })) || []
      const checklist =
        continuing && resumed
          ? resumeChecklist(resumed.checklist, [...requestHistory, input.message].join('\n'))
          : createChecklist(input.message)

      if (template) {
        delete template.question
        delete template.verifiedRevision
        delete template.results
        checklist.items = checklist.items.filter((item: any) => !retiredTemplateItems.has(item.id.replace(/^template-/u, '')))
        checklist.requiresPlan = true
        templateChecklist(template, checklist, input.revision)
      }

      let baselineBytes: Promise<Uint8Array> | undefined
      const startBytes = () => (baselineBytes ??= continuing ? store.taskStartBytes(document, task.id) : store.bytes(id, input.revision))

      const scope = await resolveChatScopeAndRequirements({
        id,
        input,
        selection,
        continuing,
        resumed,
        requestHistory,
        template,
        checklist,
        store,
        readInspection: entry.readInspection,
        startBytes,
      })

      const fullMode = scope.intent.mode === 'full'
      if (fullMode) requireFullFormat(checklist)

      const originalRequest = [...requestHistory, input.message].join('\n')
      const promptRequest = selection
        ? input.message.replace(/^\[当前编辑器选区提示：[\s\S]*?按全文执行。\]\r?\n/u, '')
        : input.message

      const targets = await buildTaskTargets({
        template,
        readOnly: scope.readOnly,
        fullMode,
        startBytes,
        originalRequest,
        reference: scope.reference,
        pageRules: scope.pageRules,
        footerOperation: scope.footerOperation,
      })

      for (const target of targets) {
        const existing = checklist.items.find((item: any) => item.id === target.id)
        if (existing) existing.host = true
        else checklist.items.push({ id: target.id, label: target.label, host: true, state: 'pending' })
      }

      let tocRefreshFingerprint: string | undefined = resumed?.tocRefreshFingerprint
      const readAudit = createTaskAuditReader({
        id,
        store,
        readInspection: entry.readInspection,
        targets,
        reference: scope.reference,
        pageRules: scope.pageRules,
        footerOperation: scope.footerOperation,
        getTocRefreshFingerprint: () => tocRefreshFingerprint,
      })

      const evidence = (resumed?.checklist?.items || []).flatMap((item: any) =>
        item.evidence?.revision === input.revision ? [item.evidence] : [],
      )
      const revalidator = createEvidenceRevalidator({ store, id, readInspection: entry.readInspection })
      const metrics = {
        modelRequests: 0,
        modelHeadersMs: 0,
        modelStreamMs: 0,
        toolCalls: 0,
        repeatedReads: 0,
        effectiveReads: 0,
        repeatedFailures: 0,
        substantiveCommits: 0,
        firstCommitMs: null as number | null,
      }
      const began = performance.now()
      const loop = createDocumentLoopGuard()
      let full: any

      const tableOrdinal = scope.resumeReadOnly
        ? undefined
        : continuing
          ? resumedTableWidth
          : !selection && scope.intent.mode === 'ordinary'
            ? scopedTableWidthRequest(scope.authorizationText)
            : undefined
      const scopedTables = tableOrdinal === undefined ? undefined : (await entry.readInspection(await startBytes())).tables
      const tableWidthItem = 'scoped-table-width'
      const directTemplate = Boolean(template?.template.sample && (template.scope || template.fixedScope))
      const directDirectory = Boolean(
        !continuing && !template && !scope.readOnly && input.directoryLayout === true &&
          isDirectoryPageCommand(input.message) && checklist.items.some((item: any) => item.id === tocPageNumbersId),
      )
      const directTable = Boolean(
        tableOrdinal !== undefined && (resumedTableWidth !== undefined || scopedTables?.every((table: any) => table.topLevel)),
      )

      const storedTask = () => ({
        ...(scope.resolvesLocal || resumed?.authorizationText ? { authorizationText: scope.authorizationText } : {}),
        taskId: task.id,
        request: input.message,
        requestHistory,
        taskStartRevision: task.startRevision,
        ...(scope.paragraphScope !== undefined ? { paragraphScope: scope.paragraphScope } : {}),
        ...(scope.getRequirements().length > 0 ? { requirements: scope.getRequirements() } : {}),
        ...(scope.reference ? { reference: scope.reference } : {}),
        ...(scope.pageRules.length ? { pageRules: scope.pageRules } : {}),
        ...(tocRefreshFingerprint ? { tocRefreshFingerprint } : {}),
        ...(directTable ? { scopedTableWidth: tableOrdinal } : resumedTableWidth !== undefined ? { scopedTableWidth: resumedTableWidth } : {}),
        ...(full ? { fullFormat: full.state } : {}),
        ...((!scope.readOnly && checklist.requiresPlan) || full || directTable || commits.length
          ? { metrics: { ...metrics, agentTurns: loop.turns, totalMs: Math.round(performance.now() - began) } }
          : {}),
        ...(template
          ? {
              templateSnapshot: template,
              templateStartRevision: task.startRevision,
              templateStartedAt: task.startedAt,
              templateRequest: resumed?.templateRequest || input.message,
            }
          : {}),
      })

      const persistChecklist = async () => {
        await saveTaskResult(store.folder(id), {
          ...taskResult('running', task.startRevision, (await store.metadata(id)).revision, commits, undefined, taskPlans.get(id) || []),
          ...storedTask(),
          checklist,
        })
        sendSseEvent(res, 'checklist', checklist)
      }

      const allowAbstractSplit =
        scope.authorizationText.split(/\r?\n/u).some((line: string) => line.trim() === '允许将同段摘要的标题和正文拆成两个段落。') ||
        input.message.split(/\r?\n/u).some((line: string) => line.trim() === '允许将同段摘要的标题和正文拆成两个段落。')

      if (fullMode) {
        full = createFullFormatTask({
          store,
          id,
          task,
          checklist,
          signal: abort.signal,
          persist: persistChecklist,
          progress: (progress) => planListeners.get(id)?.(progress),
          saved: resumed?.fullFormat,
          allowAbstractSplit,
          keepSignaturesTogether: requestsSignatureTogether(scope.authorizationText),
        })
      }

      let activeTemplateToolId: string | undefined
      let activeFormattingToolId: string | undefined

      const taskContext: Record<string, any> = {
        checklist,
        evidence,
        targets,
        readAudit,
        persist: persistChecklist,
        full,
        metrics,
        boundedFormat: scope.boundedFormat,
        paragraphScope: scope.paragraphScope,
        intent: scope.intent,
        local: scope.local,
        verifyLocal: scope.verifyLocal,
        verifyRequirements: scope.verifyRequirements,
        authorizationText: scope.authorizationText,
        reference: scope.reference,
        resumeReadOnly: scope.resumeReadOnly,
        promptSelection: scope.promptSelection,
        async recordTocRefresh(revision: number) {
          const bytes = await store.bytes(id, revision)
          try {
            tocRefreshFingerprint = existingTocIdentity(bytes).fingerprint
          } catch (error: any) {
            if (error.status !== 422) throw error
          }
        },
        templatePhase: (message: string) => {
          if (!res.destroyed && activeTemplateToolId) {
            sendSseEvent(res, 'tool', { id: activeTemplateToolId, name: 'apply_template', label: '应用模板规则', state: 'running', summary: message })
          }
        },
        template,
        get requirements() {
          return scope.getRequirements()
        },
        set requirements(value: any[]) {
          scope.setRequirements(value)
        },
        readFormatChecklist: (revision: number) => readFormatChecklist(checklist, taskPlans.get(id) || [], revision, revalidator),
        readSavedPlans: (revision: number) => revalidator.plans(taskPlans.get(id) || [], revision),
        verifiedProgress: (revision: number) => verifiedFormatProgress(taskPlans.get(id) || [], revision),
        failedCalls: new Map(),
        reads: createTaskReadCache(),
        currentHash: document.current.hash,
        pageRules: scope.pageRules,
        footerOperation: scope.footerOperation,
        pages: createTaskResultPager(),
        requests: [...requestHistory, promptRequest],
        readOnly: scope.readOnly,
        loop,
        commits,
        startRevision: task.startRevision,
        currentRevision: input.revision,
      }

      const finishDirectoryLayout = () =>
        runDirectoryLayoutPass({
          id,
          res,
          store,
          task,
          taskContext,
          checklist,
          template,
          intent: scope.intent,
          readOnly: scope.readOnly,
          resumeReadOnly: scope.resumeReadOnly,
          directoryLayoutEnabled: input.directoryLayout,
          tocRefreshFingerprint,
          signal: abort.signal,
        })

      if (directTable && !checklist.items.some((item: any) => item.id === tableWidthItem)) {
        checklist.items.push({ id: tableWidthItem, label: `第 ${tableOrdinal} 张表格适配版心`, state: 'pending' })
      }
      if (scope.directLocal) scope.setHostItem({ id: scope.local!.id, label: scope.local!.label, host: true, requirement: true, state: 'pending' })

      taskContext.fetchModel = accountClient?.modelFetch(req, (error) => {
        modelAccountError = error
      })
      taskChecklists.set(id, taskContext)

      previousTools = entry.session.getActiveToolNames()
      const mode = scope.intent.mode as TaskMode
      const isReadOnlyTurn = scope.readOnly || scope.resumeReadOnly || scope.localConflict || (mode === 'local' && !scope.directLocal)
      const allowedOperations = isReadOnlyTurn
        ? [...DOCUMENT_READ_OPERATIONS, ...(scope.getRequirements().length || resumed?.plans?.length ? ['verify_formatting'] : [])]
        : template
          ? TEMPLATE_OPERATIONS
          : full
            ? FULL_FORMAT_OPERATIONS
            : mode === 'local'
              ? DOCUMENT_READ_OPERATIONS
              : scope.boundedFormat
                ? [...DOCUMENT_READ_OPERATIONS, 'analyze_formatting', 'apply_formatting', 'verify_formatting']
                : resolveOrdinaryOperations(scope.authorizationText, scope.reference)

      taskContext.allowedTools = new Set(allowedOperations)
      taskContext.guidance = buildTaskGuidance({
        mode,
        sample: template?.template.sample,
        allowAbstractSplit,
        readOnly: isReadOnlyTurn,
        single: singleDocumentOperation(scope.authorizationText) ?? undefined,
      })
      if (scope.boundedFormat && !isReadOnlyTurn) {
        const operations = scope.getRequirements().map(({ operation }) => operation)
        taskContext.guidance = `仅执行已绑定的用户要求。请一次调用 format_content，使用当前 revision 和以下 operations，不必新建清单或指定 itemId。宿主会独立回读。\n${JSON.stringify(operations)}`
      }

      const activeTools = resolveActiveToolsForTask({
        mode,
        readOnly: isReadOnlyTurn,
        allowedOperations: taskContext.allowedTools,
      })
      taskContext.activeTools = new Set(activeTools)
      entry.session.setActiveToolsByName(activeTools)

      taskPlans.set(id, resumed?.plans ? structuredClone(resumed.plans) : [])
      planListeners.set(id, (progress: Record<string, any>) => sendSseEvent(res, 'plan', progress))

      finish = async (state: string, error?: string) => {
        const result = await finalizeTask({
          store,
          id,
          task,
          state,
          error,
          commits,
          plans: taskPlans.get(id) || [],
          checklist,
          template,
          storedTask: storedTask(),
          readAudit,
          revalidator,
        })
        sendSseEvent(res, 'task_result', sanitizeTaskResult(result))
        return result
      }

      stopCommits = store.onCommit((commit: Record<string, any>) => {
        if (commit.id !== id) return
        if (metrics.firstCommitMs === null) metrics.firstCommitMs = Math.round(performance.now() - began)
        commits.push({ id: commit.id, revision: commit.revision, summary: commit.summary })
        taskContext.currentRevision = commit.revision
        taskContext.currentHash = commit.hash
        metrics.substantiveCommits++
        sendSseEvent(res, 'document', commit)
      })

      const onEvent = createChatEventHandler({
        res,
        store,
        documentId: id,
        metrics,
        evidence,
        onActiveToolChange: (kind, callId) => {
          if (kind === 'template') activeTemplateToolId = callId
          else activeFormattingToolId = callId
        },
      })
      unsubscribe = entry.session.subscribe((event: any) => void onEvent(event))

      if (continuing && !template) await refreshChecklistEvidence(checklist, input.revision, revalidator.item)
      await store.beginTask(id, input.revision, task, continuing)
      if (continuing && !template) await taskContext.readFormatChecklist(input.revision)
      await persistChecklist()
      sendSseEvent(res, 'status', { state: 'running' })
      if (task.template) {
        entry.sessionManager.appendCustomEntry('document-request-template', { request: promptRequest, template: task.template })
      }

      const lockedResume = Boolean(continuing && !scope.resumeReadOnly && full?.state.manifest)
      const saveDirectReply = (reply: string) => {
        const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
        entry.sessionManager.appendMessage({
          role: 'assistant',
          content: [{ type: 'text', text: reply }],
          api: 'openai-completions',
          provider: 'openai',
          model: entry.session.agent.state.model.id,
          usage,
          stopReason: 'stop',
          timestamp: Date.now(),
        })
        entry.session.refreshContext()
        sendSseEvent(res, 'text', { delta: reply })
      }

      const directCtx = {
        id,
        input,
        promptRequest,
        store,
        entry,
        checklist,
        taskContext,
        taskPlans,
        planListeners,
        local: scope.local,
        localOp: scope.localOp,
        tableOrdinal,
        scopedTables,
        tableWidthItem,
        signal: abort.signal,
        onEvent,
        finishDirectoryLayout,
        verifyLocal: scope.verifyLocal,
        persistChecklist,
        saveDirectReply,
      }

      await store.withTask(
        {
          ...task,
          publishPreview: (preview: Record<string, any>) => {
            if (res.destroyed) return
            sendSseEvent(res, 'candidate_preview', preview)
            if (activeFormattingToolId && preview.summary) {
              sendSseEvent(res, 'tool', { id: activeFormattingToolId, name: 'format_content', state: 'running', summary: preview.summary })
            }
          },
        },
        async () => {
          if (directDirectory) return runDirectDirectoryPath(directCtx)
          if (directTemplate) return runDirectTemplatePath(directCtx)
          if (directTable || scope.directLocal) return runDirectTableOrLocalPath(directCtx, { directTable, directLocal: scope.directLocal })

          if (lockedResume) await full.execute({ revision: input.revision }, { resume: true })
          await runToTaskBoundary({
            request: promptRequest,
            checklist,
            revision: async () => (await store.metadata(id)).revision,
            revalidate: revalidator.item,
            hasCommits: () => commits.length > 0,
            signal: abort.signal,
            persist: persistChecklist,
            stopReason: () => loop.reason,
            prompt: async (message) => {
              if (!lockedResume) {
                if (accountClient) {
                  const model = await accountClient.requireUser(req)
                  if (entry.session.agent.state.model.id !== model) {
                    await entry.session.setModel(buildConfiguredModel({ ...modelSettings, model }))
                  }
                }
                if (!modelSettings.apiKey) throw problem('请先配置模型 API 密钥。', 503)
                await entry.session.prompt(message, { expandPromptTemplates: false })
              }
              abort.signal.throwIfAborted()
              const last = entry.session.agent.state.messages.at(-1) as Record<string, any> | undefined
              if (!lockedResume && last?.role === 'assistant' && ['error', 'aborted'].includes(last.stopReason)) {
                throw problem(last.errorMessage || '模型处理未完成', 502)
              }

              const tableFailures = await finishBoundTables({ store, id, task: taskContext, readInspection: entry.readInspection, signal: abort.signal })
              await finishDirectoryLayout()
              await full?.recheck()

              const revision = (await store.metadata(id)).revision
              if (scope.local && !scope.localConflict) await scope.verifyLocal(revision)
              await scope.verifyRequirements(revision)
              await taskContext.readFormatChecklist(revision)

              const checks = await readAudit(targets.length ? revision : undefined)
              for (const check of checks) {
                const item = checklist.items.find((row: any) => row.id === check.id)
                if (!item) continue
                item.proof = { requirementId: check.id, revision, hash: taskContext.currentHash, passed: check.passed, ...(check.checks ? { checks: check.checks } : {}) }
                if (check.passed) {
                  item.state = 'addressed'
                  item.reason = check.reason
                  item.revision = revision
                  delete item.question
                } else if (check.needsDecision) {
                  item.state = 'needsDecision'
                  item.reason = check.reason
                  item.question = check.reason
                  item.revision = revision
                } else {
                  item.state = 'awaitingVerification'
                  item.reason = tableFailures.get(check.id) ?? check.reason
                  item.revision = revision
                  delete item.question
                }
              }
            },
          })
        },
      )

      if (abort.signal.aborted) {
        await finish(interrupted)
        sendSseEvent(res, 'done', { state: interrupted })
        return
      }

      const last = entry.session.agent.state.messages.at(-1) as Record<string, any> | undefined
      if (
        !directDirectory && !directTemplate && !directTable && !scope.directLocal && !lockedResume &&
        last?.role === 'assistant' && ['error', 'aborted'].includes(last.stopReason)
      ) {
        throw problem(
          last.errorMessage === 'Connection error.'
            ? '模型服务连接中断，本次对话未完成。请稍后重试；已提交的文档版本会保留。'
            : last.errorMessage || '模型处理未完成',
          502,
        )
      }

      abort.signal.throwIfAborted()
      entry.cancel = null
      const outcome = await finish('complete')
      sendSseEvent(res, 'done', { state: outcome.state })
    } catch (cause: any) {
      const error = modelAccountError ?? cause
      if (!res.headersSent) throw error
      const message = /timed? ?out|timeout/iu.test(error.message || '')
        ? '模型服务响应超时，本轮任务未完成；已保存修改保留。'
        : error.message || 'AI 任务失败'
      let settled = false
      if (finish) {
        try {
          await finish(abort.signal.aborted ? interrupted : 'failed', abort.signal.aborted ? undefined : message)
          settled = true
        } catch {
          sendSseEvent(res, 'status', { state: 'result-save-failed' })
        }
      }
      if (!res.destroyed) {
        if (abort.signal.aborted && settled) sendSseEvent(res, 'done', { state: interrupted })
        else sendSseEvent(res, 'error', { message, status: error.status })
      }
    } finally {
      unsubscribe?.()
      stopCommits?.()
      planListeners.delete(id)
      taskPlans.delete(id)
      taskChecklists.delete(id)
      if (previousTools) entry.session.setActiveToolsByName(previousTools)
      req.off('aborted', disconnect)
      res.off('close', disconnect)
      entry.cancel = null
      entry.active = false
      if (res.headersSent && !res.destroyed) res.end()
      if (abort.signal.aborted) entry.session.agent.abort()
    }
  }

  return async function chat(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    if (activeTasks.has(id) || store.locks.has(id)) throw problem('该文档已有任务运行中', 409)
    activeTasks.add(id)
    try {
      await executeChat(req, res, id)
    } finally {
      activeTasks.delete(id)
    }
  }
}
