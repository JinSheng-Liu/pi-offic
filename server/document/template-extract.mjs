import { problem, unpack, W, xml } from './package.mjs'
import { validateTemplate } from '../layout-templates.mjs'
import { templateRuleLabels, textRuleIds } from '../../shared/layout-template-ranges.ts'
import { layoutTemplateRoles } from './layout-template-roles.mjs'
import { templateNumberingLevels } from './layout-template-structure.mjs'
import { hasNumberingDefinition } from './native-numbering.mjs'
import { hasThreeLineBorders } from './native-table-borders.mjs'

const roundHalf = value => Math.round(value * 2) / 2
const roundTwipPt = value => Math.round(value * 20) / 20
const roundLineMultiple = value => Math.round(value * 240) / 240

function mostFrequent(values) {
  const counts = new Map()
  for (const raw of values) {
    if (raw === undefined || raw === null || raw === '') continue
    const key = typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
    const entry = counts.get(key)
    if (entry) entry.count += 1
    else counts.set(key, { value: raw, count: 1 })
  }
  let best = null
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry
  }
  return best?.value
}

function paragraphFonts(p) {
  const effective = Array.isArray(p.font?.effectiveFonts) ? p.font.effectiveFonts : []
  const pairs = effective.flatMap(f => {
    const latin = f?.ascii || f?.hAnsi
    const name = f?.eastAsia || latin
    return name ? [[name, latin || name]] : []
  })
  if (pairs.length) return mostFrequent(pairs)
  const name = typeof p.font?.name === 'string' ? p.font.name.trim() : ''
  if (name) return [name, name]
}

function appendIssue(issues, target, state, reason) {
  issues.push({ target, state, reason })
}

function commonSectionValue(sections, read, issues, label) {
  const values = sections.map(read)
  if (values.some(value => value === undefined)) {
    appendIssue(issues, label, 'unavailable', '部分分节缺少可读取的值，应用时沿用原文。')
    return undefined
  }
  const first = JSON.stringify(values[0])
  if (!values.every(value => JSON.stringify(value) === first)) {
    appendIssue(issues, label, 'mixed', '样板各节的设置不同，应用时沿用原文各节。')
    return undefined
  }
  return values[0]
}

const alignments = new Set(['Left', 'Centered', 'Right', 'Justified'])
const underlines = new Set(['None', 'Single', 'Double', 'Dotted', 'Dash', 'Wave'])
const paragraphFields = {
  alignment: '对齐',
  firstLineIndent: '首行缩进',
  leftIndent: '左缩进',
  rightIndent: '右缩进',
  spaceBefore: '段前距',
  spaceAfter: '段后距',
}
const paginationFields = {
  keepNext: '与下段同页',
  keepLines: '段中不分页',
  widowControl: '孤行控制',
  pageBreakBefore: '段前分页',
}

function validNumber(value, min, max, round) {
  if (typeof value === 'number' && value >= min && value <= max) return round(value)
}

