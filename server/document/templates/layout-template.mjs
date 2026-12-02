import { takeScope, inspectRules } from './template-verification.mjs'
import { confirmableRoles, structureRuleIds } from '../../../shared/layout-template-ranges.ts'
import { layoutRuleLabel as ruleLabel, layoutTemplateRoles as roleInventory, thesisLayout } from './layout-template-roles.mjs'
import { executeFormatPlan } from '../tasks/format-plan.mjs'
import { problem } from '../package.mjs'
import { inspect } from '../structure.mjs'
import { applyTemplateStructure } from './layout-template-structure.mjs'
import { columnsFit, mergeSectionColumns } from '../sections/section-columns.mjs'
import { directoryRuleGap, sampleCoverBoundary } from './sample-template.mjs'
import { existingTocIdentity } from '../directory/toc-cache.mjs'

const choices = [...confirmableRoles, 'skip']
const checklistId = id => `template-${id}`
// Retired items may still be present in persisted template snapshots.
export const retiredTemplateItems = new Set(['coverFields','coverPageBoundaries','existingTocPageFields','studioPageRefs'])
const captionListPagesLabel='图表清单页码域'
const existingTocId = 'existingToc'

export function templateUnresolvedRequirements(application) {
  const gaps = application.unresolvedRequirements || []
  return application.results?.find(item => item.id === existingTocId)?.state === 'addressed'
    ? gaps.filter(gap => gap !== directoryRuleGap)
    : gaps
}

async function verifyExistingToc(store, id, revision) {
  try {
    return existingTocIdentity(await store.bytes(id, revision))
  } catch (error) {
    if (error.status !== 422) throw error
    return null
  }
}

export function templateChecklist(application, checklist, revision) {
  const ids=[...Object.keys(application.template.rules),...(application.captionListPages?['captionListPages']:[]),
    ...(application.unusableLinkedDirectory ? [existingTocId] : [])]
  for (const id of ids) {
    const rule = application.results?.find(result => result.id === id)
    const item = { id: checklistId(id), label: rule?.label ?? (id===existingTocId ? '保留文稿目录' : id==='captionListPages' ? captionListPagesLabel : ruleLabel(id)), state: 'pending' }
    if (rule) Object.assign(item, { state: rule.state, reason: rule.reason, revision })
    if (rule?.state === 'needsDecision') item.question = application.question
      || rule.reason
    const pos = checklist.items.findIndex(existing => existing.id === item.id)
    if (pos === -1) checklist.items.push(item)
    else checklist.items[pos] = item
  }
  const unresolved = templateUnresolvedRequirements(application)
  if (unresolved.length) {
    const item = { id:'template-unresolved-requirements', label:'样板待核对要求', state:'needsDecision', revision,
      reason:'尚缺明确规则：' + unresolved.join('；') + '。请补齐规则后另行校排。' }
    const pos = checklist.items.findIndex(existing => existing.id === item.id)
    if (pos === -1) checklist.items.push(item)
    else checklist.items[pos] = item
  } else {
    checklist.items=checklist.items.filter(item=>item.id!=='template-unresolved-requirements')
  }
  if (application.frontMatter?.some(region => region.state === 'pending')) {
    const item = {id:'template-front-matter-fidelity',label:'前置页版式',state:'awaitingVerification',revision,
      reason:application.frontMatter.find(region => region.state === 'pending').reason}
    const position = checklist.items.findIndex(entry => entry.id === item.id)
    if (position < 0) checklist.items.push(item)
    else checklist.items[position] = item
  } else checklist.items = checklist.items.filter(item => item.id !== 'template-front-matter-fidelity')
}

export function applyTemplateDecisions(application, decisions) {
  if (!Array.isArray(decisions)) throw problem('模板确认项无效')
  const offered = new Set((application.questions || []).map(item => item.index))
  if (decisions.length > offered.size) throw problem('模板确认项无效')
  application.decisions ??= {}
  const seen = new Set()
  for (const decision of decisions) {
    const { index, role } = decision || {}
    if (!offered.has(index) || seen.has(index) || !choices.includes(role)) throw problem('模板确认项已失效，请刷新后重试', 409)
    seen.add(index)
    application.decisions[index] = role
  }
}

