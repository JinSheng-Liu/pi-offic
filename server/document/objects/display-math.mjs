import { zipSync } from 'fflate'
import { DEFAULT_PAGE_GEOMETRY } from '@docx-editor.dev/core/layout'
import { A, W, canonical, digest, problem, unpack, xml } from '../package.mjs'
import { attr, child, children } from '../ooxml-reader.mjs'
import { applyParagraphProperties, ensureChild } from '../ooxml-format.mjs'
import { R, encodeXml, internalStoryPath, openWordParts } from '../word-parts.mjs'
import { readSectionColumns } from '../sections/section-columns.mjs'
import { WP } from './object-flow.mjs'
import { renderDisplayMath } from './display-math-renderer.mjs'

const main = 'word/document.xml'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const XML = 'http://www.w3.org/XML/1998/namespace'
const isWord = (node, name) => node?.namespaceURI === W && node.localName === name

function candidate(paragraph) {
  if (!isWord(paragraph, 'p')) return
  const runs = children(paragraph).filter(node => !isWord(node, 'pPr'))
  const text = runs.flatMap(children).filter(node => isWord(node, 't')).map(node => node.textContent).join('')
  const first = text.indexOf('$$'), last = text.indexOf('$$', first + 2)
  if (first < 0 || last <= first + 2 || text.slice(last + 2).trim()) return
  const source = text.slice(first + 2, last)
  if (!/\\[a-zA-Z]+|[_^=+]/u.test(source)) return
  const plain = runs.every(run => isWord(run, 'r') && children(run).every(node => isWord(node, 'rPr') || isWord(node, 't')))
  const prefix = text.slice(0, first).trimEnd()
  const protectedLayout = children(child(paragraph, 'pPr')).some(node =>
    ['sectPr', 'pPrChange', 'numPr', 'framePr'].includes(node.localName))
  return { runs, prefix, source, safe: plain && !protectedLayout && (!prefix.trim() || /[:：]$/u.test(prefix)) }
}

function occupiedWidth(section) {
  const size = child(section, 'pgSz'), margin = child(section, 'pgMar')
  if (child(section, 'bidi')) return
  const columns = readSectionColumns(section)
  if (columns.count !== 1) return
  const { width: pageWidth, height: pageHeight, margin: defaults } = DEFAULT_PAGE_GEOMETRY
  const points = (node, key, fallback) => Number(attr(node, key) ?? fallback * 20) / 20
  const width = points(size, 'w', pageWidth) - points(margin, 'left', defaults.left) -
    points(margin, 'right', defaults.right) - points(margin, 'gutter', 0)
  const height = points(size, 'h', pageHeight) - points(margin, 'top', defaults.top) - points(margin, 'bottom', defaults.bottom)
  if (width > 0 && height > 0) return { width, height }
}