function extractTextRule(id, paragraphs, issues) {
  if (!paragraphs.length) return undefined
  const title = templateRuleLabels[id]
  const mixed = []
  const unsupported = []
  function common(label, values) {
    const distinct = new Set(values.map(value => JSON.stringify(value)))
    if (distinct.size === 1) return values[0]
    mixed.push(label)
  }

  const font = {}
  const fontEntries = paragraphs.map(paragraphFonts).filter(Boolean)
  const [name, latinName] = mostFrequent(fontEntries) || []
  if (name) font.name = name.slice(0, 100)
  if (latinName && latinName !== name) font.latinName = latinName.slice(0, 100)
  if (new Set(fontEntries.map(pair => JSON.stringify(pair))).size > 1) {
    appendIssue(issues, title + '字体', 'mixed', '已采用样板中最常见的中西文字体组合。')
  }
  const size = common('字号', paragraphs.map(p => validNumber(p.font?.size, 1, 200, roundHalf)))
  if (size !== undefined) font.size = size
  const color = common('文字颜色', paragraphs.map(p => {
    const value = p.font?.color
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) return value.toUpperCase()
  }))
  if (color !== undefined) font.color = color
  const underline = common('下划线', paragraphs.map(p => underlines.has(p.font?.underline) ? p.font.underline : undefined))
  if (underline !== undefined) font.underline = underline

  for (const [key, label] of [['bold', '加粗'], ['italic', '斜体']]) {
    const values = paragraphs.map(p => p.font?.[key] === true ? true : p.styleEmphasis?.[key])
    const value = common(label, values)
    if (value === true) font[key] = true
  }

  const paragraph = {}
  for (const [key, label] of Object.entries(paragraphFields)) {
    const value = common(label, paragraphs.map(p => {
      const raw = p.paragraph?.[key]
      if (key === 'alignment') return alignments.has(raw) ? raw : undefined
      return validNumber(raw, key === 'firstLineIndent' ? -720 : 0, 720, roundTwipPt)
    }))
    if (value !== undefined) paragraph[key] = value
  }
  for (const [key, label] of Object.entries(paginationFields)) {
    const value = common(label, paragraphs.map(p => typeof p.pagination?.[key] === 'boolean' ? p.pagination[key] : undefined))
    if (value !== undefined) paragraph[key] = value
  }
  const lineMode = common('行距', paragraphs.map(p => {
    const line = p.lineSpacing
    if (line?.rule === 'auto') {
      const value = validNumber(line.multiple, 1, 10, roundLineMultiple)
      if (value !== undefined) return { key: 'lineSpacingMultiple', value }
    }
    if (['exact', 'atLeast'].includes(line?.rule)) {
      const value = validNumber(line.points, 0.05, 720, roundTwipPt)
      if (value !== undefined) return { key: line.rule === 'exact' ? 'lineSpacing' : 'lineSpacingAtLeast', value }
    }
    if (line?.rule && line.rule !== 'unspecified') unsupported.push('行距')
  }))
  if (lineMode && !unsupported.length) paragraph[lineMode.key] = lineMode.value

  if (mixed.length) appendIssue(issues, title + '样式', 'mixed', `${mixed.join('、')}不一致，应用时沿用目标文稿对应设置。`)
  if (unsupported.length) appendIssue(issues, title + '行距', 'unavailable', '样板的部分行距超出模板支持范围，应用时沿用目标文稿行距。')
  const rule = {}
  if (Object.keys(font).length) {
    rule.font = font
    if (font.bold || font.italic) rule.preserveInlineEmphasis = true
  }
  if (Object.keys(paragraph).length) rule.paragraph = paragraph
  return Object.keys(rule).length ? rule : undefined
}

const marginLabels = { top: '上边距', right: '右边距', bottom: '下边距', left: '左边距', gutter: '装订线' }

function extractPageRule(sections, issues) {
  if (!sections?.length) {
    appendIssue(issues, '页面设置', 'unavailable', '没有读取到分节页面设置。')
    return undefined
  }
  const rule = {}
  const page = commonSectionValue(sections, section => {
    const { widthTwips, heightTwips, orientation } = section.page || {}
    if ([widthTwips, heightTwips].every(value => Number.isInteger(value) && value >= 1000 && value <= 31680)
      && ['portrait', 'landscape'].includes(orientation)
      && (widthTwips === heightTwips || (widthTwips > heightTwips) === (orientation === 'landscape'))) {
      return { widthTwips, heightTwips, orientation }
    }
  }, issues, '纸张尺寸与方向')
  if (page) rule.page = page
  const margins = {}
  for (const [key, label] of Object.entries(marginLabels)) {
    const value = commonSectionValue(sections, section => {
      const raw = section.margins?.[key]
      if (Number.isInteger(raw) && raw >= 0 && raw <= 31680) return raw
    }, issues, label)
    if (value !== undefined) margins[key] = value
  }
  if (page && ((margins.left ?? 0) + (margins.right ?? 0) + (margins.gutter ?? 0) >= page.widthTwips
    || (margins.top ?? 0) + (margins.bottom ?? 0) >= page.heightTwips)) {
    appendIssue(issues, '页边距', 'unavailable', '样板页边距超出纸张可用尺寸，应用时沿用原文。')
  } else if (Object.keys(margins).length) {
    rule.margins = margins
  }
  return Object.keys(rule).length ? rule : undefined
}

