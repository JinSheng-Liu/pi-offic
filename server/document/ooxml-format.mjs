import { encodeXml } from './word-parts.mjs'
import { zipSync } from 'fflate'
import { unpack, xml, W, problem } from './package.mjs'
import { paragraphNodes, children, child, textOf } from './ooxml-reader.mjs'

const propertyOrder = {
  pPr: 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange',
  rPr: 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange',
  sectPr: 'headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings sectPrChange',
}

export function ensureChild(parent, name) {
  let node = child(parent, name)
  if (!node) {
    node = parent.ownerDocument.createElementNS(W, `w:${name}`)
    const order = propertyOrder[parent.localName]?.split(' ')
    const rank = order?.indexOf(name) ?? -1
    if (rank >= 0) parent.insertBefore(node, children(parent).find(n => n.namespaceURI === W && order.indexOf(n.localName) > rank) || null)
    else if (['pPr','rPr','tcPr','tblPr'].includes(name)) parent.insertBefore(node, parent.firstChild)
    else parent.appendChild(node)
  }
  return node
}
const set = (parent, name, attrs) => {
  const node = ensureChild(parent, name)
  for (const [key, value] of Object.entries(attrs)) node.setAttributeNS(W, `w:${key}`, String(value))
  return node
}

export function applyFontProperties(pr, font = {}) {
  if (font.name || font.latinName) {
    const fonts = ensureChild(pr, 'rFonts')
    if (font.name) {
      fonts.setAttributeNS(W, 'w:eastAsia', font.name)
      fonts.removeAttributeNS(W, 'eastAsiaTheme')
      fonts.setAttributeNS(W, 'w:cs', font.name)
      fonts.removeAttributeNS(W, 'cstheme')
    }
    const latin = font.latinName || font.name
    if (latin) for (const slot of ['ascii', 'hAnsi']) {
      fonts.setAttributeNS(W, `w:${slot}`, latin)
      fonts.removeAttributeNS(W, `${slot}Theme`)
    }
  }
  if (font.size !== undefined) for (const name of ['sz','szCs']) set(pr, name, { val: Math.round(font.size * 2) })
  for (const [key, names] of Object.entries({ bold:['b','bCs'], italic:['i','iCs'], strikeThrough:['strike'], doubleStrikeThrough:['dstrike'] })) {
    if (font[key] !== undefined) for (const name of names) set(pr, name, { val: font[key] ? '1' : '0' })
  }
  if (font.color !== undefined) {
    const color = set(pr, 'color', { val: font.color.replace(/^#/, '') })
    for (const key of ['themeColor','themeTint','themeShade']) color.removeAttributeNS(W, key)
  }
  if (font.underline !== undefined) set(pr, 'u', { val: font.underline.toLowerCase() })
  if (font.subscript !== undefined || font.superscript !== undefined) set(pr, 'vertAlign', { val: font.subscript ? 'subscript' : font.superscript ? 'superscript' : 'baseline' })
}

export function applyParagraphProperties(pr, paragraph = {}) {
  if (paragraph.alignment) set(pr, 'jc', { val: ({Left:'left',Right:'right',Centered:'center',Center:'center',Justified:'both',Justify:'both'})[paragraph.alignment] })
  for (const [key, attribute] of Object.entries({leftIndent:'left',rightIndent:'right',firstLineIndent:'firstLine',firstLineIndentChars:'firstLineChars'})) {
    if (paragraph[key] === undefined) continue
    const node = ensureChild(pr, 'ind')
    if (key === 'firstLineIndent' || key === 'firstLineIndentChars') {
      for (const old of ['firstLine','hanging','firstLineChars','hangingChars']) node.removeAttributeNS(W, old)
      const chars = key === 'firstLineIndentChars'
      const name = paragraph[key] < 0 ? (chars ? 'hangingChars' : 'hanging') : attribute
      node.setAttributeNS(W, `w:${name}`, String(Math.round(Math.abs(paragraph[key]) * (chars ? 100 : 20))))
      // A zero character value cancels a nonzero character indent from the style.
      if (!chars) node.setAttributeNS(W, paragraph[key] < 0 ? 'w:hangingChars' : 'w:firstLineChars', '0')
    } else {
      node.setAttributeNS(W, `w:${attribute}`, String(Math.round(paragraph[key] * 20)))
      node.removeAttributeNS(W, `${attribute}Chars`)
      node.removeAttributeNS(W, key === 'leftIndent' ? 'start' : 'end')
    }
  }
  for (const [key, attribute] of Object.entries({spaceBefore:'before',spaceAfter:'after'})) if (paragraph[key] !== undefined) {
    const node = set(pr, 'spacing', { [attribute]: Math.round(paragraph[key] * 20) })
    node.removeAttributeNS(W, `${attribute}Lines`)
    node.removeAttributeNS(W, `${attribute}Autospacing`)
  }
  for (const [key, rule] of Object.entries({lineSpacing:'exact',lineSpacingAtLeast:'atLeast',lineSpacingMultiple:'auto'})) {
    if (paragraph[key] !== undefined) set(pr, 'spacing', { line: Math.round(paragraph[key] * (rule === 'auto' ? 240 : 20)), lineRule: rule })
  }
  for (const key of ['keepNext','keepLines','widowControl','pageBreakBefore']) if (paragraph[key] !== undefined) set(pr, key, { val: paragraph[key] ? '1' : '0' })
  if (paragraph.outlineLevel !== undefined) set(pr, 'outlineLvl', { val: paragraph.outlineLevel - 1 })
}

export function formatOoxmlParagraphs(bytes, targets, signal) {
  const parts = unpack(bytes), doc = xml(parts['word/document.xml'])
  const paragraphs = paragraphNodes(doc.getElementsByTagNameNS(W, 'body')[0])
  for (const { indices, op } of targets) for (const index of indices) {
    signal?.throwIfAborted()
    const paragraph = paragraphs[index]
    if (!paragraph) throw problem('段落索引超出范围', 422)
    if (op.range) {
      let offset = 0
      for (const run of children(paragraph).filter(n => n.namespaceURI === W && n.localName === 'r')) {
        const length = textOf(run).length, start = offset, end = start + length
        offset = end
        if (end <= op.range.start || start >= op.range.end || !length) continue
        // Split each supported run child without flattening tabs, line breaks or metadata.
        const boundaries = [0, Math.max(0, op.range.start - start), Math.min(length, op.range.end - start), length]
          .filter((v, i, all) => v >= 0 && v <= length && all.indexOf(v) === i).sort((a,b) => a-b)
        for (let i = 0; i < boundaries.length - 1; i++) {
          const from = boundaries[i], to = boundaries[i + 1]
          const copy = run.cloneNode(false)
          if (child(run, 'rPr')) copy.appendChild(child(run, 'rPr').cloneNode(true))
          let position = 0
          for (const node of children(run).filter(n => n.localName !== 'rPr')) {
            const text = textOf(node), stop = position + text.length
            if (stop > from && position < to) {
              const fragment = node.cloneNode(true)
              if (node.localName === 't') {
                fragment.textContent = text.slice(Math.max(0, from-position), Math.min(text.length, to-position))
                fragment.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
              }
              copy.appendChild(fragment)
            }
            position = stop
          }
          if (start + from >= op.range.start && start + to <= op.range.end) applyFontProperties(ensureChild(copy, 'rPr'), op.font)
          paragraph.insertBefore(copy, run)
        }
        paragraph.removeChild(run)
      }
    } else {
      const pr = ensureChild(paragraph, 'pPr')
      applyParagraphProperties(pr, op.paragraph)
      if (op.style) set(pr, 'pStyle', { val: op.style })
      if (op.font) {
        applyFontProperties(ensureChild(pr, 'rPr'), op.font)
        const walk = node => {
          if (node !== paragraph && node.namespaceURI === W && ['p','drawing','pict','del','moveFrom'].includes(node.localName)) return
          if (node.namespaceURI === W && node.localName === 'r') { applyFontProperties(ensureChild(node, 'rPr'), op.font); return }
          for (const n of children(node)) walk(n)
        }
        walk(paragraph)
      }
    }
  }
  parts['word/document.xml'] = encodeXml(doc)
  return Buffer.from(zipSync(parts))
}