function checkPageLayout(sections, rule, decision) {
  for (const section of sections) {
    const page = { ...section.page, ...rule.page }
    const margins = { ...section.margins, ...rule.margins }
    if (rule.columns && (!section.columns || !section.page || !section.margins)) {
      return { canApply:false, reason:`第 ${section.index+1} 节缺少可读取的分栏、纸张或页边距。请保留原页面设置，或补齐后重试。` }
    }
    let columns = section.columns
    if (rule.columns) {
      try { columns = mergeSectionColumns(columns, rule.columns) }
      catch {
        const reason = columns?.items?.length > 1 ? '已识别为不等宽多栏，不能用等宽模板覆盖'
          : columns?.items?.length === 1 ? '已识别固定宽度单栏，仅支持明确设为单栏'
            : '含未支持的分栏结构，不能安全覆盖'
        return { canApply: false, reason: `第 ${section.index + 1} 节${reason}。请保留原页面设置，或修改模板后重试。` }
      }
    }
    const editWidth=rule.page?.widthTwips!==undefined || ['left','right','gutter'].some(key=>rule.margins?.[key]!==undefined)
    if ((rule.columns || editWidth && columns.count!==1) && !columnsFit(page.widthTwips,margins,columns)) {
      return {canApply:false,reason:`第 ${section.index+1} 节应用后没有有效的分栏版心。请保留原页面设置，或修改模板后重新发起。`}
    }
    if ((margins.left ?? 0) + (margins.right ?? 0) + (margins.gutter ?? 0) >= page.widthTwips
      || (margins.top ?? 0) + (margins.bottom ?? 0) >= page.heightTwips) {
      return { canApply: false, reason: `第 ${section.index + 1} 节应用后，页边距或装订线超出纸张可用尺寸。请保留原页面设置，或修改模板后重新发起。` }
    }
  }
  if (decision === 'apply') return
  for (const kind of ['page', 'margins', 'columns']) {
    const mixed = Object.keys(rule[kind] || {}).some(key =>
      new Set(sections.map(section => section[kind]?.[key])).size > 1)
    if (mixed) return { canApply: true, reason: '文稿各节的纸张、页边距或分栏不同。请选择按模板统一各节设置，或保留原文各节设置。' }
  }
}

