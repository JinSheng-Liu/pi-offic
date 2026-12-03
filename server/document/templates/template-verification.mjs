import { confirmableRoles, isKeywordRule, structureRuleIds } from '../../../shared/layout-template-ranges.ts'
import { layoutRuleLabel as ruleLabel, layoutTemplateRoles as roleInventory, backHeadingCandidates, listHeadingCandidates, thesisLayout } from './layout-template-roles.mjs'
import { problem } from '../package.mjs'
import { documentCoverage } from '../front-matter/coverage.mjs'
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

// 规则覆盖由起点的文档证据确定，回读时不重新挑选成功的目标。
function inspectRules(data, application, targetsByRule, readback = false) {
  const modern = application.template.schemaVersion === 2
  const roles = roleInventory(data, modern, application.template.rules)
  const paragraphs = takeScope(data, roles, application).filter(p=>p.index >= (application.protectedPrefix ?? 0))
  const front = modern ? thesisLayout(data) : {}
  const frontEvidence = modern ? new Map(documentCoverage(data).regions.map(region => [region.region, region.headingIndices])) : new Map()
  const sectionCandidates = modern ? new Map([...listHeadingCandidates(data, front), ...backHeadingCandidates(data, front)]) : new Map()
  for (const [id, region] of [['chineseAbstractHeading','abstract'], ['englishAbstractHeading','englishAbstract'], ['contentsHeading','toc']]) {
    if (frontEvidence.has(region)) sectionCandidates.set(id, frontEvidence.get(region))
  }
  const scoped = new Map(paragraphs.map(p => [p.index, p]))
  const missing = (report, reason) => ({ ...report, state:'needsDecision', reason })
  const needsClassification = [...confirmableRoles, 'numbering', 'toc'].some(id =>
    Object.hasOwn(application.template.rules, id) && !application.skip.includes(id))
  application.questions = needsClassification ? paragraphs.filter(p =>
    (roles.get(p.index) === 'unknown' || application.uncertain?.includes(p.index)) && !application.decisions?.[p.index],
  ).map(p => ({ index: p.index, text: p.text.slice(0, 120) })) : []
  const steps = []
  const attachedTableCaptions = new Set(data.captions?.filter(caption =>
    caption.kind === 'table' && caption.associationVerified).map(caption => caption.index))
  const equationLeads = new Set(data.tables?.flatMap(table => table.equationLead === undefined ? [] : [table.equationLead]))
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
    const captured = readback ? targetsByRule.get(id) : undefined
    let rangeAnchors = []
    const bind = p => ({index:p.index, text:p.text})
    const resolveAnchor = anchor => scoped.get(anchor.index)?.text === anchor.text ? scoped.get(anchor.index) : undefined
    const candidates = (sectionCandidates.get(id) ?? []).filter(index => scoped.has(index))
    if (!readback && candidates.length > 1) {
      const issue = missing({...report, total:candidates.length}, `找到 ${candidates.length} 处候选，无法唯一定位。`)
      targetsByRule.set(id, {issue})
      return issue
    }
    if (captured?.issue) return captured.issue
    if (keyword || title) {
      const lineRole = id.startsWith('chinese') ? 'chineseKeywordLine' : 'englishKeywordLine'
      const targets = captured?.ranges ?? paragraphs.filter(p => keyword ? roles.get(p.index)===lineRole : selected(p) && p.titleRanges!==undefined)
        .map(p => ({...bind(p), range:(keyword ? p.keywordRanges : p.titleRanges)?.find(range => range.id===id)}))
      rangeAnchors = targets
      rangeTotal = targets.length
      for (const target of targets) {
        const p = resolveAnchor(target), range = target.range
        if (!p) { unresolved++; continue }
        if (!range || !rule.font || title && (rule.paragraph || rule.preserveInlineEmphasis)) { unresolved++; continue }
        const operation = { scope:'text', indices:[p.index], text:range.text, font:rule.font }
        if (auditPlanInspection(data, [{label:report.label,operations:[operation]}]).planTargetsVerified) rangeVerified++
        else steps.push({label:report.label,operations:[operation]})
      }
    }
    const paragraphAnchors = captured?.paragraphs ?? (id === 'page' || keyword || id === 'englishTitle' ? []
      : paragraphs.filter(p => selected(p) && !(title && p.titleRanges !== undefined)).map(bind))
    const indices = id === 'page' ? (captured?.sections ?? data.sections.map(section => section.index))
      : paragraphAnchors.filter(resolveAnchor).map(anchor => anchor.index)
    if (!readback) targetsByRule.set(id, {paragraphs:paragraphAnchors, ranges:rangeAnchors,
      ...(id === 'page' && {sections:indices})})
    const lost = paragraphAnchors.length - (id === 'page' ? 0 : indices.length)
    const keepWithTable = id === 'tableCaption' && rule.paragraph?.keepNext === undefined
    const exactSpacing = id === 'page' ? undefined : rule.paragraph?.lineSpacing
    const groups = new Map()
    for (const index of indices) {
      const keep = keepWithTable && attachedTableCaptions.has(index) ||
        id === 'body' && application.scope.kind === 'document' && rule.paragraph?.keepNext === undefined &&
        equationLeads.has(index) && scoped.get(index)?.pagination.keepNext !== false
      const adjustable = exactSpacing !== undefined && scoped.get(index)?.hasDisplayEquation
      const key = `${Boolean(keep)}:${Boolean(adjustable)}`
      if (!groups.has(key)) {
        let applied = rule
        if (adjustable) {
          // 独立公式需要按实际高度撑开所在行，同时保留样板给出的行高下限。
          const { lineSpacing, ...paragraph } = rule.paragraph
          applied = { ...rule, paragraph:{ ...paragraph, lineSpacingAtLeast:lineSpacing } }
        }
        if (keep) applied = { ...applied, paragraph:{ ...applied.paragraph, keepNext:true } }
        groups.set(key, { applied, targets:[] })
      }
      groups.get(key).targets.push(index)
    }
    const audits = [...groups.values()].map(({applied, targets}) => auditRule(data, application.template, id, applied, targets))
    for (const audit of audits) {
      if (audit.step && !audit.unsupported) steps.push(audit.step)
    }
    Object.assign(report, { total:indices.length+rangeTotal+lost, verified:rangeVerified+audits.reduce((count, audit) => count+audit.verified, 0) })
    const summary = `${report.verified}/${report.total} 处已回读符合。`
    if (audits.some(audit => audit.unsupported)) return { ...report, state:'awaitingVerification', reason:'当前格式属性缺少最终回读数据。' }
    if (lost) return { ...report, state:'awaitingVerification', reason:`${summary} ${lost} 处原目标无法在候选稿中定位。` }
    if (unresolved) return missing(report, `${summary} ${unresolved} 处仅支持能唯一定位的字符格式，未修改其余范围。`)
    if (audits.some(audit => audit.step) || report.verified!==report.total) return { ...report, state:'pending', reason:summary }
    if (confirmableRoles.includes(id) && application.questions.length) return missing(report, summary + `有 ${application.questions.length} 处段落用途待确认。`)
    if (!report.total) {
      if (application.requiredRoles?.includes(id)) return missing(report, '本次明确指定了该规则，但未找到可安全修改的目标。')
      if (candidates.length) return missing({...report, total:candidates.length}, '找到了对应区块，未能安全绑定格式目标。')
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
