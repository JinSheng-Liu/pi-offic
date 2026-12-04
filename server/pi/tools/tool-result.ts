import type { DocumentTaskState, ToolExecutionOutput } from '../pi.types.ts'

export function jsonToolResult(value: Record<string, any>, isError?: boolean): ToolExecutionOutput {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    details: value,
    ...(isError ? { isError: true } : {}),
  }
}

const INSPECTION_ACTIONS = new Set([
  'read_document',
  'inspect_document',
  'analyze_formatting',
  'audit_numbering',
  'audit_reference_front_matter',
])

function collectOperationTargets(operation: Record<string, any>): string[] {
  const targets: string[] = []
  for (const index of operation.indices || []) targets.push(`paragraph:${index}`)
  for (const index of operation.sectionIndices || []) targets.push(`section:${index}`)
  for (const section of operation.sections || []) targets.push(`section:${section.index}.pageNumber`)
  for (const group of operation.groups || []) {
    for (const item of group.items || []) targets.push(`paragraph:${item.index}`)
  }
  if (operation.tableIndex !== undefined) targets.push(`table:${operation.tableIndex}`)
  if (operation.scope) targets.push(`scope:${operation.scope}`)
  return targets
}

export function recordToolEvidence(
  task: DocumentTaskState,
  actionName: string,
  args: Record<string, any>,
  callId: string,
  revision: number,
  value: Record<string, any>,
  planAuditSteps?: unknown[],
): Record<string, any> {
  const isInspection = INSPECTION_ACTIONS.has(actionName)
  const isVerifiedPlan =
    (actionName === 'format_content' || actionName === 'apply_formatting') &&
    value.audit?.planTargetsVerified === true
  const isCommitted = typeof args?.revision === 'number' && args.revision < revision && Boolean(value.validation?.checks?.length)
  const kind = isVerifiedPlan ? 'verification' : isInspection ? 'inspection' : isCommitted ? 'commit' : null
  if (!kind) return value

  const receipt = value.validation?.operationReceipt
  const targets = [
    ...new Set([
      ...(isInspection ? [`${actionName}:${args?.view || args?.scope || 'summary'}`] : []),
      ...(value.audit?.verifiedTargets || []),
      ...(value.validation?.verifiedTargets || []),
      ...(isCommitted ? receipt?.operations || [] : []).flatMap(collectOperationTargets),
    ]),
  ]
  if (!targets.length) targets.push(`tool:${actionName}`)

  const auditSteps = isVerifiedPlan
    ? planAuditSteps || [{ label: '指定格式回读', operations: args.operations }]
    : isCommitted && receipt?.kind === 'format' && receipt.operations
      ? [{ label: '已提交格式', operations: receipt.operations }]
      : undefined

  task.evidence.push({
    toolCallId: callId,
    toolName: actionName,
    revision,
    kind,
    targets,
    ...(auditSteps?.length
      ? { auditSteps, auditTargetHash: isVerifiedPlan ? value.audit.targetHash : undefined }
      : {}),
  })

  return {
    ...value,
    evidenceId: callId,
    evidenceTargets: targets.slice(0, 30),
  }
}
