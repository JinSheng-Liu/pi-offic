import { templateRuleLabels } from '../../../../shared/layout-template-ranges.ts'
import { validateTemplate } from '../../../layout-templates.ts'
import { lineSpacingKeys } from '../../../../shared/ooxml-format-properties.ts'
import { parseSpecificationEntry } from './template-spec-parser.ts'
import { collectTemplateSpecification } from './template-spec-source.ts'

const parts = key => key.split('.')
const put = (rule, key, value) => {
  const [group, field] = parts(key)
  if (field) (rule[group] ??= {})[field] = value
  else rule[group] = value
}
const read = (rule, key) => parts(key).reduce((value, field) => value?.[field], rule)
const remove = (rule, key) => {
  const [group, field] = parts(key)
  if (!field) delete rule[group]
  else if (rule[group]) {
    delete rule[group][field]
    if (!Object.keys(rule[group]).length) delete rule[group]
  }
}
const fieldGroups = [
  lineSpacingKeys.map(field => 'paragraph.' + field),
  ['paragraph.firstLineIndent', 'paragraph.firstLineIndentChars'],
]
const equivalentFields = field => fieldGroups.find(group => group.includes(field)) ?? [field]
const paperFields = ['paperSize', 'paperDirection']
const validateRule = (role, rule) => validateTemplate({ name: '排版规范', rules: { [role]: rule } })
const brief = text => text.replace(/\s+/gu, ' ').slice(0, 120)
const citation = entry => entry.location + '「' + brief(entry.text) + '」'

const propertyLabels = {
  'font.name': '字体', 'font.latinName': '西文字体', 'font.size': '字号', 'font.bold': '粗体',
  'font.italic': '斜体', 'font.color': '颜色', 'font.underline': '下划线', 'paragraph.alignment': '对齐',
  'paragraph.lineSpacing': '行距', 'paragraph.lineSpacingMultiple': '行距', 'paragraph.lineSpacingAtLeast': '行距',
  'paragraph.firstLineIndent': '首行缩进', 'paragraph.firstLineIndentChars': '首行缩进',
  'paragraph.spaceBefore': '段前距', 'paragraph.spaceAfter': '段后距', 'paragraph.leftIndent': '左缩进',
  'paragraph.rightIndent': '右缩进', 'paragraph.keepNext': '与下段同页', 'paragraph.keepLines': '段中不分页',
  'paragraph.widowControl': '孤行控制', 'paragraph.pageBreakBefore': '段前分页',
  'margins.top': '上边距', 'margins.bottom': '下边距', 'margins.left': '左边距', 'margins.right': '右边距',
  'margins.gutter': '装订线', paperSize: '纸张尺寸', paperDirection: '纸张方向', levels: '目录级数',
  scheme: '编号样式', alignment: '页码对齐', fitWidth: '表格适应版心', threeLine: '三线表',
  titlePage: '首页不同', evenAndOddHeaders: '奇偶页不同', headerDistanceTwips: '页眉距边缘', footerDistanceTwips: '页脚距边缘',
}

export function readTemplateSpecification(inspected) {
  const { entries, excludedParagraphs, excludedTables } = collectTemplateSpecification(inspected)
  const records = [], pending = []
  for (const entry of entries) {
    const parsed = parseSpecificationEntry(entry)
    records.push(...parsed.records)
    if (parsed.unresolved) pending.push(entry)
  }
  return { records, pending, excludedParagraphs, excludedTables }
}

