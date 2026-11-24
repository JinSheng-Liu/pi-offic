import { confirmableRoles, structureRuleIds } from '../../shared/layout-template-ranges.ts'
import { layoutRuleLabel as ruleLabel, layoutTemplateRoles as roleInventory } from './layout-template-roles.mjs'
import { executeFormatPlan } from './format-plan.mjs'
import { problem } from './package.mjs'
import { auditPlanInspection } from './plan-audit.mjs'
import { inspect } from './structure.mjs'
import { applyTemplateStructure } from './layout-template-structure.mjs'

const choices = [...confirmableRoles, 'skip']
const checklistId = id => `template-${id}`

export function templateChecklist(application, checklist, revision) {
  for (const id of Object.keys(application.template.rules)) {
    const rule = application.results?.find(result => result.id === id)
    const item = { id: checklistId(id), label: ruleLabel(id), state: 'pending' }
    if (rule) Object.assign(item, { state: rule.state, reason: rule.reason, revision })
    if (rule?.state === 'needsDecision') item.question = application.question
      || (structureRuleIds.includes(id) ? rule.reason : '请确认疑似标题或正文段落的用途。')
    const pos = checklist.items.findIndex(existing => existing.id === item.id)
    if (pos === -1) checklist.items.push(item)
    else checklist.items[pos] = item
  }
}

export function applyTemplateDecisions(application, decisions) {
  if (!Array.isArray(decisions) || decisions.length > 200) throw problem('模板确认项无效')
  application.decisions ??= {}
  const offered = new Set((application.questions || []).map(item => item.index))
  const seen = new Set()
  for (const decision of decisions) {
    const { index, role } = decision || {}
    if (!offered.has(index) || seen.has(index) || !choices.includes(role)) throw problem('模板确认项已失效，请刷新后重试', 409)
    seen.add(index)
    application.decisions[index] = role
  }
}

function takeScope(data, roles, application, requested) {
  const scope = application.scope || requested
  if (!scope || !['document', 'chapter', 'paragraph'].includes(scope.kind)) throw problem('请先确定模板应用范围')
  if (scope.kind === 'document') return data.paragraphs
  const start = data.paragraphs[scope.index]
  if (!start || scope.text && !start.text.includes(scope.text)) throw problem('模板范围在当前文档版本中已失效', 409)
  if (scope.kind === 'paragraph') return [start]
  if (roles.get(start.index) !== 'heading1') throw problem('章节范围需要从已识别的一级标题开始')
  const next = data.paragraphs.find(p => p.index > start.index && p.heading === 1 && p.role === 'heading')
  return data.paragraphs.slice(start.index, next?.index)
}

function auditRule(data, template, id, rule, indices) {
  const label = ruleLabel(id)
  const property = id === 'page' ? 'sectionIndices' : 'indices'
  const scope = id === 'page' ? 'sections' : template.schemaVersion === 2 ? 'namedStyle' : 'indices'
  const operation = { scope, [property]: indices, ...rule }
  if (scope === 'namedStyle') {
    operation.styleName = `${template.name.slice(0, 79 - label.length)}·${label}`
    if (/^heading[1-3]$/u.test(id)) operation.paragraph = { ...operation.paragraph, outlineLevel: Number(id.at(-1)) }
  }
  if (!indices.length) return { verified: 0, unsupported: false, step: null }
  const audit = auditPlanInspection(data, [{ label, operations: [operation] }])
  const failed = new Set(audit.failedTargets.map(target => Number(target.split(/[.:]/)[1])))
  const remaining = indices.filter(index => failed.has(index))
  return {
    verified: indices.length - remaining.length,
    unsupported: audit.unsupported.length > 0,
    step: remaining.length ? { label, operations: [{ ...operation, [property]: remaining }] } : null,
  }
}

