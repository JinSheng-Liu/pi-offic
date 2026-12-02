import { confirmableRoles, isKeywordRule, structureRuleIds } from '../../../shared/layout-template-ranges.ts'
import { layoutRuleLabel as ruleLabel, layoutTemplateRoles as roleInventory, thesisLayout } from './layout-template-roles.mjs'
import { problem } from '../package.mjs'
import { auditPlanInspection } from '../tasks/plan-audit.mjs'

function takeScope(data, roles, application, requested) {
  const scope = application.scope || requested
  if (!scope || !['document', 'chapter', 'paragraph'].includes(scope.kind)) throw problem('请先确定模板应用范围')
  if (scope.kind === 'document') return data.paragraphs
  const start = data.paragraphs[scope.index]
  if (!start || scope.text && !start.text.includes(scope.text)) throw problem('模板范围在当前文档版本中已失效', 409)
  if (scope.kind === 'paragraph') return [start]
  if (roles.get(start.index) !== 'heading1') throw problem('章节范围需要从已识别的一级标题开始')
  const next = data.paragraphs.find(p => p.index > start.index && roles.get(p.index)==='heading1')
  return data.paragraphs.slice(start.index, next?.index)
}

function auditRule(data, template, id, rule, indices) {
  const label = ruleLabel(id)
  const property = id === 'page' ? 'sectionIndices' : 'indices'
  const scope = id === 'page' ? 'sections' : template.schemaVersion === 2 ? 'namedStyle' : 'indices'
  const operation = { scope, [property]: indices, ...rule }
  if (scope === 'namedStyle') {
    operation.styleName = `${template.name.slice(0, 79 - label.length)}·${label}`
    if (/^heading[1-4]$/u.test(id)) operation.paragraph = { ...operation.paragraph, outlineLevel: Number(id.at(-1)) }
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
  const roles = roleInventory(data, modern, application.template.rules)
  const paragraphs = takeScope(data, roles, application).filter(p=>p.index >= (application.protectedPrefix ?? 0))
  const front = modern ? thesisLayout(data) : {}
  const missing = (report, reason) => ({ ...report, state:'needsDecision', reason })
  const needsClassification = [...confirmableRoles, 'numbering', 'toc'].some(id =>
    Object.hasOwn(application.template.rules, id) && !application.skip.includes(id))
  application.questions = needsClassification ? paragraphs.filter(p =>
    (roles.get(p.index) === 'unknown' || application.uncertain?.includes(p.index)) && !application.decisions?.[p.index],
  ).map(p => ({ index: p.index, text: p.text.slice(0, 120) })) : []
  const steps = []
  const attachedTableCaptions = new Set(data.captions?.filter(caption =>
    caption.kind === 'table' && caption.associationVerified).map(caption => caption.index))
  application.results = Object.entries(application.template.rules).map(([id, rule]) => {
    const report = { id, label: ruleLabel(id), total: 0, verified: 0 }
    if (application.skip.includes(id) || id === 'page' && application.pageDecision === 'skip') {
      return { ...report, state: 'notApplicable', reason: id === 'page' && application.pageDecision === 'skip' ? '按确认保留原文各节页面。' : '按本次请求跳过。' }
    }
    if (id === 'page' && application.pageConflict) return { ...report, state:'needsDecision', reason:application.pageConflict.reason }
    if (id === 'tableLayout' && rule.fitWidth && application.pageConflict) return { ...report, state:'needsDecision', reason:'先确定是否保留原分节设置，再适配表格版心。' }
    if ((id === 'page' || structureRuleIds.includes(id)) && application.scope.kind !== 'document') {
      return { ...report, state: 'notApplicable', reason: '此规则需要全文范围。' }
    }
    if (structureRuleIds.includes(id)) return { ...report, state: 'pending', reason: '等待结构规则执行。' }
    const keyword = isKeywordRule(id), title = modern && ['title','englishTitle'].includes(id)
    const selected = p => (application.decisions?.[p.index]
      || (application.uncertain?.includes(p.index) ? 'unknown' : roles.get(p.index))) === id
    let rangeTotal = 0, rangeVerified = 0, unresolved = 0
    if (keyword || title) {
      const lineRole = id.startsWith('chinese') ? 'chineseKeywordLine' : 'englishKeywordLine'
      const targets = paragraphs.filter(p => keyword ? roles.get(p.index)===lineRole : selected(p) && p.titleRanges!==undefined)
      rangeTotal = targets.length
      for (const p of targets) {
        const range = (keyword ? p.keywordRanges : p.titleRanges)?.find(range => range.id===id)
        if (!range || !rule.font || title && (rule.paragraph || rule.preserveInlineEmphasis)) { unresolved++; continue }
        const operation = { scope:'text', indices:[p.index], text:range.text, font:rule.font }
        if (auditPlanInspection(data, [{label:report.label,operations:[operation]}]).planTargetsVerified) rangeVerified++
        else steps.push({label:report.label,operations:[operation]})
      }
    }
    const indices = id==='page' ? data.sections.map(section=>section.index)
      : keyword || id==='englishTitle' ? [] : paragraphs.filter(p=>selected(p) && !(title && p.titleRanges!==undefined)).map(p=>p.index)
    const keepWithTable = id === 'tableCaption' && rule.paragraph?.keepNext === undefined
      ? indices.filter(index => attachedTableCaptions.has(index)) : []
    const audits = keepWithTable.length ? [
      auditRule(data, application.template, id, rule, indices.filter(index => !attachedTableCaptions.has(index))),
      auditRule(data, application.template, id, { ...rule, paragraph:{ ...rule.paragraph, keepNext:true } }, keepWithTable),
    ] : [auditRule(data, application.template, id, rule, indices)]
    for (const audit of audits) {
      if (audit.step && !audit.unsupported) steps.push(audit.step)
    }
    Object.assign(report, { total:indices.length+rangeTotal, verified:rangeVerified+audits.reduce((count, audit) => count+audit.verified, 0) })
    const summary = `${report.verified}/${report.total} 处已回读符合。`
    if (audits.some(audit => audit.unsupported)) return { ...report, state:'awaitingVerification', reason:'当前格式属性缺少最终回读数据。' }
    if (unresolved) return missing(report, `${summary} ${unresolved} 处仅支持能唯一定位的字符格式，未修改其余范围。`)
    if (audits.some(audit => audit.step) || report.verified!==report.total) return { ...report, state:'pending', reason:summary }
    if (confirmableRoles.includes(id) && application.questions.length) return missing(report, summary + `有 ${application.questions.length} 处段落用途待确认。`)
    if (!report.total) {
      if (application.scope.kind==='document' && !application.preserveCover && title && (id==='englishTitle' || front.cover!==undefined || front.chapter!==undefined))
        return missing(report, '未找到唯一、可安全定位的封面题名。')
      if (id==='body' && front.toc!==undefined && front.chapter===undefined && application.scope.kind==='document')
        return missing(report, '无法确认目录之后的正文起点，未改正文。')
      return { ...report, state:'notApplicable', reason:'本次范围内未识别到适用目标。' }
    }
    return { ...report, state: 'addressed', reason: summary }
  })
  if (modern && application.scope.kind === 'document' && ['numbering', 'toc'].some(id =>
    Object.hasOwn(application.template.rules, id) && !application.skip.includes(id))) {
    for (const level of (application.template.rules.toc?.levels === 4 ? [1, 2, 3, 4] : [1, 2, 3])) {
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

export { takeScope, auditRule, inspectRules }
