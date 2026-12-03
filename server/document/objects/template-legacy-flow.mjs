import { zipSync } from 'fflate'
import { A, W, canonical, problem, unpack, xml } from '../package.mjs'
import { attr, child, children, paragraphNodes, textOf } from '../ooxml-reader.mjs'
import { encodeXml } from '../word-parts.mjs'
import { readSectionColumns } from '../sections/section-columns.mjs'
import { flowObjects, flowTarget, scaledPictureHeight, WP } from './object-flow.mjs'
import { isCaptionLabel } from './caption-label.mjs'
import { normalizeGroupedFigures } from './grouped-figure-flow.mjs'

const main = 'word/document.xml'
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'
const VML = 'urn:schemas-microsoft-com:vml'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const one = (node, ns, name) => children(node).find(n => n.namespaceURI === ns && n.localName === name)
const all = (node, ns, name) => [...(node?.getElementsByTagNameNS(ns, name) ?? [])]
const on = (node, key) => ['1', 'true'].includes(node.getAttribute(key))

function append(parent, ns, name, attributes = {}) {
  const node = parent.ownerDocument.createElementNS(ns, name)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value))
  parent.appendChild(node)
  return node
}

function unwrappedForeground(anchor) {
  return ['0', 'false'].includes(anchor.getAttribute('behindDoc')) && !on(anchor, 'locked') &&
    !on(anchor, 'simplePos') && one(anchor, WP, 'wrapNone') &&
    one(anchor, WP, 'positionV')?.getAttribute('relativeFrom') === 'paragraph'
}

function tablePicture(paragraph, table) {
  if (table?.namespaceURI !== W || table.localName !== 'tbl' ||
      !/^(?:表\s*[0-9]+|Table\s+[0-9]+)\s*\S/iu.test(textOf(paragraph).trim()) ||
      all(paragraph, W, 'sectPr').length) return
  const branches = all(paragraph, MC, 'AlternateContent')
  if (branches.length !== 1) return
  const branch = branches[0], run = branch.parentNode
  if (run.parentNode !== paragraph || run.namespaceURI !== W || run.localName !== 'r' ||
      children(run).some(n => n !== branch && (n.namespaceURI !== W || !['rPr','lastRenderedPageBreak'].includes(n.localName)))) return
  const choice = one(branch, MC, 'Choice'), fallback = one(branch, MC, 'Fallback')
  const drawing = child(choice, 'drawing'), anchor = one(drawing, WP, 'anchor')
  const legacy = child(fallback, 'pict'), shape = one(legacy, VML, 'shape')
  if (!anchor || !shape || children(branch).length !== 2 || children(choice).length !== 1 ||
      children(fallback).length !== 1 || children(drawing).length !== 1 || children(legacy).length !== 1 ||
      !unwrappedForeground(anchor) || all(paragraph, WP, 'anchor').length !== 1) return
  const graphic = one(one(anchor, A, 'graphic'), A, 'graphicData')
  const shapeProps = one(one(graphic, WPS, 'wsp'), WPS, 'spPr')
  if (graphic?.getAttribute('uri') !== WPS || !shapeProps ||
      one(shapeProps, A, 'prstGeom')?.getAttribute('prst') !== 'rect' ||
      ['rot','flipH','flipV'].some(key => one(shapeProps, A, 'xfrm')?.hasAttribute(key))) return
  const boxes = all(branch, W, 'txbxContent')
  if (boxes.length !== 2 || canonical(boxes[0]) !== canonical(boxes[1]) ||
      children(boxes[0]).length !== 1 || !children(boxes[0]).every(p => p.namespaceURI === W && p.localName === 'p' &&
        children(p).every(n => n.namespaceURI === W && (n.localName === 'pPr' || n.localName === 'r' &&
          children(n).every(item => item.namespaceURI === W && ['rPr','drawing'].includes(item.localName)))))) return
  const inlines = all(boxes[0], WP, 'inline')
  if (inlines.length !== 1 || all(anchor, A, 'blip').length !== 1) return
  const inline = inlines[0]
  const graphicData = one(one(inline, A, 'graphic'), A, 'graphicData')
  const nativePicture = one(graphicData, PIC, 'pic')
  const blip = one(one(nativePicture, PIC, 'blipFill'), A, 'blip')
  const outer = one(inline, WP, 'extent')
  const xfrm = one(one(nativePicture, PIC, 'spPr'), A, 'xfrm')
  const inner = one(xfrm, A, 'ext')
  if (graphicData?.getAttribute('uri') !== PIC || !blip?.getAttributeNS(R, 'embed') || blip.hasAttributeNS(R, 'link') ||
      !outer || !inner || canonical(blip) !== canonical(all(anchor, A, 'blip')[0]) ||
      ['rot','flipH','flipV'].some(key => xfrm.hasAttribute(key))) return
  const width = Number(outer.getAttribute('cx')), height = Number(outer.getAttribute('cy'))
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647) ||
      Math.abs(Number(inner.getAttribute('cx')) / width - 1) > 0.001 ||
      Math.abs(Number(inner.getAttribute('cy')) / height - 1) > 0.001) return
  return {branch, inline, width, height}
}

