import { isSectionHeadingRule, templateRuleLabels } from '../../../shared/layout-template-ranges.ts'

export function appendIssue(issues, target, state, reason) {
  issues.push({ target, state, reason })
}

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
  let best, tied = false
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) { best = entry; tied = false }
    else if (entry.count === best.count) tied = true
  }
  return { value: tied ? undefined : best?.value, choices: counts.size, tied }
}

function paragraphFonts(p) {
  const effective = Array.isArray(p.font?.effectiveFonts) ? p.font.effectiveFonts : []
  const unresolved = effective.some(f => f?.eastAsiaTheme || f?.asciiTheme || f?.hAnsiTheme
    || f?.ascii && f?.hAnsi && f.ascii !== f.hAnsi)
  const pairs = effective.flatMap(f => {
    const latin = f?.ascii || f?.hAnsi
    const name = f?.eastAsia || latin
    return name ? [[name, latin || name]] : []
  })
  if (effective.length) return { ...mostFrequent(pairs), unresolved }
  const name = typeof p.font?.name === 'string' ? p.font.name.trim() : ''
  return mostFrequent(name ? [[name, name]] : [])
}

// 先从样本取可复用格式，冲突细节留给模板界面和任务回执。
const alignments = new Set(['Left', 'Centered', 'Right', 'Justified'])
const underlines = new Set(['None', 'Single', 'Double', 'Dotted', 'Dash', 'Wave'])
const paragraphFields = {
  alignment: '对齐',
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

export function extractTextRule(id, paragraphs, issues) {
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
  const fontEntries = paragraphs.map(paragraphFonts)
  const vote = mostFrequent(fontEntries.map(entry => entry.value))
  const uncertain = vote.tied || fontEntries.some(entry => entry.tied)
  const unresolved = fontEntries.some(entry => entry.unresolved)
  const [name, latinName] = (!uncertain && !unresolved && vote.value) || []
  if (name) font.name = name.slice(0, 100)
  if (latinName && latinName !== name) font.latinName = latinName.slice(0, 100)
  if (!unresolved && (uncertain || vote.choices > 1 || fontEntries.some(entry => entry.choices > 1))) {
    appendIssue(issues, title + '字体', 'mixed', uncertain
      ? '样板没有唯一占优的中西文字体组合；不提取字体，应用时保留目标文稿字体。'
      : '已采用样板中最常见的中西文字体组合。')
  }
  if (unresolved) appendIssue(issues, title + '字体', 'unavailable', '样板含未解析的主题字体或西文字体槽不一致；不提取固定字体，应用时保留目标文稿字体。')
  const sizes = paragraphs.map(p => validNumber(p.font?.size, 1, 200, roundHalf))
  const defaultSize = id === 'body' ? validNumber(paragraphs[0].defaultParagraphStyleSize, 1, 200, roundHalf) : undefined
  // 仅在样板以同一默认样式为主，且确有继承实例时采用样式字号。
  const usesDefaultSize = defaultSize !== undefined &&
    paragraphs.every(p => p.defaultParagraphStyleSize === defaultSize) &&
    sizes.filter(size => size === defaultSize).length > sizes.length / 2 &&
    paragraphs.some((p,index) => p.inheritsParagraphStyleSize && sizes[index] === defaultSize)
  const size = usesDefaultSize ? defaultSize : common('字号', sizes)
  if (size !== undefined) font.size = size
  const color = common('文字颜色', paragraphs.map(p => {
    const value = p.font?.color
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) return value.toUpperCase()
  }))
  if (color !== undefined) font.color = color
  const underline = common('下划线', paragraphs.map(p => underlines.has(p.font?.underline) ? p.font.underline : undefined))
  if (underline !== undefined) font.underline = underline

  for (const [key, label] of [['bold', '加粗'], ['italic', '斜体']]) {
    const values = paragraphs.map(p => isSectionHeadingRule(id) ? p.font?.[key] : p.font?.[key] === true ? true : p.styleEmphasis?.[key])
    const value = common(label, values)
    if (value === true || value === false && isSectionHeadingRule(id)) font[key] = value
  }

  const paragraph = {}
  for (const [key, label] of Object.entries(paragraphFields)) {
    const value = common(label, paragraphs.map(p => {
      const raw = p.paragraph?.[key]
      if (key === 'alignment') return alignments.has(raw) ? raw : undefined
      return validNumber(raw, 0, 720, roundTwipPt)
    }))
    if (value !== undefined) paragraph[key] = value
  }
  const firstIndent = common('首行缩进', paragraphs.map(p => {
    const chars = p.paragraph?.firstLineIndentChars
    if (chars !== undefined) {
      const value = validNumber(chars, -100, 100, amount => Math.round(amount * 100) / 100)
      return value === undefined ? undefined : { firstLineIndentChars: value }
    }
    const value = validNumber(p.paragraph?.firstLineIndent, -720, 720, roundTwipPt)
    return value === undefined ? undefined : { firstLineIndent: value }
  }))
  Object.assign(paragraph, firstIndent)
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
    if (!isSectionHeadingRule(id) && (font.bold || font.italic)) rule.preserveInlineEmphasis = true
  }
  if (Object.keys(paragraph).length) rule.paragraph = paragraph
  return Object.keys(rule).length ? rule : undefined
}
