import { unpack, xml, W, M, problem } from './package.mjs'
import { createListMarkerReader } from './directory/list-markers.mjs'

export const children = node => Array.from(node?.childNodes || []).filter(n => n.nodeType === 1)
export const child = (node, name) => children(node).find(n => n.namespaceURI === W && n.localName === name)
export const attr = (node, name = 'val') => node?.hasAttributeNS(W, name) ? node.getAttributeNS(W, name) : undefined
const enabled = value => !['0', 'false', 'off', 'no'].includes(String(value ?? 'true'))

export function paragraphNodes(root) {
  const result = []
  const walk = node => {
    if (node.namespaceURI === W && node.localName === 'p') { result.push(node); return }
    if (node.namespaceURI === W && ['del', 'moveFrom'].includes(node.localName)) return
    if (node.localName === 'AlternateContent') throw problem('此分支内容尚未支持安全定位', 422)
    for (const n of children(node)) walk(n)
  }
  walk(root)
  return result
}

export function propertyBag(node) {
  const bag = {}
  for (const item of children(node)) {
    if (item.namespaceURI !== W) continue
    const values = {}
    const numeric = ['spacing','ind','sz','szCs','outlineLvl','ilvl','numId'].includes(item.localName)
    for (const a of Array.from(item.attributes)) if (a.namespaceURI === W) {
      values[a.localName] = numeric && /^-?\d+(\.\d+)?$/.test(a.value) ? Number(a.value) : a.value
    }
    bag[item.localName] = children(item).length ? { ...values, ...propertyBag(item) } : Object.keys(values).length ? values : { val: true }
    if (item.localName === 'tabs') bag.tabs = { tab: children(item).map(n => ({ val: attr(n), pos: Number(attr(n, 'pos')), leader: attr(n, 'leader') })) }
    if (['keepNext','keepLines','widowControl','pageBreakBefore'].includes(item.localName)) bag[item.localName] = { val: enabled(attr(item)) }
  }
  return bag
}

function merge(base, overlay) {
  const result = structuredClone(base)
  for (const [key, value] of Object.entries(overlay || {})) {
    if (key === 'ind' && result.ind) {
      const points = ['firstLine', 'hanging']
      const characters = ['firstLineChars', 'hangingChars']
      if (characters.some(attribute => Object.hasOwn(value, attribute))) {
        for (const attribute of [...points, ...characters]) delete result.ind[attribute]
      } else if (points.some(attribute => Object.hasOwn(value, attribute))) {
        for (const attribute of points) delete result.ind[attribute]
      }
    }
    result[key] = { ...result[key], ...value }
    if (key === 'rFonts') for (const [slot, theme] of [['ascii','asciiTheme'],['hAnsi','hAnsiTheme'],['eastAsia','eastAsiaTheme'],['cs','cstheme']]) {
      if (Object.hasOwn(value, slot) && !Object.hasOwn(value, theme)) delete result[key][theme]
      if (Object.hasOwn(value, theme)) delete result[key][slot]
    }
  }
  return result
}

function fontOf(props) {
  return { name: props.rFonts?.ascii || props.rFonts?.hAnsi || '', size: props.sz?.val === undefined ? undefined : Number(props.sz.val) / 2,
    bold: props.b ? enabled(props.b.val) : false, italic: props.i ? enabled(props.i.val) : false,
    color: `#${props.color?.val === 'auto' ? '000000' : props.color?.val || '000000'}`,
    underline: ({single:'Single',double:'Double',dotted:'Dotted',dash:'Dash',wave:'Wave'})[props.u?.val] || 'None',
    strikeThrough: props.strike ? enabled(props.strike.val) : false, doubleStrikeThrough: props.dstrike ? enabled(props.dstrike.val) : false,
    subscript: props.vertAlign?.val === 'subscript', superscript: props.vertAlign?.val === 'superscript' }
}

export function commonFont(runs, fallback = {}) {
  if (!runs.length) return fallback
  return Object.fromEntries(Object.keys(runs[0].font).map(key => [key, runs.every(r => r.font[key] === runs[0].font[key]) ? runs[0].font[key] : undefined]))
}

