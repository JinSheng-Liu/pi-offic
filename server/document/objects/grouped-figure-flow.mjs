import { zipSync } from 'fflate'
import { A, W, canonical, problem, unpack, xml } from '../package.mjs'
import { attr, child, children, paragraphNodes, textOf } from '../ooxml-reader.mjs'
import { ensureChild } from '../ooxml-format.mjs'
import { encodeXml } from '../word-parts.mjs'
import { readSingleColumnWidthAt } from '../sections/section-columns.mjs'
import { scaledPictureHeight, WP } from './object-flow.mjs'
import { isCaptionLabel } from './caption-label.mjs'

const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
const WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'
const V = 'urn:schemas-microsoft-com:vml'
const main = 'word/document.xml'
const only = (node, ns, name) => {
  const items = children(node).filter(item => item.namespaceURI === ns && item.localName === name)
  return items.length === 1 ? items[0] : undefined
}
const all = (node, ns, name) => [...node.getElementsByTagNameNS(ns, name)]
const is = (node, ns, name) => node?.namespaceURI === ns && node.localName === name
const emptyProperties = p => children(child(p,'pPr')).every(n => is(n,W,'rPr') && !children(n).length)
const dimensions = node => ['cx','cy'].map(key => Number(node?.getAttribute(key)))

function branches(p) {
  if (!is(p,W,'p') || !emptyProperties(p)) return
  const run = only(p,W,'r'), branch = only(run,MC,'AlternateContent')
  if (!branch || children(p).some(n => n !== run && !is(n,W,'pPr')) ||
      children(run).some(n => n !== branch && !(n.namespaceURI === W && ['rPr','lastRenderedPageBreak'].includes(n.localName)))) return
  const choice = only(branch,MC,'Choice'), fallback = only(branch,MC,'Fallback')
  const drawing = only(choice,W,'drawing'), pict = only(fallback,W,'pict')
  const anchor = only(drawing,WP,'anchor')
  if (!anchor || !pict || children(branch).length !== 2 || children(choice).length !== 1 ||
      children(fallback).length !== 1 || children(drawing).length !== 1) return
  return {branch, anchor, pict}
}

function getCaption(p) {
  const candidate = branches(p)
  if (!candidate || !validAnchor(candidate.anchor)) return
  const boxes = all(candidate.branch,W,'txbxContent')
  if (boxes.length !== 2 || canonical(boxes[0]) !== canonical(boxes[1])) return
  const paragraph = only(boxes[0],W,'p')
  if (!paragraph || children(boxes[0]).length !== 1 || children(paragraph).some(n => !is(n,W,'pPr') &&
      (!is(n,W,'r') || children(n).some(c => !is(c,W,'rPr') && !is(c,W,'t')))) || child(child(paragraph,'pPr'),'sectPr')) return
  const label = textOf(paragraph).trim()
  if (/^图/u.test(label) && isCaptionLabel(label)) return paragraph
}

function validAnchor(anchor) {
  return ['0','false'].includes(anchor.getAttribute('behindDoc')) &&
    !['1','true'].includes(anchor.getAttribute('locked')) && !['1','true'].includes(anchor.getAttribute('simplePos')) &&
    only(anchor,WP,'wrapNone') && only(anchor,WP,'positionV')?.getAttribute('relativeFrom') === 'paragraph'
}

function tabOnly(p) {
  if (!is(p,W,'p')) return false
  const contents = children(p), properties = children(child(p,'pPr'))
  return contents.some(n => is(n,W,'r') && children(n).some(item=>is(item,W,'tab'))) &&
    contents.every(n=>is(n,W,'pPr') || is(n,W,'r') && children(n).every(c=>is(c,W,'rPr') || is(c,W,'tab'))) &&
    properties.every(n=>is(n,W,'tabs') || is(n,W,'rPr'))
}

function spacer(p) {
  return is(p,W,'p') && emptyProperties(p) && children(p).every(n=>is(n,W,'pPr')) &&
    [...p.attributes].every(a=>a.namespaceURI===W && /^rsid/u.test(a.localName))
}