function inspectRules(data, application) {
  const modern = application.template.schemaVersion === 2
  const roles = roleInventory(data, modern)
  const paragraphs = takeScope(data, roles, application)
  const needsClassification = [...confirmableRoles, 'numbering', 'toc'].some(id =>
    Object.hasOwn(application.template.rules, id) && !application.skip.includes(id))
  application.questions = needsClassification ? paragraphs.filter(p =>
    (roles.get(p.index) === 'unknown' || application.uncertain?.includes(p.index)) && !application.decisions?.[p.index],
  ).map(p => ({ index: p.index, text: p.text.slice(0, 120) })) : []
  const steps = []
  application.results = Object.entries(application.template.rules).map(([id, rule]) => {
    const report = { id, label: ruleLabel(id), total: 0, verified: 0 }
    if (application.skip.includes(id) || id === 'page' && application.pageDecision === 'skip') {
      return { ...report, state: 'notApplicable', reason: id === 'page' && application.pageDecision === 'skip' ? '按确认保留原文各节页面。' : '按本次请求跳过。' }
    }
    if ((id === 'page' || structureRuleIds.includes(id)) && application.scope.kind !== 'document') {
      return { ...report, state: 'notApplicable', reason: '此规则需要全文范围。' }
    }
    if (structureRuleIds.includes(id)) return { ...report, state: 'pending', reason: '等待结构规则执行。' }
    const indices = id === 'page' ? data.sections.map(section => section.index)
      : paragraphs.filter(p => (application.decisions?.[p.index]
        || (application.uncertain?.includes(p.index) ? 'unknown' : roles.get(p.index))) === id).map(p => p.index)
    const audit = auditRule(data, application.template, id, rule, indices)
    if (audit.step && !audit.unsupported) steps.push(audit.step)
    Object.assign(report, { total: indices.length, verified: audit.verified })
    const summary = `${audit.verified}/${indices.length} 处已回读符合。`
    if (audit.unsupported) return { ...report, state: 'awaitingVerification', reason: '当前格式属性缺少最终回读数据。' }
    if (audit.step) return { ...report, state: 'pending', reason: summary }
    if (confirmableRoles.includes(id) && application.questions.length) {
      return { ...report, state: 'needsDecision', reason: summary + `有 ${application.questions.length} 处段落用途待确认。` }
    }
    if (!indices.length) return { ...report, state: 'notApplicable', reason: '本次范围内未识别到适用目标。' }
    return { ...report, state: 'addressed', reason: summary }
  })
  if (modern && application.scope.kind === 'document' && ['numbering', 'toc'].some(id =>
    Object.hasOwn(application.template.rules, id) && !application.skip.includes(id))) {
    for (const level of [1, 2, 3]) {
      const id = `heading${level}`
      if (Object.hasOwn(application.template.rules, id)) continue
      const indices = paragraphs.filter(p => !p.heading && application.decisions?.[p.index] === id
        && ['body', 'unknown'].includes(roles.get(p.index))).map(p => p.index)
      if (!indices.length) continue
      const { step } = auditRule(data, application.template, id, { paragraph: { outlineLevel: level } }, indices)
      if (step) steps.push(step)
    }
  }
  return steps
}

function checkPageLayout(sections, rule, decision) {
  for (const section of sections) {
    const page = { ...section.page, ...rule.page }
    const margins = { ...section.margins, ...rule.margins }
    if ((margins.left ?? 0) + (margins.right ?? 0) + (margins.gutter ?? 0) >= page.widthTwips
      || (margins.top ?? 0) + (margins.bottom ?? 0) >= page.heightTwips) {
      return { canApply: false, reason: `第 ${section.index + 1} 节应用后，页边距或装订线超出纸张可用尺寸。请保留原页面设置，或修改模板后重新发起。` }
    }
  }
  if (decision === 'apply') return
  for (const kind of ['page', 'margins']) {
    const mixed = Object.keys(rule[kind] || {}).some(key =>
      new Set(sections.map(section => section[kind]?.[key])).size > 1)
    if (mixed) return { canApply: true, reason: '文稿各节的纸张或页边距不同。请选择按模板统一各节设置，或保留原文各节设置。' }
  }
}

