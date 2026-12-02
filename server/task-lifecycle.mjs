export const isClosedTaskItem = item => ['addressed', 'notApplicable'].includes(item.state)
export const tocPageNumbersId = 'toc-page-numbers'
export const tocPageNumbersReason = '导出时，Studio 会尝试按自身分页重算可定位的目录页码。'

export function currentTaskGuidance(task) {
  if (task.checklist?.stopReason !== 'awaiting-download') return task.guidance
  return task.checklist.items.some(item => item.id === tocPageNumbersId)
    ? tocPageNumbersReason : '可直接导出已保存的 DOCX。'
}

export function currentChecklistItem(item) {
  if (item.id === 'template-cover-pagination') return null
  if (item.id !== tocPageNumbersId || isClosedTaskItem(item)) return item
  return {...item, reason:tocPageNumbersReason}
}

export function taskLifecycleState(result) {
  if (result.conversationState === 'paused') return 'paused'
  if (result.conversationState === 'failed') return 'failed'
  if (result.conversationState !== 'complete' || result.state !== 'complete'
    || result.checklist?.items.map(currentChecklistItem).filter(Boolean).some(item => !isClosedTaskItem(item)
      || (result.currentRevision !== undefined && item.revision !== result.currentRevision))
    || result.plans?.some(plan => (plan.audit?.planTargetsVerified !== true && plan.audit?.superseded !== true)
      || (result.currentRevision !== undefined && (plan.verifiedRevision ?? plan.currentRevision) !== result.currentRevision))
    || result.fullFormat && !(result.fullFormat.verification?.revision === result.currentRevision
      && result.fullFormat.verification.coveragePassed === true && result.fullFormat.verification.preservation?.passed === true)
    || result.structuralAudit?.some(check => !check.passed) || result.templateApplication?.rulesVerified === false) return 'partial'
  return 'finished'
}

// Older or structural writes cannot authorize reuse of positional indices.
const stableOperations = new Set(['all','body','headings','indices','namedStyle','characterStyle','text',
  'tableText','inlinePictures','sections','tableRows','tableCells','fitTableWidth','tableAppearance','tocEntries',
  'ensurePageNumbers','footerPageNumber','headerFooter','sectionPageNumbers','notes'])

export function preservesTaskIndices(receipt) {
  return receipt?.kind === 'format' && receipt.operations?.length > 0
    && receipt.operations.every(op => stableOperations.has(op.scope))
}
