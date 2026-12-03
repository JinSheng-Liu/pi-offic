import { problem, unpack, xml } from '../package.mjs'
import { validateTemplate } from '../../layout-templates.mjs'
import { isFontOnlyTemplateRule, sectionHeadingRuleIds, templateRuleLabels, textRuleIds } from '../../../shared/layout-template-ranges.ts'
import { layoutTemplateRoles, thesisLayout, templateTableIndices } from './layout-template-roles.mjs'
import { linkedTocTemplateEvidence } from '../directory/linked-toc-pages.mjs'
import { applyTemplateSpecification, readTemplateSpecification } from './template-specification.mjs'
import { directoryRuleGap } from './sample-template.mjs'

import { appendIssue, extractTextRule } from './extract-text-rules.mjs'
import { extractPageRule, extractStructureRules } from './extract-structure-rules.mjs'

export function extractTemplateFromInspection(inspected, sourceName = '', bytes, specification = readTemplateSpecification(inspected)) {
  const allParagraphs = (inspected?.paragraphs ?? []).filter(p => !specification.excludedParagraphs.has(p.index))
  const layout = thesisLayout(inspected)
  const roles = layoutTemplateRoles(inspected, true)
  // A direct outline level on ordinary prose is not a reliable style exemplar.
  for(const p of inspected.paragraphs??[])if(/^heading[1-4]$/u.test(roles.get(p.index)??'')&&
    /^(?:Normal|正文)$/iu.test(p.styleName??'')&&/[。！？；]$/u.test(p.text.trim())&&
    !/^(?:第[一二三四五六七八九十百零〇\d]+[章节篇]|\d+(?:[.．]\d+)*\s*\S)/u.test(p.text.trim()))roles.set(p.index,'unknown')
  const excludedTables = new Set(specification.excludedTables)
  const bodyTables = templateTableIndices(inspected,layout)
  for (const table of inspected.tables ?? []) if (!bodyTables.has(table.index)) excludedTables.add(table.index)
  const buckets = Object.fromEntries(textRuleIds.map(id => [id, []]))
  for (const p of allParagraphs) {
    const role = roles.get(p.index)
    if (p.text.trim() && p.titleRanges===undefined) buckets[role]?.push(p)
    for (const range of [...(p.titleRanges??[]), ...(role==='chineseKeywordLine'||role==='englishKeywordLine' ? p.keywordRanges??[] : [])]) {
      const first = range.fonts[0]
      if (!first) continue
      const font = Object.fromEntries(Object.entries(first).filter(([key, value]) => key !== 'slots' && range.fonts.every(run => run[key] === value)))
      font.effectiveFonts = range.fonts.map(run => run.slots)
      buckets[range.id]?.push({ font })
    }
  }

  const issues = []
  const hasSamples = !specification.excludedParagraphs.size || allParagraphs.some(p => p.text.trim())
  const rules = hasSamples
    ? extractStructureRules(inspected, [1, 2, 3].flatMap(level => buckets[`heading${level}`]), bytes, issues, excludedTables)
    : {}
  const pageRule = hasSamples ? extractPageRule(inspected?.sections, issues) : undefined
  if (pageRule) rules.page = pageRule
  for (const key of Object.keys(buckets)) {
    const extracted = extractTextRule(key, buckets[key], issues)
    if (extracted && (isFontOnlyTemplateRule(key) || key==='title' && buckets.title.every(p=>!p.text))) {
      if (Object.keys(extracted.font || {}).length) rules[key] = { font: extracted.font }
    } else if (extracted) rules[key] = extracted
  }
  if (allParagraphs.some(p => roles.get(p.index) === 'unknown')) {
    appendIssue(issues, '疑似标题', 'unavailable', '部分段落没有可确认的标题级别，未用于生成样式。')
  }
  const sampleIssueCount = issues.length
  applyTemplateSpecification(rules, specification, issues)
  const linkedToc = bytes && layout.toc !== undefined && !rules.toc && !inspected.tocs?.length
    ? linkedTocTemplateEvidence(xml(unpack(bytes)['word/document.xml']), bytes)
    : undefined
  if (linkedToc?.levels) {
    rules.toc = {levels:linkedToc.levels}
    appendIssue(issues, '目录', 'source', '已核验样板链接目录的 ' + linkedToc.entries + ' 条书签与标题层级。')
  }
  // A sampled core role with no reliable typography is not a verified template requirement.
  const coreRoles = ['body','heading1','heading2','heading3','heading4', ...sectionHeadingRuleIds]
  const coreTypographyGaps = coreRoles.flatMap(role => {
    if (!buckets[role].length) return []
    const font = rules[role]?.font
    return [!font?.name && `${templateRuleLabels[role]} · 字体`, font?.size === undefined && `${templateRuleLabels[role]} · 字号`].filter(Boolean)
  })
  const structureGaps = layout.toc!==undefined && !rules.toc ? [directoryRuleGap] : []
  const requirementDetails = {}
  for (const role of coreRoles) {
    const key = `${templateRuleLabels[role]} · 字号`
    if (!coreTypographyGaps.includes(key)) continue
    const samples = buckets[role].filter(p => Number.isFinite(p.font?.size))
    const sizes = [...new Set(samples.map(p => p.font.size))].sort((a, b) => a - b)
    requirementDetails[key] = sizes.length > 1
      ? `样板该区域出现 ${sizes.slice(0, 8).join('、')} 磅${sizes.length > 8 ? '等多种字号' : ''}，未自动选取多数值。请明确要求的字号。`
      : '样板该区域没有完整、统一的字号依据；请明确要求的字号。'
  }
  const bodyLineGap = '正文 · 行距'
  const bodyLineIssue = issues.slice(0, sampleIssueCount).find(issue => issue.target === bodyLineGap)
  const hasBodyLine = ['lineSpacing', 'lineSpacingAtLeast', 'lineSpacingMultiple']
    .some(key => rules.body?.paragraph?.[key] !== undefined)
  if (bodyLineIssue && !hasBodyLine) requirementDetails[bodyLineGap] = bodyLineIssue.reason
  if (structureGaps.length) {
    requirementDetails[structureGaps[0]] = linkedToc
      ? '样板含链接域目录。' + linkedToc.reason + ' 将核验目标文稿目录及其书签。'
      : (inspected.tocs?.length ? '样板含原生目录，但级数或来源开关超出支持范围，未生成目录规则。'
        : '识别到目录区域，但没有可验证的原生目录域或受支持的链接域规则；不从显示文字猜测目录规则。')
  }

  const baseName = String(sourceName || '')
    .replace(/\.docx$/i, '')
    .replace(/[\u0000-\u001f]/gu, '')
    .trim()
  const suggestedName = (baseName ? `${baseName} 模板` : '提取的排版模板').slice(0, 80)

  if (!Object.keys(rules).length) {
    if (specification.excludedParagraphs.size) {
      throw problem('识别到文字排版规范，但没有可自动保存的规则。' + issues.slice(0, 3).map(issue => issue.reason).join(' '))
    }
    throw problem('该文档中未检测到可提取的页面或段落格式，请换一份样板文档或手动配置规则')
  }

  const validated = validateTemplate({ name: suggestedName, rules })
  return {
    name: validated.name,
    rules: validated.rules,
    issues,
    requirementDetails,
    ...(linkedToc?.reason && {unusableLinkedDirectory:true}),
    unresolvedRequirements: [...new Set([...coreTypographyGaps, ...structureGaps, ...(bodyLineIssue && !hasBodyLine ? [bodyLineGap] : []), ...issues.slice(sampleIssueCount)
      .filter(issue => issue.state !== 'source').map(issue => issue.target.slice(0, 120))])].slice(0, 16),
    detectedCounts: Object.fromEntries(textRuleIds.map(id => [id, buckets[id].length])),
  }
}