function insertTablePicture({branch, inline}, table, width, height) {
  const host = table.ownerDocument.createElementNS(W, 'w:p')
  table.parentNode.insertBefore(host, table.nextSibling)
  const properties = append(host, W, 'w:pPr')
  const spacing = append(properties, W, 'w:spacing')
  spacing.setAttributeNS(W, 'w:line', '240')
  spacing.setAttributeNS(W, 'w:lineRule', 'auto')
  const indent = append(properties, W, 'w:ind')
  for (const key of ['left','right','firstLine','firstLineChars']) indent.setAttributeNS(W, `w:${key}`, '0')
  append(properties, W, 'w:jc').setAttributeNS(W, 'w:val', 'left')
  const picture = inline.cloneNode(true)
  for (const extent of [one(picture, WP, 'extent'), all(picture, A, 'ext').find(e => e.parentNode.localName === 'xfrm')]) {
    extent.setAttribute('cx', String(width))
    extent.setAttribute('cy', String(height))
  }
  append(append(host, W, 'w:r'), W, 'w:drawing').appendChild(picture)
  branch.parentNode.removeChild(branch)
  return host
}

function rewriteTablePictures(source, firstIndex, signal, remove) {
  const parts = unpack(source), doc = xml(parts[main])
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const blocks = children(body), indices = new Map(paragraphNodes(body).map((p,i) => [p,i]))
  const edits = []
  let section = child(body, 'sectPr')
  for (let i = blocks.length - 1; i >= 0; i--) {
    signal?.throwIfAborted()
    const p = blocks[i]
    section = child(child(p, 'pPr'), 'sectPr') ?? section
    if (p.namespaceURI !== W || p.localName !== 'p' || (indices.get(p) ?? -1) < firstIndex) continue
    const table = blocks[i+1], target = tablePicture(p, table)
    if (!target) continue
    if (remove) {
      if (!all(table, W, 'tc').some(cell => textOf(cell).trim())) continue
      const original = p.cloneNode(true)
      target.branch.parentNode.removeChild(target.branch)
      edits.push({p, original})
      continue
    }
    if (!section || readSectionColumns(section).count !== 1 || child(section, 'bidi')) continue
    const page = child(section, 'pgSz'), margin = child(section, 'pgMar')
    const widthLimit = (Number(attr(page, 'w')) - Number(attr(margin, 'left')) - Number(attr(margin, 'right')) - Number(attr(margin, 'gutter') ?? 0)) * 635
    const heightLimit = (Number(attr(page, 'h')) - Number(attr(margin, 'top')) - Number(attr(margin, 'bottom'))) * 635
    if (!(widthLimit > 0 && heightLimit > 0)) continue
    const width = Math.min(widthLimit, target.width)
    const height = scaledPictureHeight({widthEmu:target.width,heightEmu:target.height}, width)
    if (height >= heightLimit) continue
    const original = p.cloneNode(true), added = insertTablePicture(target, table, width, height)
    edits.push({p, original, added})
  }
  if (!edits.length) return {bytes:source,count:0}
  const output = encodeXml(doc), reread = xml(output)
  const saved = children(reread.getElementsByTagNameNS(W, 'body')[0])
  const current = new Map(children(body).map((node,i) => [node,i]))
  for (const {p, original, added} of edits) {
    const caption = saved[current.get(p)], image = added && saved[current.get(added)]
    if (canonical(caption) !== canonical(p) || added && canonical(image) !== canonical(added)) throw problem('表格图片回读失败', 422)
    caption.parentNode.replaceChild(reread.importNode(original,true), caption)
    if (image) image.parentNode.removeChild(image)
  }
  if (canonical(reread.documentElement) !== canonical(xml(parts[main]).documentElement)) throw problem('表格图片调整影响非目标内容',422)
  return {bytes:zipSync({...parts,[main]:output}),count:edits.length}
}

export function normalizeLegacyObjectFlow(source, firstIndex, signal, {removeTableCaptionPictures=false}={}) {
  const groups = normalizeGroupedFigures(source,firstIndex,signal)
  const {bytes, count} = rewriteTablePictures(groups.bytes,firstIndex,signal,removeTableCaptionPictures)
  const doc = xml(unpack(bytes)[main]), body = doc.getElementsByTagNameNS(W,'body')[0]
  const indices = new Map(paragraphNodes(body).map((p,i) => [p,i]))
  const targets = all(doc,WP,'anchor').flatMap((anchor,index) => {
    signal?.throwIfAborted()
    if (!unwrappedForeground(anchor)) return []
    const host = anchor.parentNode?.parentNode?.parentNode?.parentNode?.parentNode
    if ((indices.get(host) ?? -1) < firstIndex || host.parentNode !== body) return []
    const pictures = all(host, WP, 'inline')
    if (pictures.length !== 1 || ['0','false','off'].includes(attr(child(child(host,'pPr'),'keepNext')))) return []
    const pictureHeight = Number(one(pictures[0], WP, 'extent')?.getAttribute('cy'))
    const vertical = one(one(anchor, WP, 'positionV'), WP, 'posOffset')
    if (!(pictureHeight > 0 && vertical && Number(vertical.textContent) >= pictureHeight)) return []
    try {
      const target = flowTarget(anchor, 'captionInFlow')
      return target.paragraphs.some(p => /^图/u.test(textOf(p).trim()) && isCaptionLabel(textOf(p))) ? [index] : []
    } catch (error) {
      if (error.status !== 422) throw error
      return []
    }
  })
  const result = targets.length ? flowObjects(bytes,{objectIndices:targets,objectLayout:'captionInFlow'},signal,{keepPictureWithCaption:true}) : {bytes}
  const tablePictures = removeTableCaptionPictures ? `已移除 ${count} 处表题截图引用，保留可编辑表格和媒体部件` : `已将 ${count} 张表格图片移入文档流`
  return {bytes:result.bytes,affected:count+targets.length+groups.count,
    verification:{removedTableCaptionPictures:removeTableCaptionPictures ? count : 0},
    validation:{checks:[tablePictures,`已将 ${targets.length} 处浮动题注和 ${groups.count} 组可编辑图形移入文档流`]}}
}
