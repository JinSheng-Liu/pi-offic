export const paginationKeys = new Set(['keepNext', 'keepLines', 'widowControl', 'pageBreakBefore'])
export const lineSpacingKeys = ['lineSpacing', 'lineSpacingMultiple', 'lineSpacingAtLeast']

const alignments: Record<string, string> = {
  Left: 'left',
  Centered: 'center',
  Center: 'center',
  Right: 'right',
  Justified: 'both',
  Justify: 'both',
}

const underlines: Record<string, string> = {
  None: 'none',
  Single: 'single',
  Double: 'double',
  Dotted: 'dotted',
  Dash: 'dash',
  Wave: 'wave',
}

const toTwips = (points: number): number => Math.round(points * 20)
const onOff = (enabled: boolean): string => (enabled ? '1' : '0')

export interface OoxmlPropertyNode {
  localName: string
  attributes: Record<string, string>
}

const property = (localName: string, attributes: Record<string, string | number>): OoxmlPropertyNode => ({
  localName,
  attributes: Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, String(value)])),
})

export function paragraphProperties(format: Record<string, any> = {}): OoxmlPropertyNode[] {
  const properties: OoxmlPropertyNode[] = []
  const spacing: Record<string, string | number> = {}
  const indent: Record<string, string | number> = {}

  if (format.alignment) properties.push(property('jc', { val: alignments[format.alignment] }))

  for (const [key, name] of [
    ['spaceBefore', 'before'],
    ['spaceAfter', 'after'],
  ] as const) {
    if (format[key] !== undefined) spacing[name] = toTwips(format[key])
  }

  if (format.lineSpacing !== undefined) Object.assign(spacing, { line: toTwips(format.lineSpacing), lineRule: 'exact' })
  if (format.lineSpacingAtLeast !== undefined) {
    Object.assign(spacing, { line: toTwips(format.lineSpacingAtLeast), lineRule: 'atLeast' })
  }
  if (format.lineSpacingMultiple !== undefined) {
    Object.assign(spacing, { line: Math.round(format.lineSpacingMultiple * 240), lineRule: 'auto' })
  }

  for (const [key, name] of [
    ['leftIndent', 'left'],
    ['rightIndent', 'right'],
  ] as const) {
    if (format[key] !== undefined) indent[name] = toTwips(format[key])
  }

  if (format.firstLineIndent !== undefined) {
    Object.assign(
      indent,
      format.firstLineIndent < 0
        ? { hanging: toTwips(-format.firstLineIndent), hangingChars: 0 }
        : { firstLine: toTwips(format.firstLineIndent), firstLineChars: 0 },
    )
  }

  if (Object.keys(spacing).length) properties.push(property('spacing', spacing))
  if (Object.keys(indent).length) properties.push(property('ind', indent))
  for (const key of paginationKeys) {
    if (format[key] !== undefined) properties.push(property(key, { val: onOff(Boolean(format[key])) }))
  }
  return properties
}

export function fontProperties(font: Record<string, any> = {}): OoxmlPropertyNode[] {
  const properties: OoxmlPropertyNode[] = []
  if (font.name || font.latinName) {
    properties.push(
      property('rFonts', {
        ...(font.name ? { ascii: font.name, hAnsi: font.name, eastAsia: font.name, cs: font.name } : {}),
        ...(font.latinName ? { ascii: font.latinName, hAnsi: font.latinName } : {}),
      }),
    )
  }
  if (font.size !== undefined) {
    for (const name of ['sz', 'szCs']) {
      properties.push(property(name, { val: Math.round(font.size * 2) }))
    }
  }
  const emphasis: Array<[string, string[]]> = [
    ['bold', ['b', 'bCs']],
    ['italic', ['i', 'iCs']],
    ['strikeThrough', ['strike']],
    ['doubleStrikeThrough', ['dstrike']],
  ]
  for (const [key, names] of emphasis) {
    if (font[key] === undefined) continue
    for (const name of names) properties.push(property(name, { val: onOff(Boolean(font[key])) }))
  }
  if (font.color) properties.push(property('color', { val: String(font.color).replace(/^#/u, '') }))
  if (font.underline) properties.push(property('u', { val: underlines[font.underline] }))
  if (font.subscript !== undefined || font.superscript !== undefined) {
    const alignment = font.subscript ? 'subscript' : font.superscript ? 'superscript' : 'baseline'
    properties.push(property('vertAlign', { val: alignment }))
  }
  return properties
}