export function textOf(node) {
  if (node.namespaceURI === W) {
    if (['pPr','rPr','instrText','delText','delInstrText','drawing','pict','del','moveFrom'].includes(node.localName)) return ''
    if (node.localName === 't') return node.textContent || ''
    if (node.localName === 'tab') return '\t'
    if (node.localName === 'cr') return '\r'
    if (node.localName === 'br') return attr(node, 'type') === 'page' ? '\f' : attr(node, 'type') === 'column' ? '\u000e' : '\u000b'
    if (node.localName === 'noBreakHyphen') return '\u2011'
    if (node.localName === 'softHyphen') return '\u00ad'
    if (node.localName === 'sym') { const code = parseInt(attr(node, 'char'), 16); return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffc' }
  }
  return children(node).map(textOf).join('')
}

export function findTextRanges(paragraph, text) {
  if (!text) throw problem('文字范围不能为空')
  const matches = []
  for (let start = paragraph.text.indexOf(text); start !== -1; start = paragraph.text.indexOf(text, start + text.length)) {
    const end = start + text.length, runs = paragraph.runs.filter(r => r.end > start && r.start < end)
    matches.push({ start, end, text, runs, font: commonFont(runs) })
  }
  return matches
}

export function readOoxmlDocument(bytes, { resolveListMarkers = false } = {}) {
  const parts = unpack(bytes), doc = xml(parts['word/document.xml'])
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  if (!body) throw problem('文档缺少正文', 422)
  const styles = parts['word/styles.xml'] ? xml(parts['word/styles.xml']).documentElement : null
  const definitions = new Map(children(styles).filter(n => n.localName === 'style').map(n => [attr(n, 'styleId'), n]))
  const defaults = child(styles, 'docDefaults')
  const defaultP = propertyBag(child(child(defaults, 'pPrDefault'), 'pPr'))
  const defaultR = propertyBag(child(child(defaults, 'rPrDefault'), 'rPr'))
  const defaultStyle = [...definitions].find(([, n]) => attr(n, 'type') === 'paragraph' && ['1','true','on'].includes(attr(n, 'default')))?.[0] || 'Normal'
  const styleCache = new Map()
  const styleProperties = (id, stack = new Set()) => {
    if (styleCache.has(id)) return styleCache.get(id)
    if (stack.has(id)) throw problem('样式继承包含循环', 422)
    const node = definitions.get(id)
    if (!node) return { p: {}, r: {} }
    const parent = attr(child(node, 'basedOn'))
    const base = parent ? styleProperties(parent, new Set([...stack, id])) : { p: {}, r: {} }
    const result = { p: merge(base.p, propertyBag(child(node, 'pPr'))), r: merge(base.r, propertyBag(child(node, 'rPr'))) }
    styleCache.set(id, result)
    return result
  }
  const nodes = paragraphNodes(body)
  const tableIndices = new Map(Array.from(body.getElementsByTagNameNS(W, 'tbl')).map((table, index) => [table, index]))
  const cellCache = new Map()
  const ancestor = (node, name) => { for (let p = node.parentNode; p && p !== body; p = p.parentNode) if (p.namespaceURI === W && p.localName === name) return p }
  const tocInstructions = []
  const fields = []
  const isToc = text => /^\s*TOC(?:\s|$)/i.test(text || '')
  const tocContainers = new WeakMap()
  const readMarker = resolveListMarkers && parts['word/numbering.xml'] ? createListMarkerReader(xml(parts['word/numbering.xml']).documentElement) : null
  const paragraphs = nodes.map((node, index) => {
    const direct = propertyBag(child(node, 'pPr')), styleId = direct.pStyle?.val || defaultStyle
    const style = styleProperties(styleId)
    const effective = merge(defaultP, merge(style.p, direct))
    const baseR = merge(defaultR, style.r)
    const markR = merge(baseR, direct.rPr)
    const runs = []
    let offset = 0
    const collect = n => {
      if (n !== node && n.namespaceURI === W && ['p','drawing','pict','del','moveFrom'].includes(n.localName)) return
      if (n.namespaceURI === W && n.localName === 'r') {
        const rPr = propertyBag(child(n, 'rPr')), text = textOf(n)
        const r = merge(merge(baseR, styleProperties(rPr.rStyle?.val).r), rPr)
        if (text) runs.push({ value: { rPr }, font: fontOf(r), effectiveFonts: r.rFonts || {}, text, start: offset, end: offset + text.length })
        offset += text.length
        return
      }
      for (const c of children(n)) collect(c)
    }
    collect(node)
    const text = runs.map(r => r.text).join('')
    const sdt = ancestor(node, 'sdt')
    // 链接目录没有外层 TOC 域，使用目录条目特有的书签与字段识别行。
    const linkedDirectoryEntry = Boolean(sdt && text.includes('\t') &&
      Array.from(node.getElementsByTagNameNS(W,'instrText')).some(field =>
        /^\s*(?:HYPERLINK\s+\\l\s+|PAGEREF\s+)"?_Toc[A-Za-z0-9_]+_WPSOffice_Level[1-4](?:"|\s|$)/iu.test(field.textContent)))
    const loose = []
    let generatedToc = fields.some(field => isToc(field.code))
    const scanFields = item => {
      if (item !== node && item.namespaceURI === W && ['p','drawing','pict','del','moveFrom'].includes(item.localName)) return
      if (item.namespaceURI === W && item.localName === 'fldSimple' && isToc(attr(item, 'instr'))) {
        tocInstructions.push(attr(item, 'instr'))
        generatedToc = true
      }
      if (item.namespaceURI === W && item.localName === 'fldChar') {
        const type = attr(item, 'fldCharType')
        if (type === 'begin') fields.push({ code: '', recorded: false })
        if (type === 'separate' || type === 'end') {
          const field = fields.at(-1)
          if (field && isToc(field.code)) {
            generatedToc = true
            if (!field.recorded) { tocInstructions.push(field.code); field.recorded = true }
          }
          if (type === 'end') fields.pop()
        }
      }
      if (item.namespaceURI === W && item.localName === 'instrText') {
        if (fields.length) fields.at(-1).code += item.textContent || ''
        else loose.push(item.textContent || '')
      }
      for (const entry of children(item)) scanFields(entry)
    }
    scanFields(node)
    if (isToc(loose.join(''))) { tocInstructions.push(loose.join('')); generatedToc = true }
    if (sdt && !generatedToc) {
      if (!tocContainers.has(sdt)) tocContainers.set(sdt, [...sdt.getElementsByTagNameNS(W, 'instrText')].some(n => isToc(n.textContent)))
      generatedToc = tocContainers.get(sdt)
    }
    const spacing = effective.spacing || {}, indent = effective.ind || {}
    const points = n => Number(n || 0) / 20
    const characterIndent = indent.hangingChars !== undefined ? -Number(indent.hangingChars) / 100
      : indent.firstLineChars !== undefined ? Number(indent.firstLineChars) / 100 : undefined
    const hasPointIndent = indent.hanging !== undefined || indent.firstLine !== undefined
    const level = Number(effective.outlineLvl?.val ?? 9)
    const outlineLevel = level >= 0 && level < 9 ? level + 1 : 10
    const format = { alignment: ({center:'Centered',right:'Right',both:'Justified',distribute:'Justified'})[effective.jc?.val] || 'Left',
      leftIndent: points(indent.left ?? indent.start), rightIndent: points(indent.right ?? indent.end),
      firstLineIndent: indent.hanging === undefined ? points(indent.firstLine) : -points(indent.hanging),
      ...(characterIndent !== undefined && (characterIndent !== 0 || !hasPointIndent)
        ? { firstLineIndentChars: characterIndent } : {}),
      spaceBefore: points(spacing.before), spaceAfter: points(spacing.after), lineSpacing: points(spacing.line), outlineLevel }
    const cell = ancestor(node, 'tc')
    let tableNestingLevel = 0
    for (let p = node.parentNode; p && p !== body; p = p.parentNode) if (p.namespaceURI === W && p.localName === 'tbl') tableNestingLevel++
    if (cell && !cellCache.has(cell)) {
      const row = ancestor(cell, 'tr'), table = ancestor(row, 'tbl'), width = child(child(cell, 'tcPr'), 'tcW')
      const header = child(child(row, 'trPr'), 'tblHeader')
      cellCache.set(cell, { tc: cell, tableIndex: tableIndices.get(table), rowIndex: children(table).filter(n => n.localName === 'tr').indexOf(row),
        cellIndex: children(row).filter(n => n.localName === 'tc').indexOf(cell), parentRow: { isHeader: Boolean(header) && enabled(attr(header)) },
        width: attr(width, 'type') === 'dxa' ? Number(attr(width, 'w')) / 20 : 0, text: textOf(cell) })
    }
    const hasDisplayEquation = node.getElementsByTagNameNS(M, 'oMathPara').length > 0
    return { nodeId: `body-${index}`, styleId, styleName: attr(child(definitions.get(styleId), 'name')) || styleId,
      defaultParagraphStyleSize: styleId === defaultStyle ? fontOf(style.r).size : undefined,
      inheritsParagraphStyleSize: runs.some(({value:{rPr}}) => rPr.sz === undefined && styleProperties(rPr.rStyle?.val).r.sz === undefined),
      styleEmphasis: { bold: fontOf(baseR).bold, italic: fontOf(baseR).italic }, generatedToc, linkedDirectoryEntry,
      text, runs, font: commonFont(runs, fontOf(markR)), p: { pPr: direct }, effectivePPr: effective, effectiveMarkFonts: markR.rFonts || {},
      ...format, format, tableNestingLevel, parentTableCell: cellCache.get(cell),
      hasDisplayEquation,
      hasLayoutObject: Boolean(hasDisplayEquation ||
        node.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'anchor').length ||
        node.getElementsByTagNameNS(W, 'object').length || node.getElementsByTagNameNS(W, 'pict').length),
      inlinePictures: [...node.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'inline')],
      listMarker: generatedToc ? undefined : readMarker?.(effective.numPr) }
  })
  const tocs = tocInstructions.map(instruction => {
    const range = /\\o\s+"([1-9])-([1-9])"/iu.exec(instruction)
    return { raw: instruction, omitPageNumbers: /(?:^|\s)\\n(?=\s|$)/iu.test(instruction), outlineStart: Number(range?.[1] ?? 1), outlineEnd: Number(range?.[2] ?? 3),
      styleNames: [], switches: [...instruction.matchAll(/\\([a-z])/gi)].map(match => match[1].toLowerCase()) }
  })
  return { paragraphs, text: paragraphs.map(p => p.text).join('\r'), tocs }
}
