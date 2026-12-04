import { randomUUID } from 'node:crypto'
import { commitFormatPlan } from '../document/tasks/format-plan.ts'
import { applyTaskTemplate } from '../document/templates/layout-template.ts'
import { tocPageNumbersId } from '../task-lifecycle.ts'

export interface DirectExecutionContext {
  id: string
  input: Record<string, any>
  promptRequest: string
  store: any
  entry: any
  checklist: Record<string, any>
  taskContext: Record<string, any>
  taskPlans: Map<string, any[]>
  planListeners: Map<string, any>
  local?: Record<string, any>
  localOp?: Record<string, any>
  tableOrdinal?: number
  scopedTables?: Array<Record<string, any>>
  tableWidthItem: string
  signal: AbortSignal
  onEvent: (event: Record<string, any>) => Promise<void>
  finishDirectoryLayout: () => Promise<void>
  verifyLocal: (revision: number) => Promise<Record<string, any>>
  persistChecklist: () => Promise<void>
  saveDirectReply: (reply: string) => void
}

export async function runDirectDirectoryPath(ctx: DirectExecutionContext): Promise<void> {
  ctx.entry.sessionManager.appendMessage({ role: 'user', content: ctx.promptRequest, timestamp: Date.now() })
  await ctx.finishDirectoryLayout()
  const item = ctx.checklist.items.find((entry: any) => entry.id === tocPageNumbersId)
  ctx.checklist.stopReason = item?.proof?.passed === true ? 'scope-addressed' : 'blocked'
  ctx.saveDirectReply(item.reason)
}

export async function runDirectTemplatePath(ctx: DirectExecutionContext): Promise<void> {
  const { id, input, promptRequest, store, entry, checklist, taskContext, planListeners, signal, onEvent } = ctx
  entry.sessionManager.appendMessage({ role: 'user', content: promptRequest, timestamp: Date.now() })

  const toolCallId = randomUUID()
  const toolName = 'apply_template'
  const args = { action: 'template', revision: input.revision }
  await onEvent({ type: 'tool_execution_start', toolCallId, toolName, args })

  let applied: Record<string, any>
  try {
    applied = await applyTaskTemplate({
      store,
      id,
      args: { revision: input.revision },
      signal,
      task: taskContext,
      progress: (report: Record<string, any>) => planListeners.get(id)?.(report),
    })
  } catch (error: any) {
    await onEvent({
      type: 'tool_execution_end',
      toolCallId,
      toolName,
      isError: true,
      result: { content: [{ type: 'text', text: error.message }] },
    })
    throw error
  }

  await onEvent({ type: 'tool_execution_end', toolCallId, toolName, result: { details: applied } })
  await ctx.finishDirectoryLayout()

  const pending = checklist.items.some((item: any) => !['addressed', 'notApplicable'].includes(item.state))
  checklist.stopReason = pending ? 'blocked' : 'scope-addressed'
  ctx.saveDirectReply(
    pending
      ? applied.revision > input.revision
        ? '已保存可确认的修改。请查看未完成项。'
        : '请查看未完成项。'
      : applied.revision > input.revision
        ? '已按样板排版并保存。'
        : '当前文档已符合本次样板规则。',
  )
}

export async function runDirectTableOrLocalPath(
  ctx: DirectExecutionContext,
  options: { directTable: boolean; directLocal: boolean },
): Promise<void> {
  const { directTable, directLocal } = options
  const {
    id,
    input,
    promptRequest,
    store,
    entry,
    checklist,
    taskContext,
    taskPlans,
    planListeners,
    local,
    localOp,
    tableOrdinal,
    scopedTables,
    tableWidthItem,
    signal,
    verifyLocal,
    persistChecklist,
    saveDirectReply,
  } = ctx

  const table =
    directTable && scopedTables?.every((candidate) => candidate.topLevel)
      ? scopedTables[(tableOrdinal as number) - 1]
      : undefined
  signal.throwIfAborted()

  const item = checklist.items.find((row: any) => row.id === (directLocal ? local!.id : tableWidthItem))
  entry.sessionManager.appendMessage({ role: 'user', content: promptRequest, timestamp: Date.now() })

  if (!table && !directLocal) {
    Object.assign(item, {
      state: 'needsDecision',
      revision: input.revision,
      reason: `当前稿无法定位第 ${tableOrdinal} 张可独立调整的正文表格。`,
      question: '请确认表号后发起新的排版请求。',
    })
    checklist.stopReason = 'needs-decision'
    saveDirectReply(`${item.reason}${item.question}`)
    return
  }

  const operation = directLocal ? localOp : { scope: 'fitTableWidth', tableIndex: table!.index }
  const steps = [{ label: item.label, itemId: item.id, operations: [operation] }]
  const isTextRange = Boolean(directLocal && operation?.scope === 'text')
  const plans = taskPlans.get(id) || []
  taskPlans.set(id, plans)

  const plan = await commitFormatPlan(
    store,
    id,
    input.revision,
    steps,
    signal,
    async (progress: Record<string, any>, operations: unknown[]) => {
      plans[0] = { ...structuredClone(progress), operations }
      planListeners.get(id)?.({ planIndex: 0, ...progress })
      await persistChecklist()
    },
    { audit: !isTextRange },
  )
  signal.throwIfAborted()

  let proof: Record<string, any> | undefined
  if (isTextRange && plan.state === 'executed') {
    proof = await verifyLocal(plan.currentRevision)
    plan.audit = { planTargetsVerified: proof.passed, checks: proof.checks }
    plans[0].audit = plan.audit
  } else if (directLocal) {
    const audit = plan.audit
    const passed = audit?.planTargetsVerified === true
    proof = {
      requirementId: local!.id,
      revision: plan.currentRevision,
      hash: taskContext.currentHash,
      passed,
      checks: audit?.checks?.slice(0, 40) ?? [],
    }
    Object.assign(item, {
      state: passed ? 'addressed' : 'awaitingVerification',
      revision: plan.currentRevision,
      proof,
      reason: passed ? '已核对指定格式。' : plan.steps[0].reason || '指定格式未通过核对。',
    })
  } else {
    await taskContext.readFormatChecklist(plan.currentRevision)
    proof = item.proof
  }

  const passed = Boolean(proof?.passed && plan.audit?.planTargetsVerified)
  checklist.stopReason = passed ? 'scope-addressed' : 'blocked'
  if (!passed && plan.steps[0].reason) item.reason = plan.steps[0].reason

  saveDirectReply(
    passed
      ? plan.currentRevision === input.revision
        ? '当前文档已符合要求。'
        : `${item.label}，已保存。`
      : `${item.label}未通过核验。${item.reason}`,
  )
}
