import { templateNumberingLevels } from './layout-template-structure.mjs'
import { hasNumberingDefinition } from '../directory/native-numbering.mjs'
import { tableEdges } from '../tables/native-table-borders.mjs'
import { appendIssue } from './extract-text-rules.mjs'

// 多节文档只提取能够跨节复用的属性。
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

const marginLabels = { top: '上边距', right: '右边距', bottom: '下边距', left: '左边距', gutter: '装订线' }

export function extractPageRule(sections, issues) {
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
  if (sections.some(section=>section.columns?.explicit)) {
    const columns=commonSectionValue(sections, section=>{
      if (!section.columns?.equalWidth) return undefined
      const {count,spacingTwips,separator}=section.columns
      return {count,spacingTwips,separator}
    }, issues, '分栏')
    if (columns) rule.columns=columns
  }
  return Object.keys(rule).length ? rule : undefined
}

export function extractStructureRules(data, headings, bytes, issues, excludedTables) {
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
    if ([1, 2, 3, 4].includes(levels) && tocs.every(toc => toc.outlineStart === 1 && toc.outlineEnd === levels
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

  const tables = (data.tables || []).filter(table => table.availableWidthTwips > 0 && !excludedTables.has(table.index))
  const tableLayout = {}
  if (tables.length && tables.every(table => table.declaredWidth.type === 'pct' && table.declaredWidth.twips === 5000
    || table.declaredWidth.type === 'dxa' && table.declaredWidth.twips === table.availableWidthTwips)) {
    tableLayout.fitWidth = true
  }
  const appearances=(data.tables||[]).filter(table=>table.topLevel && !excludedTables.has(table.index)).map(table=>table.appearance).filter(Boolean)
  if (appearances.length) {
    const first=appearances[0], appearance={}
    if (appearances.every(table=>table.threeLine)) tableLayout.threeLine=true
    else if (appearances.some(table=>table.hasBorderDefinitions)) {
      const complete=table=>tableEdges.every(edge=>table.borders[edge])
      if (appearances.every(table=>complete(table)&&JSON.stringify(table.borders)===JSON.stringify(first.borders))) appearance.borders=first.borders
      else appendIssue(issues,'表格边框','unavailable','样板边框混用、未完整定义或有继承覆盖，未提取；保留目标表格边框。')
    }
    if (typeof first.headerFills[0]==='string' && appearances.every(table=>table.headerFills[0]===first.headerFills[0])) appearance.headerFill=first.headerFills[0]
    else if (appearances.some(table=>table.hasFillDefinitions)) appendIssue(issues,'表头底纹','unavailable','样板没有统一、明确的首行底纹，未提取；保留目标表格底纹。')
    if(Object.keys(appearance).length) tableLayout.appearance=appearance
  }
  if (Object.keys(tableLayout).length) rules.tableLayout = tableLayout
  return rules
}