export async function applyLayoutTemplate({ store, id, revision, args, application, signal, persist, progress }) {
  if ((await store.metadata(id)).revision !== revision) throw problem('文档版本已变化，请重新读取后继续', 409)
  const startRevision = revision
  signal?.throwIfAborted()
  if (args.question?.trim()) {
    application.question = args.question.trim()
    application.results = Object.keys(application.template.rules).map(id => ({
      id, label: ruleLabel(id), total: 0, verified: 0, state: 'needsDecision', reason: application.question,
    }))
    await persist()
    return { revision, question: application.question, results: application.results }
  }

  const data = await inspect(await store.bytes(id, revision))
  const foundScope = application.scope || application.fixedScope || args.scope
  const roles = roleInventory(data, application.template.schemaVersion === 2)
  const paragraphs = takeScope(data, roles, application, foundScope)
  if (args.uncertain?.length) {
    const allowed = new Set(paragraphs.filter(p => ['unknown', 'body'].includes(roles.get(p.index))).map(p => p.index))
    if (args.uncertain.some(index => !allowed.has(index))) throw problem('待确认段落必须是本次范围内的正文候选')
    application.uncertain = [...new Set([...(application.uncertain || []), ...args.uncertain])]
  }
  if (!application.scope) {
    const skip = args.skip || []
    if (skip.some(key => !Object.hasOwn(application.template.rules, key))) throw problem('跳过的规则不在模板内')
    application.scope = foundScope.kind === 'document' ? { kind: 'document' }
      : { ...foundScope, text: data.paragraphs[foundScope.index].text }
    application.skip = skip
  } else if ((args.scope && (args.scope.kind !== application.scope.kind || args.scope.index !== application.scope.index))
    || (args.skip && JSON.stringify(args.skip) !== JSON.stringify(application.skip))) {
    throw problem('本次模板范围已锁定，请新建任务以更换范围')
  }
  delete application.question
  delete application.pageConflict
  const steps = inspectRules(data, application)
  const page = application.template.rules.page
  if (application.reviewPageLayout && page && application.scope.kind === 'document'
    && !application.skip.includes('page') && application.pageDecision !== 'skip') {
    const conflict = checkPageLayout(data.sections, page, application.pageDecision)
    if (conflict) {
      application.pageConflict = conflict
      const report = application.results.find(rule => rule.id === 'page')
      Object.assign(report, { state: 'needsDecision', reason: conflict.reason })
      application.question = conflict.reason
      await persist()
      return { revision, question: conflict.reason, questions: application.questions, results: application.results, visualVerified: false }
    }
  }
  await persist()
  let plan
  if (steps.length) {
    plan = await executeFormatPlan(store, id, revision, steps, signal, progress)
    signal?.throwIfAborted()
    revision = plan.currentRevision
    inspectRules(await inspect(await store.bytes(id, revision)), application)
    if (plan.state !== 'executed' && application.results.some(rule => rule.state === 'pending')) {
      application.question = plan.steps.find(step => step.state === 'failed')?.reason || plan.audit?.reason || '部分格式批次未执行，请检查当前文档。'
    }
  }
  if (Object.keys(application.template.rules).some(rule => structureRuleIds.includes(rule))) {
    revision = await applyTemplateStructure({
      store, id, revision, application, signal, persist, styleUnfinished: plan?.state === 'partial',
      headingTargets: current => {
        const roles = roleInventory(current, true)
        return current.paragraphs.filter(p => /^heading[1-3]$/u.test(roles.get(p.index) || ''))
      },
    })
  }
  application.verifiedRevision = revision
  await persist()
  return { revision, planState: plan?.state || (revision === startRevision ? 'unchanged' : 'executed'), results: application.results,
    questions: application.questions, question: application.question, visualVerified: false }
}

export function templateTaskSummary(application) {
  return {
    name: application.template.name,
    templateId: application.template.id,
    version: application.template.version,
    results: application.results || [],
    questions: application.questions || [],
    question: application.question,
    pageConflict: application.pageConflict,
    visualVerified: false,
  }
}
