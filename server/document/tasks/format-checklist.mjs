import { problem } from '../package.mjs'

export const isExecutedFormatStep = step => ['committed','unchanged','alreadySatisfied'].includes(step.state)
export const boundFormatSteps = plans => plans.flatMap(plan => plan.steps.filter(step=>step.itemId))

// The model may propose a concrete batch for its own checklist item. The
// binding is prospective, not permission to write or proof of user coverage.
export function assertFormatBindings(steps, checklist, plans) {
  const used = new Set(boundFormatSteps(plans??[]).filter(isExecutedFormatStep).map(step=>step.itemId))
  for (const step of steps) {
    if (step.itemId === undefined) continue
    const item = checklist?.items.find(item => item.id === step.itemId)
    if (!item || item.host || !['pending','awaitingVerification'].includes(item.state) || used.has(step.itemId)) {
      throw problem('格式批次只能关联本任务中尚未关联的普通待办；已关联项请回读当前稿。未修改。', 422)
    }
    // Only scopes with explicit targets and supported batch readback belong here.
    if (!step.operations.every(op => ['indices','namedStyle','text','sections','tableAppearance','fitTableWidth','footerPageNumber'].includes(op.scope)
      && (op.scope !== 'text' || op.occurrence === undefined))) {
      throw problem('关联待办须使用明确目标且支持属性回读的格式操作。未修改。', 422)
    }
    used.add(step.itemId)
  }
}

export async function readFormatChecklist(checklist, plans, revision, revalidator) {
  const byId = new Map(checklist.items.filter(item => !item.host).map(item => [item.id,item]))
  const proofs = new Map()
  for (const plan of plans) for (const step of plan.steps) {
    const item = byId.get(step.itemId)
    if (!item || (proofs.has(item.id) && !isExecutedFormatStep(step))) continue
    const proof = await revalidator.batch(plan, step, revision)
    Object.assign(item,{revision,proof,state:proof.passed?'addressed':'awaitingVerification',
      reason:proof.passed?'当前稿已通过该批指定目标的属性回读。':proof.reason || '该批指定属性尚未在当前稿通过回读。'})
    proofs.set(item.id,{id:item.id,...proof})
  }
  return [...proofs.values()]
}

// Progress is a new passing target/property in the current file, not another
// revision or value. Rechecking it, changing labels, or oscillating values
// cannot earn more turns. Failed checks never count.
export function* verifiedFormatProgress(plans, revision) {
  for (const plan of plans) {
    if ((plan.verifiedRevision ?? plan.currentRevision) !== revision) continue
    for (const check of plan.audit?.checks ?? []) {
      if (check.passed) yield `${check.target}:${check.property ?? ''}`
    }
  }
}
