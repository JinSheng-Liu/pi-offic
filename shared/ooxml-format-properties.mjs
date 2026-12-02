export const paginationKeys = new Set(['keepNext', 'keepLines', 'widowControl', 'pageBreakBefore'])
export const lineSpacingKeys = ['lineSpacing', 'lineSpacingMultiple', 'lineSpacingAtLeast']

const alignments = { Left: 'left', Centered: 'center', Center: 'center', Right: 'right', Justified: 'both', Justify: 'both' }
const underlines = { None: 'none', Single: 'single', Double: 'double', Dotted: 'dotted', Dash: 'dash', Wave: 'wave' }
const toTwips = points => Math.round(points * 20)
const onOff = enabled => enabled ? '1' : '0'
const property = (localName, attributes) => ({
  localName,
  attributes: Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, String(value)])),
})

export function paragraphProperties(format = {}) {
  const properties = []
  const spacing = {}
  const indent = {}
  if (format.alignment) properties.push(property('jc', { val: alignments[format.alignment] }))

  for (const [key, name] of [['spaceBefore', 'before'], ['spaceAfter', 'after']]) {
    if (format[key] !== undefined) spacing[name] = toTwips(format[key])
  }
  // 固定和最小行距使用 twip。倍数行距以 240 表示单倍行距。
  if (format.lineSpacing !== undefined) Object.assign(spacing, { line: toTwips(format.lineSpacing), lineRule: 'exact' })
  if (format.lineSpacingAtLeast !== undefined) Object.assign(spacing, { line: toTwips(format.lineSpacingAtLeast), lineRule: 'atLeast' })
  if (format.lineSpacingMultiple !== undefined) Object.assign(spacing, { line: Math.round(format.lineSpacingMultiple * 240), lineRule: 'auto' })

  for (const [key, name] of [['leftIndent', 'left'], ['rightIndent', 'right']]) {
    if (format[key] !== undefined) indent[name] = toTwips(format[key])
  }
  // 显式清零字符缩进，避免基样式中的字符值覆盖以磅指定的缩进。
  if (format.firstLineIndent !== undefined) {
    Object.assign(indent, format.firstLineIndent < 0
      ? { hanging: toTwips(-format.firstLineIndent), hangingChars: 0 }
      : { firstLine: toTwips(format.firstLineIndent), firstLineChars: 0 })
  }
  if (Object.keys(spacing).length) properties.push(property('spacing', spacing))
  if (Object.keys(indent).length) properties.push(property('ind', indent))
  for (const key of paginationKeys) {
    if (format[key] !== undefined) properties.push(property(key, { val: onOff(format[key]) }))
  }
  return properties
}
export function fontProperties(font = {}) {
  const properties = []
  if (font.name || font.latinName) {
    properties.push(property('rFonts', {
      ...(font.name ? { ascii: font.name, hAnsi: font.name, eastAsia: font.name, cs: font.name } : {}),
      ...(font.latinName ? { ascii: font.latinName, hAnsi: font.latinName } : {}),
    }))
  }
  if (font.size !== undefined) {
    for (const name of ['sz', 'szCs']) properties.push(property(name, { val: Math.round(font.size * 2) }))
  }
  const emphasis = [['bold', ['b', 'bCs']], ['italic', ['i', 'iCs']], ['strikeThrough', ['strike']], ['doubleStrikeThrough', ['dstrike']]]
  for (const [key, names] of emphasis) {
    if (font[key] === undefined) continue
    for (const name of names) properties.push(property(name, { val: onOff(font[key]) }))
  }
  if (font.color) properties.push(property('color', { val: font.color.replace(/^#/, '') }))
  if (font.underline) properties.push(property('u', { val: underlines[font.underline] }))
  if (font.subscript !== undefined || font.superscript !== undefined) {
    const alignment = font.subscript ? 'subscript' : font.superscript ? 'superscript' : 'baseline'
    properties.push(property('vertAlign', { val: alignment }))
  }
  return properties
}