export async function applyLayoutTemplate({ store, id, revision, args, application, signal, persist, progress }) {
  if ((await store.metadata(id)).revision !== revision) throw problem('文档版本已变化，请重新读取后继续', 409)
  const startRevision = revision
  signal?.throwIfAborted()
  if (application.template.sample && args.skip?.length) throw problem('一次性样板的保留项已由宿主锁定，不能由工具跳过规则',422)
  if (args.question?.trim()) {
    if (application.verifiedRevision === revision && application.results?.length) {
      return {revision,planState:'unchanged',results:application.results,
        questions:application.questions,question:application.question,visualVerified:false}
    }
    application.question = args.question.trim()
    application.results = Object.keys(application.template.rules).map(id => ({
      id, label: ruleLabel(id), total: 0, verified: 0, state: 'needsDecision', reason: application.question,
    }))
    await persist()
    return { revision, question: application.question, results: application.results }
  }
  let data = await inspect(await store.bytes(id, revision))
  if (application.unusableLinkedDirectory && application.originalToc === undefined) {
    application.originalToc = await verifyExistingToc(store, id, revision)
  }
  if (application.preserveCover && application.protectedPrefix === undefined) {
    const boundary = sampleCoverBoundary(data)
    if (boundary === null) return applyLayoutTemplate({store,id,revision,args:{question:'无法可靠定位封面结束位置；为保护封面，尚未写入。'},application,signal,persist,progress})
    application.protectedPrefix = boundary
  }
  const foundScope = application.scope || application.fixedScope || args.scope
  const roles = roleInventory(data, application.template.schemaVersion === 2)
  const paragraphs = takeScope(data, roles, application, foundScope)
  if (args.uncertain?.length) {
    const allowed = new Set(paragraphs.filter(p => ['unknown', 'body'].includes(roles.get(p.index))).map(p => p.index))
    if (args.uncertain.some(index => !allowed.has(index))) throw problem('待确认段落必须是本次范围内的正文候选')
    application.uncertain = [...new Set([...(application.uncertain || []), ...args.uncertain])]
  }
  if (!application.scope) {
    const skip = [...new Set([...(application.skip || []), ...(args.skip || [])])]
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
  const page = application.template.rules.page
  if (application.reviewPageLayout && page && application.scope.kind === 'document'
    && !application.skip.includes('page') && application.pageDecision !== 'skip') {
    const conflict = checkPageLayout(data.sections, page, application.pageDecision)
    if (conflict) application.pageConflict = conflict
  }
  if (application.frontMatterSource && application.scope.kind === 'document' && !application.pageConflict) {
    try {
      const result = await store.withStep('按样板恢复前置页版式', () => store.workflow.execute(id, revision, {
        kind: 'sample-front-matter', sourceHash: application.frontMatterSource, preserveCover: application.preserveCover,
      }, signal))
      application.frontMatter = result.verification
      if (result.document.revision !== revision) {
        revision = result.document.revision
        data = await inspect(await store.bytes(id, revision))
      }
    } catch (error) {
      if (error.status !== 422) throw error
      application.frontMatter = [{ state: 'pending', reason: error.message }]
    }
  }
  let paginationFlowIssue
  if (application.frontMatterSource && application.scope.kind === 'document' && !application.uncertain?.length && !application.preservePageLayout &&
      application.pageDecision !== 'skip' && !application.pageConflict && !application.skip.includes('page')) {
    const firstIndex = thesisLayout(data).chapter
    if (firstIndex !== undefined) {
      try {
        const result = await store.withStep('整理正文标题分页与图题位置', () =>
          store.workflow.execute(id, revision, {kind:'template-pagination-flow', firstIndex}, signal))
        if (result.document.revision !== revision) {
          revision = result.document.revision
          data = await inspect(await store.bytes(id, revision))
        }
      } catch (error) {
        if (error.status !== 422) throw error
        // 保真校验拦下候选稿时仍可继续套用其余规则。
        paginationFlowIssue = error.message
      }
    }
  }
  const steps = inspectRules(data, application)
  await persist()
  let plan
  if (steps.length) {
    plan = await executeFormatPlan(store, id, revision, steps, signal, progress,{groupTemplateFormatting:true})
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
  const tableCaption = application.template.rules.tableCaption
  if (application.scope.kind === 'document' && tableCaption && !application.preserveCover &&
      !application.preservePageLayout && !application.pageConflict && !application.skip.includes('tableLayout') &&
      !application.skip.includes('tableCaption') && tableCaption.paragraph?.keepNext !== false) {
    const result = await store.withStep('设置表题和表头同页约束', () =>
      store.workflow.execute(id, revision, {kind:'table-caption-pagination'}, signal))
    revision = result.document.revision
  }
  if(application.captionListPages){
    const report={id:'captionListPages',label:captionListPagesLabel,total:0,verified:0,state:'needsDecision'}
    if(application.scope.kind!=='document')report.reason='此操作需要全文范围，未修改。'
    else try {
      const result=await store.withStep(captionListPagesLabel,()=>store.workflow.execute(id,revision,{kind:'caption-list-pages'},signal))
      revision=result.document.revision
      Object.assign(report,{state:'addressed',total:result.verifiedCount,verified:result.verifiedCount,reason:'已核验清单到题注的页码域，实际页码未核验。'})
    }catch(error){
      if(error.status!==422)throw error
      report.reason=error.message
    }
    application.results.push(report)
    await persist()
  }
  if (application.unusableLinkedDirectory) {
    const current = application.originalToc && await verifyExistingToc(store, id, revision)
    const preserved = Boolean(current && current.fingerprint === application.originalToc.fingerprint)
    application.results.push({
      id:existingTocId, label:'保留文稿目录', state:preserved ? 'addressed' : 'needsDecision',
      total:current?.count ?? 0, verified:preserved ? current.count : 0,
      reason:preserved
        ? '样板目录存在无法核实的条目。已保留并回读文稿原有目录，实际页码沿用保存稿。'
        : '样板目录与文稿目录均缺少可保留的结构依据。请提供有效目录规则。',
    })
  }
  if (paginationFlowIssue) application.results.push({id:'paginationFlow',label:'正文标题分页与图题位置',
    state:'needsDecision',total:0,verified:0,reason:paginationFlowIssue})
  application.verifiedRevision = revision
  await persist()
  return { revision, planState: plan?.state || (revision === startRevision ? 'unchanged' : 'executed'), results: application.results,
    questions: application.questions, question: application.question, visualVerified: false }
}

export function templateTaskSummary(application) {
  const unresolvedRequirements = templateUnresolvedRequirements(application)
  return {
    name: application.template.name,
    templateId: application.template.id,
    version: application.template.version,
    ...(application.template.sample && { sample:true, omitted:application.omitted, unresolvedRequirements,
      requirementDetails:application.requirementDetails, ...(application.unusableLinkedDirectory && {
        templateDirectoryIssue:application.requirementDetails?.[directoryRuleGap],
      }) }),
    results: (application.results ?? []).filter(item=>!retiredTemplateItems.has(item.id)),
    questions: application.questions || [],
    question: application.question,
    pageConflict: application.pageConflict,
    ...(application.frontMatter?.length && {frontMatter:application.frontMatter}),
    visualVerified: false,
  }
}