export function normalizeGroupedFigures(source, firstIndex, signal) {
  const parts = unpack(source), doc = xml(parts[main]), body = doc.getElementsByTagNameNS(W,'body')[0]
  const blocks = children(body), indices = new Map(paragraphNodes(body).map((p,i)=>[p,i]))
  const edits = []
  const sections = new Map()
  let section = child(body,'sectPr')
  for (const block of blocks.toReversed()) {
    section = child(child(block,'pPr'),'sectPr') ?? section
    sections.set(block,section)
  }
  for (const [pos,host] of blocks.entries()) {
    signal?.throwIfAborted()
    if ((indices.get(host) ?? -1) < firstIndex) continue
    const candidate = branches(host)
    if (!candidate || !validAnchor(candidate.anchor)) continue
    const {anchor,pict} = candidate
    const graphic = only(anchor,A,'graphic'), data = only(graphic,A,'graphicData'), group = only(data,WPG,'wgp')
    const legacy = only(pict,V,'group')
    const transform = only(only(group,WPG,'grpSpPr'),A,'xfrm'), inner = only(transform,A,'ext')
    const extent = only(anchor,WP,'extent')
    if (!group || !legacy || children(pict).length !== 1 || !inner || !extent || transform.attributes.length) continue
    const [width,height] = dimensions(extent)
    const limit = readSingleColumnWidthAt(host,body) * 635
    if (!Number.isSafeInteger(limit) || limit <= 0 || ![width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647) ||
        dimensions(inner).some((n,i)=>n!==[width,height][i]) || limit < width * 0.9) continue
    let next = pos + 1
    const padding = []
    while (next < blocks.length && next-pos <= 32) {
      const node = blocks[next]
      if (spacer(node)) padding.push(node)
      else if (!tabOnly(node)) {
        // 零尺寸连接符没有占位高度，保留它的两个分支和原顺序。
        const other = branches(node), shape = other && only(only(only(other.anchor,A,'graphic'),A,'graphicData'),
          'http://schemas.microsoft.com/office/word/2010/wordprocessingShape','wsp')
        if (!other || !dimensions(only(other.anchor,WP,'extent')).every(n=>n===0) ||
            !only(only(shape,'http://schemas.microsoft.com/office/word/2010/wordprocessingShape','cNvCnPr'),A,'stCxn') &&
            !only(other.pict,V,'line')) break
      }
      next++
    }
    const caption = blocks[next], text = getCaption(caption)
    if (!text) continue
    const w = Math.min(width,limit), h = scaledPictureHeight({widthEmu:width,heightEmu:height},w)
    const hostSection = sections.get(host), margins = child(hostSection,'pgMar')
    const pageHeight = (Number(attr(child(hostSection,'pgSz'),'h')) - Number(attr(margins,'top')) - Number(attr(margins,'bottom'))) * 635
    // 组合图和题注必须在同一版心内容纳。为单行题注留出空间。
    if (sections.get(caption) !== hostSection || !(h + 48 * 12700 < pageHeight)) continue
    const original = host.cloneNode(true)
    const savedCaption = caption.cloneNode(true)
    const inline = doc.createElementNS(WP,'wp:inline')
    for (const node of [extent,inner]) { node.setAttribute('cx',String(w)); node.setAttribute('cy',String(h)) }
    for (const node of children(anchor)) if (node===graphic || node.namespaceURI===WP &&
        ['extent','effectExtent','docPr','cNvGraphicFramePr'].includes(node.localName)) inline.appendChild(node)
    anchor.parentNode.replaceChild(inline,anchor)
    legacy.setAttribute('style',`width:${(w/12700).toFixed(4)}pt;height:${(h/12700).toFixed(4)}pt`)
    const props = ensureChild(host,'pPr'), spacing = ensureChild(props,'spacing')
    ensureChild(props,'keepNext').setAttributeNS(W,'w:val','1')
    spacing.setAttributeNS(W,'w:line','240'); spacing.setAttributeNS(W,'w:lineRule','auto')
    ensureChild(props,'jc').setAttributeNS(W,'w:val','center')
    const placed = text.cloneNode(true)
    ensureChild(ensureChild(placed,'pPr'),'jc').setAttributeNS(W,'w:val','center')
    body.insertBefore(placed,host.nextSibling)
    for (const item of [...padding,caption]) body.removeChild(item)
    edits.push({host,placed,original,savedCaption,next,padding})
  }
  if (!edits.length) return {bytes:source,count:0}
  const output = encodeXml(doc), reopened = xml(output), savedBody = reopened.getElementsByTagNameNS(W,'body')[0]
  const after = new Map(children(body).map((node,i)=>[node,i]))
  const saved = children(savedBody), originals = new Map(edits.map(edit=>[edit.host,edit.original]))
  const captions = new Map(edits.map(edit=>[edit.next,edit.savedCaption]))
  const pads = new Set(edits.flatMap(edit=>edit.padding))
  for (const {host,placed} of edits) {
    if (canonical(saved[after.get(host)])!==canonical(host) || canonical(saved[after.get(placed)])!==canonical(placed))
      throw problem('组合图及题注回读失败',422)
  }
  // 用回读后的非目标块还原原始顺序，核对没有意外修改其他内容。
  for (const node of saved) savedBody.removeChild(node)
  for (const [i,block] of blocks.entries()) {
    const restore = originals.get(block) ?? captions.get(i) ?? (pads.has(block) ? block : saved[after.get(block)])
    if (!restore) throw problem('组合图影响非目标段落',422)
    savedBody.appendChild(reopened.importNode(restore,true))
  }
  if (canonical(reopened.documentElement)!==canonical(xml(parts[main]).documentElement)) throw problem('组合图影响非目标内容',422)
  return {bytes:zipSync({...parts,[main]:output}),count:edits.length}
}