export function applyTemplateSpecification(rules, specification, issues) {
  const slots = new Map()
  for (const record of specification.records) {
    const { role, field } = record
    if (!Object.hasOwn(templateRuleLabels, role) || !Object.hasOwn(propertyLabels, field)) continue
    const key = role + '/' + equivalentFields(field)[0]
    if (!slots.has(key)) slots.set(key, [])
    slots.get(key).push(record)
  }
  const sources = new Map(), paper = {}
  const sampledPage = rules.page?.page
  const blockedPaper = new Set()
  for (const group of slots.values()) {
    const priority = group.reduce((highest, item) => Math.max(highest, item.priority), 0)
    const relevant = group.filter(item => item.priority === priority)
    const { role, field, value, entry } = relevant[0]
    const label = templateRuleLabels[role] + ' · ' + propertyLabels[field]
    const isPaper = role === 'page' && paperFields.includes(field)
    const keys = equivalentFields(field)
    const current = rules[role] ??= {}
    const previous = keys.flatMap(key => read(current, key) !== undefined ? [[key, read(current, key)]] : [])
    const conflict = relevant.some(item => item.field !== field || JSON.stringify(item.value) !== JSON.stringify(value))
    if (conflict) {
      if (isPaper) blockedPaper.add(field)
      else for (const key of keys) remove(current, key)
      const evidence = [...new Set(relevant.map(item => citation(item.entry)))].slice(0, 3)
      issues.push({ target: label, state: 'mixed', reason: '文字规范有冲突，需确认。' + evidence.join('；') })
      continue
    }
    if (isPaper) {
      paper[field] = value
    } else {
      const single = {}
      put(single, field, value)
      try { validateRule(role, single) }
      catch {
        for (const key of keys) remove(current, key)
        issues.push({ target: label, state: 'unavailable', reason: '文字要求超出当前支持范围。' + citation(entry) })
        continue
      }
      for (const key of keys) remove(current, key)
      put(current, field, value)
      if (role !== 'page' && !role.toLowerCase().includes('keyword') && ['font.bold', 'font.italic'].includes(field)) {
        delete current.preserveInlineEmphasis
      }
    }
    if (!sources.has(role)) sources.set(role, [])
    const changed = previous.some(([key, old]) => key !== field || JSON.stringify(old) !== JSON.stringify(value))
    sources.get(role).push({ label: propertyLabels[field], entry, changed, isPaper })
  }

  if (Object.keys(paper).length || blockedPaper.size) {
    const page = rules.page ??= {}
    const size = paper.paperSize ?? (sampledPage && [sampledPage.widthTwips, sampledPage.heightTwips].sort((a, b) => a - b))
    const direction = paper.paperDirection ?? sampledPage?.orientation
    if (size && direction && !blockedPaper.size) {
      const [widthTwips, heightTwips] = direction === 'landscape' ? [...size].reverse() : size
      page.page = { widthTwips, heightTwips, orientation: direction }
    } else {
      delete page.page
      if (!blockedPaper.size) issues.push({ target: '纸张尺寸与方向', state: 'unavailable', reason: '纸张尺寸和方向需同时明确。' })
    }
  }

  for (const [role, rule] of Object.entries(rules)) {
    if (!Object.keys(rule).length) { delete rules[role]; continue }
    if (!sources.has(role)) continue
    try { validateRule(role, rule) }
    catch {
      delete rules[role]
      issues.push({ target: templateRuleLabels[role] + ' · 组合校验', state: 'unavailable', reason: '各项设置组合后无效，需核对原文。' })
    }
  }
  for (const [role, fields] of sources) {
    if (!rules[role]) continue
    const byLocation = Map.groupBy(fields.filter(item => !item.isPaper || rules.page?.page), field => field.entry)
    if (!byLocation.size) continue
    const evidence = [...byLocation].slice(0, 5).map(([entry, group]) => {
      const labels = group.map(item => item.label).join('、')
      return labels + '（' + citation(entry) + (group.some(item => item.changed) ? '，已优先采用文字要求' : '') + '）'
    })
    issues.push({ target: templateRuleLabels[role] + ' · 文字来源', state: 'source', reason: evidence.join('；') })
  }
  for (const entry of specification.pending.slice(0, 12)) {
    issues.push({ target: entry.location + ' · 待核对', state: 'unavailable', reason: '部分要求无法可靠转换。' + citation(entry) })
  }
  if (specification.pending.length > 12) {
    issues.push({ target: '其余文字要求', state: 'unavailable', reason: '另有 ' + (specification.pending.length - 12) + ' 处需核对。' })
  }
}