function append(parent, ns, name, attributes = {}) {
  const node = parent.ownerDocument.createElementNS(ns, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  parent.appendChild(node)
  return node
}

function addFormulaDrawing(paragraph, result, id, relationship, source) {
  const extent = { cx: Math.round(result.width * 12700), cy: Math.round(result.height * 12700) }
  const drawing = append(append(paragraph, W, 'w:r'), W, 'w:drawing')
  const inline = append(drawing, WP, 'wp:inline')
  append(inline, WP, 'wp:extent', extent)
  append(inline, WP, 'wp:docPr', { id, name: `数学公式 ${id}`, descr: `$$${source}$$` })
  const graphic = append(append(inline, A, 'a:graphic'), A, 'a:graphicData', { uri: PIC })
  const picture = append(graphic, PIC, 'pic:pic')
  const identity = append(picture, PIC, 'pic:nvPicPr')
  append(identity, PIC, 'pic:cNvPr', { id, name: `数学公式 ${id}` })
  append(identity, PIC, 'pic:cNvPicPr')
  const fill = append(picture, PIC, 'pic:blipFill')
  append(fill, A, 'a:blip').setAttributeNS(R, 'r:embed', relationship)
  append(append(fill, A, 'a:stretch'), A, 'a:fillRect')
  const shape = append(picture, PIC, 'pic:spPr')
  const transform = append(shape, A, 'a:xfrm')
  append(transform, A, 'a:off', { x: 0, y: 0 })
  append(transform, A, 'a:ext', extent)
  append(append(shape, A, 'a:prstGeom', { prst: 'rect' }), A, 'a:avLst')
}

function replaceFormula(paragraph, target) {
  const properties = ensureChild(paragraph, 'pPr')
  let host = paragraph
  let prefixLeft = target.prefix.length
  if (prefixLeft) {
    host = paragraph.ownerDocument.createElementNS(W, 'w:p')
    paragraph.parentNode.insertBefore(host, paragraph.nextSibling)
    const formulaProperties = properties.cloneNode(true)
    host.appendChild(formulaProperties)
    for (const name of ['pageBreakBefore', 'pBdr', 'outlineLvl', 'rPr']) {
      const node = child(formulaProperties, name)
      if (node) formulaProperties.removeChild(node)
    }
    applyParagraphProperties(properties, { keepNext: true })
  }
  for (const run of target.runs) {
    if (!prefixLeft) { paragraph.removeChild(run); continue }
    for (const node of children(run).filter(item => isWord(item, 't'))) {
      const value = node.textContent.slice(0, prefixLeft)
      node.textContent = value
      prefixLeft -= value.length
      if (/^\s|\s$/u.test(value)) node.setAttributeNS(XML, 'xml:space', 'preserve')
    }
  }
  applyParagraphProperties(ensureChild(host, 'pPr'), {
    alignment: 'Centered', leftIndent: 0, rightIndent: 0, firstLineIndent: 0, keepLines: true, lineSpacingMultiple: 1,
  })
  return host
}

export async function restoreDisplayMath(source, signal, { fontSize = 12, protectedPrefix = 0 } = {}) {
  const parts = unpack(source), document = xml(parts[main])
  const body = document.getElementsByTagNameNS(W, 'body')[0]
  const blocks = children(body)
  const original = canonical(document.documentElement)
  let section = child(body, 'sectPr'), remaining = 0, imageId = 0, attempts = 0
  const candidates = []
  let paragraphIndex = 0
  const indices = new Map(blocks.filter(node => isWord(node, 'p')).map(node => [node, paragraphIndex++]))
  for (let index = blocks.length - 1; index >= 0; index--) {
    const paragraph = blocks[index]
    section = child(child(paragraph, 'pPr'), 'sectPr') ?? section
    if ((indices.get(paragraph) ?? -1) < protectedPrefix) continue
    const target = candidate(paragraph)
    if (target) candidates.push({ paragraph, target, bounds: occupiedWidth(section) })
  }
  if (!candidates.length) return { bytes: source, affected: 0, verification: { converted: 0, remaining: 0 }, validation: { checks: [] } }
  const ids = new Set(Object.entries(parts).filter(([path]) => /^word\/(?:document|header[^/]*|footer[^/]*|footnotes|endnotes)\.xml$/u.test(path))
    .flatMap(([path, value]) => [...(path === main ? document : xml(value)).getElementsByTagNameNS(WP, 'docPr')].map(node => node.getAttribute('id'))))
  const wordParts = openWordParts(parts)
  const edits = []
  for (const { paragraph, target, bounds } of candidates.reverse()) {
    signal?.throwIfAborted()
    if (!target.safe || !bounds || target.source.length > 10000 || attempts >= 64) { remaining++; continue }
    attempts++
    let result
    try { result = await renderDisplayMath(target.source, { ...bounds, fontSize }) }
    catch { remaining++; continue }
    signal?.throwIfAborted()
    const key = digest(result.picture)
    const base = `word/media/studio-math-${key.slice(0, 24)}`
    let path = `${base}.png`, suffix = 0
    while (Object.hasOwn(parts, path) && digest(parts[path]) !== key) path = `${base}-${++suffix}.png`
    const originalParagraph = paragraph.cloneNode(true)
    const relationship = wordParts.register(path, 'image', 'image/png')
    parts[path] = result.picture
    while (ids.has(String(++imageId))) {}
    ids.add(String(imageId))
    const host = replaceFormula(paragraph, target)
    addFormulaDrawing(host, result, imageId, relationship, target.source)
    edits.push({ paragraph, host, originalParagraph, path, relationship, source: target.source })
  }
  const verification = { converted: edits.length, remaining }
  const checks = [`已回读 ${edits.length} 处公式图与原始 LaTeX`]
  if (!edits.length) return { bytes: source, affected: 0, verification, validation: { checks } }
  const current = new Map(children(body).map((node, index) => [node, index]))
  const output = encodeXml(document), readback = xml(output)
  const saved = children(readback.getElementsByTagNameNS(W, 'body')[0])
  wordParts.save()
  const relationships = openWordParts(parts).rels
  for (const edit of edits) {
    const held = saved[current.get(edit.paragraph)], image = saved[current.get(edit.host)]
    const props = image.getElementsByTagNameNS(WP, 'docPr')[0]
    const blip = image.getElementsByTagNameNS(A, 'blip')[0]
    if (canonical(held) !== canonical(edit.paragraph) || canonical(image) !== canonical(edit.host) ||
        props?.getAttribute('descr') !== `$$${edit.source}$$` || blip?.getAttributeNS(R, 'embed') !== edit.relationship ||
        internalStoryPath(relationships, edit.relationship, 'image') !== edit.path) {
      throw problem('公式图或原始源码回读失败', 422)
    }
    if (held !== image) image.parentNode.removeChild(image)
    held.parentNode.replaceChild(readback.importNode(edit.originalParagraph, true), held)
  }
  if (canonical(readback.documentElement) !== original) throw problem('公式转换影响了非目标内容', 422)
  return { bytes: zipSync({ ...parts, [main]: output }), affected: edits.length, verification, validation: { checks } }
}
