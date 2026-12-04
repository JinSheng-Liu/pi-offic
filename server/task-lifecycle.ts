export const isClosedTaskItem = (item: { state: string }): boolean =>
  ['addressed', 'notApplicable'].includes(item.state)

export const tocPageNumbersId = 'toc-page-numbers'
export const tocPageNumbersReason = '当前稿的目录页码尚未通过核验。'

export function currentTaskGuidance(task: Record<string, any>): string | undefined {
  if (task.checklist?.stopReason !== 'awaiting-download') return task.guidance
  return '可直接导出已保存的 DOCX。'
}

export function currentChecklistItem<T extends Record<string, any>>(item: T): T | null {
  if (item.id === 'template-cover-pagination') return null
  if (item.id !== tocPageNumbersId || isClosedTaskItem(item as unknown as { state: string })) return item
  return { ...item, state: 'blocked', reason: item.reason || tocPageNumbersReason }
}

export function taskLifecycleState(result: Record<string, any>): 'paused' | 'failed' | 'partial' | 'finished' {
  if (result.conversationState === 'paused') return 'paused'
  if (result.conversationState === 'failed') return 'failed'

  const hasOpenChecklist = result.checklist?.items
    .map(currentChecklistItem)
    .filter(Boolean)
    .some(
      (item: Record<string, any>) =>
        !isClosedTaskItem(item as { state: string }) ||
        (result.currentRevision !== undefined && item.revision !== result.currentRevision),
    )

  const hasUnverifiedPlan = result.plans?.some(
    (plan: Record<string, any>) =>
      (plan.audit?.planTargetsVerified !== true && plan.audit?.superseded !== true) ||
      (result.currentRevision !== undefined && (plan.verifiedRevision ?? plan.currentRevision) !== result.currentRevision),
  )

  const hasIncompleteFullFormat =
    result.fullFormat &&
    !(
      result.fullFormat.verification?.revision === result.currentRevision &&
      result.fullFormat.verification.coveragePassed === true &&
      result.fullFormat.verification.preservation?.passed === true
    )

  if (
    result.conversationState !== 'complete' ||
    result.state !== 'complete' ||
    hasOpenChecklist ||
    hasUnverifiedPlan ||
    hasIncompleteFullFormat ||
    result.structuralAudit?.some((check: Record<string, any>) => !check.passed) ||
    result.templateApplication?.rulesVerified === false
  ) {
    return 'partial'
  }

  return 'finished'
}

const STABLE_INDEX_OPERATIONS = new Set([
  'all',
  'body',
  'headings',
  'indices',
  'namedStyle',
  'characterStyle',
  'text',
  'tableText',
  'inlinePictures',
  'sections',
  'tableRows',
  'tableCells',
  'fitTableWidth',
  'tableAppearance',
  'tocEntries',
  'ensurePageNumbers',
  'footerPageNumber',
  'headerFooter',
  'sectionPageNumbers',
  'notes',
])

export function preservesTaskIndices(receipt?: Record<string, any>): boolean {
  if (receipt?.kind === 'toc-page-cache') return true
  return (
    receipt?.kind === 'format' &&
    receipt.operations?.length > 0 &&
    receipt.operations.every((op: Record<string, any>) => STABLE_INDEX_OPERATIONS.has(op.scope))
  )
}
