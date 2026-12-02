import { zipSync } from 'fflate'
import { digest, unpack, xml, M, W } from '../package.mjs'
import { paragraphNodes } from '../ooxml-reader.mjs'
import { encodeXml } from '../word-parts.mjs'

const main = 'word/document.xml'
const space = 'http://www.w3.org/XML/1998/namespace'
const xmlns = 'http://www.w3.org/2000/xmlns/'
const is = (node, ns, name) => node?.namespaceURI === ns && node.localName === name
const content = node => [...node.childNodes].filter(n => n.nodeType !== 3 || n.nodeValue.trim())
const attrs = node => [...node.attributes].filter(a => a.namespaceURI !== xmlns)
const plain = node => attrs(node).length === 0
const val = (node, ns, key) => attrs(node).length === 1 && attrs(node)[0].namespaceURI === ns && attrs(node)[0].localName === key
  ? attrs(node)[0].value : null
const alignments = new Map([['left', 'left'], ['right', 'right'], ['center', 'center'], ['centerGroup', 'center']])

function projection(display) {
  const p = display.parentNode
  if (!is(p, W, 'p') || !plain(display)) return
  // Do not cross a revision, content control or text-box boundary.
  for (let n = p.parentNode; !is(n, W, 'body'); n = n.parentNode) {
    if (n?.namespaceURI !== W || !['tc', 'tr', 'tbl'].includes(n.localName)) return
  }
  const children = content(p), pPr = is(children[0], W, 'pPr') ? children.shift() : null
  if (children.length !== 1 || children[0] !== display || pPr?.getElementsByTagNameNS(W, 'pPrChange').length) return
  const [settings, equation, ...other] = content(display)
  if (other.length || !is(settings, M, 'oMathParaPr') || !plain(settings) || !is(equation, M, 'oMath') || !plain(equation)) return
  const [align] = content(settings)
  const alignment = is(align, M, 'jc') && content(settings).length === 1 && !content(align).length && alignments.get(val(align, M, 'val'))
  if (!alignment) return
  const [run] = content(equation)
  if (content(equation).length !== 1 || !is(run, M, 'r') || !plain(run)) return
  const [mathStyle, wordStyle, textNode, ...extra] = content(run)
  if (extra.length || !is(mathStyle, M, 'rPr') || !plain(mathStyle) || !is(wordStyle, W, 'rPr') || !plain(wordStyle) || !is(textNode, M, 't')) return
  const [style] = content(mathStyle)
  if (content(mathStyle).length !== 1 || !is(style, M, 'sty') || content(style).length || val(style, M, 'val') !== 'p') return
  const [font, color] = content(wordStyle)
  if (content(wordStyle).length !== 2 || !is(font, W, 'rFonts') || !is(color, W, 'color') || content(font).length || content(color).length ||
    attrs(font).length !== 3 || font.getAttributeNS(W, 'hint') !== 'eastAsia' ||
    font.getAttributeNS(W, 'ascii') !== 'Cambria Math' || font.getAttributeNS(W, 'hAnsi') !== 'Cambria Math' ||
    !/^[\da-f]{6}$/iu.test(val(color, W, 'val') ?? '')) return
  const text = textNode.textContent
  if (!text.trim() || text.length > 512 || /[\u0000-\u001f\u007f]/u.test(text) ||
    [...textNode.childNodes].some(n => n.nodeType !== 3 && n.nodeType !== 4) ||
    attrs(textNode).length && val(textNode, space, 'space') !== 'preserve') return
  const jc = pPr ? content(pPr).filter(node => is(node, W, 'jc')) : []
  if (jc.length > 1 || jc[0] && (content(jc[0]).length || !['left','center','right','both','start','end'].includes(val(jc[0], W, 'val')))) return
  return { p, pPr, jc: jc[0], alignment, wordStyle, text }
}

// Local visual diagnostic only. Never use these bytes for editing, commit, page refs or acceptance.
export function prepareFormulaPreview(source) {
  const parts = unpack(source), doc = xml(parts[main])
  const displays = [...doc.getElementsByTagNameNS(M, 'oMathPara')]
  const count = doc.getElementsByTagNameNS(M, 'oMath').length
  const hash = digest(source), projected = []
  if (!displays.length || displays.length > 200) return { hash, bytes: source, projected, unsupported: count }
  const indices = new Map(paragraphNodes(doc.getElementsByTagNameNS(W, 'body')[0]).map((p, i) => [p, i]))
  const make = name => doc.createElementNS(W, `w:${name}`)
  for (const display of displays) {
    const item = projection(display)
    if (!item || !indices.has(item.p)) continue
    const pPr = item.pPr ?? item.p.insertBefore(make('pPr'), display)
    const jc = item.jc ?? pPr.insertBefore(make('jc'), content(pPr).find(n => n.namespaceURI === W &&
      ['textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr'].includes(n.localName)) ?? null)
    jc.setAttributeNS(W, 'w:val', item.alignment)
    const run = make('r'), text = make('t')
    text.setAttributeNS(space, 'xml:space', 'preserve')
    text.textContent = item.text
    run.appendChild(item.wordStyle.cloneNode(true))
    run.appendChild(text)
    item.p.replaceChild(run, display)
    projected.push(indices.get(item.p))
  }
  if (!projected.length) return { hash, bytes: source, projected, unsupported: count }
  parts[main] = encodeXml(doc)
  return { hash, bytes: zipSync(parts), projected, unsupported: count - projected.length }
}