function extractStructureRules(data, headings, bytes, issues) {
  const rules = {}
  const sections = data.sections || []
  if (sections.length) {
    const layout = {
      titlePage: ['各节首页不同', section => section.titlePage],
      evenAndOddHeaders: ['全文奇偶页页眉页脚', section => section.evenAndOddHeaders],
      headerDistanceTwips: ['页眉距边缘', section => section.margins?.header],
      footerDistanceTwips: ['页脚距边缘', section => section.margins?.footer],
    }
    const furniture = {}
    for (const [key, [label, read]] of Object.entries(layout)) {
      const value = commonSectionValue(sections, section => {
        const raw = read(section)
        if (typeof raw === 'boolean' || Number.isInteger(raw) && raw >= 0 && raw <= 31680) return raw
      }, issues, label)
      if (value !== undefined) furniture[key] = value
    }
    if (Object.keys(furniture).length) rules.furniture = furniture
  }

  const fields = (data.pageNumbers || []).flatMap(section =>
    section.footers.flatMap(footer => footer.pageFields))
  if (fields.length) {
    const alignments = new Map([['left', 'Left'], ['center', 'Centered'], ['right', 'Right']])
    const alignment = alignments.get(fields[0].alignment)
    if (alignment && fields.every(field => alignments.get(field.alignment) === alignment)) rules.pageNumbers = { alignment }
    else appendIssue(issues, '已有页码', 'unavailable', '页码对齐方式混合或需要继承样式，应用时沿用目标文稿页码。')
  }

  const tocs = data.tocs || []
  if (tocs.length) {
    const levels = tocs[0].outlineEnd
    if ([1, 2, 3].includes(levels) && tocs.every(toc => toc.outlineStart === 1 && toc.outlineEnd === levels
      && !toc.omitPageNumbers && !/(?:^|\s)\\[tfcb](?=\s|$)/i.test(toc.raw))) {
      rules.toc = { levels }
    } else appendIssue(issues, '原生目录', 'unavailable', '样板目录级数或来源规则超出模板支持范围，应用时沿用目标文稿目录。')
  }

  const listId = Number(headings.find(p => Number(p.numbering?.id) > 0)?.numbering.id)
  if (listId > 0 && bytes) {
    const matching = headings.every(p => Number(p.numbering?.id) === listId && Number(p.numbering?.level ?? 0) === p.heading - 1)
    const scheme = matching && ['decimal', 'chinese'].find(scheme => hasNumberingDefinition(bytes, listId, templateNumberingLevels(scheme)))
    if (scheme) rules.numbering = { scheme }
    else appendIssue(issues, '标题自动编号', 'unavailable', '标题使用混合或自定义编号，应用时沿用目标文稿编号。')
  }

  const tables = (data.tables || []).filter(table => table.availableWidthTwips > 0)
  const tableLayout = {}
  if (tables.length && tables.every(table => table.declaredWidth.type === 'pct' && table.declaredWidth.twips === 5000
    || table.declaredWidth.type === 'dxa' && table.declaredWidth.twips === table.availableWidthTwips)) {
    tableLayout.fitWidth = true
  }
  if (bytes && data.captionTargets?.tables.length) {
    const body = xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W, 'body')[0]
    const topTables = Array.from(body.childNodes).filter(node => node.namespaceURI === W && node.localName === 'tbl')
    const borders = data.captionTargets.tables.map(({ index }) => hasThreeLineBorders(topTables[index]))
    if (borders.every(Boolean)) tableLayout.threeLine = true
    else if (borders.some(Boolean)) appendIssue(issues, '三线表', 'mixed', '样板中的表格边框样式不同，应用时沿用目标表格边框。')
  }
  if (Object.keys(tableLayout).length) rules.tableLayout = tableLayout
  return rules
}

export function extractTemplateFromInspection(inspected, sourceName = '', bytes) {
  const allParagraphs = Array.isArray(inspected?.paragraphs) ? inspected.paragraphs : []
  const roles = layoutTemplateRoles({ ...inspected, paragraphs: allParagraphs }, true)
  const buckets = Object.fromEntries(textRuleIds.map(id => [id, []]))
  for (const p of allParagraphs) {
    if (p.text.trim()) buckets[roles.get(p.index)]?.push(p)
  }

  const issues = []
  const rules = extractStructureRules(inspected, [1, 2, 3].flatMap(level => buckets[`heading${level}`]), bytes, issues)
  const pageRule = extractPageRule(inspected?.sections, issues)
  if (pageRule) rules.page = pageRule
  for (const key of Object.keys(buckets)) {
    const extracted = extractTextRule(key, buckets[key], issues)
    if (extracted) rules[key] = extracted
  }
  if ([...roles.values()].includes('unknown')) {
    appendIssue(issues, '疑似标题', 'unavailable', '部分段落没有可确认的标题级别，未用于生成样式。')
  }

  const baseName = String(sourceName || '')
    .replace(/\.docx$/i, '')
    .replace(/[\u0000-\u001f]/gu, '')
    .trim()
  const suggestedName = (baseName ? `${baseName} 模板` : '提取的排版模板').slice(0, 80)

  if (!Object.keys(rules).length) {
    throw problem('该文档中未检测到可提取的页面或段落格式，请换一份样板文档或手动配置规则')
  }

  const validated = validateTemplate({ name: suggestedName, rules })
  return {
    name: validated.name,
    rules: validated.rules,
    issues,
    detectedCounts: Object.fromEntries(textRuleIds.map(id => [id, buckets[id].length])),
  }
}
