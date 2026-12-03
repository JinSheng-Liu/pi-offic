import { zipSync } from 'fflate'
import { canonical, problem, unpack, W, xml } from '../package.mjs'
import { attr, child, children, paragraphNodes, textOf } from '../ooxml-reader.mjs'
import { ensureChild } from '../ooxml-format.mjs'
import { WP } from '../objects/object-flow.mjs'
import { splitPictureCaptions } from '../objects/picture-caption-flow.mjs'
import { isNumberedFigureCaption } from '../objects/caption-label.mjs'
import { readStructure } from '../structure-read.mjs'
import { encodeXml } from '../word-parts.mjs'

const main = 'word/document.xml'
const isWord = (node, name) => node?.namespaceURI === W && node.localName === name
const headingPropertyOrder = new Set(['pStyle','keepNext','keepLines'])

function isEmptySpacer(paragraph) {
  if (!isWord(paragraph, 'p') || paragraph.attributes.length) return false
  const properties = child(paragraph, 'pPr')
  return children(paragraph).every(node => node === properties) && children(properties).every(node =>
    (isWord(node, 'rPr') && !children(node).length) ||
    (isWord(node, 'outlineLvl') && attr(node) === '9') ||
    ((isWord(node, 'pageBreakBefore') || isWord(node, 'bidi')) && ['0', 'false', 'off'].includes(attr(node))))
}

function standaloneBreak(paragraph, heading) {
  if (!isWord(heading, 'p') || paragraph.attributes.length) return null
  const nodes = children(paragraph)
  const properties = child(paragraph, 'pPr')
  if (properties && children(properties).some(node => !isWord(node, 'rPr'))) return null
  const marks = nodes.filter(node => isWord(node, 'bookmarkStart'))
  const runs = nodes.filter(node => isWord(node, 'r'))
  if (runs.length !== 1 || nodes.length !== marks.length + 1 + Number(Boolean(properties))) return null
  const tokens = children(runs[0]).filter(node => !isWord(node, 'rPr'))
  if (tokens.length !== 1 || !isWord(tokens[0], 'br') || attr(tokens[0], 'type') !== 'page') return null
  // 仅移动在紧邻标题闭合的书签，保留书签覆盖的标题文字和顺序。
  const endings = children(heading).filter(node => isWord(node, 'bookmarkEnd'))
  if (marks.some(mark => endings.filter(end => attr(end, 'id') === attr(mark, 'id')).length !== 1)) return null
  return marks
}

function normalizeHeadingBreaks(source, data, firstIndex, signal) {
  const parts = unpack(source)
  const doc = xml(parts[main])
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const paragraphs = paragraphNodes(body)
  const topLevel = children(body)
  const indices = new Map(paragraphs.map((paragraph, index) => [paragraph, index]))
  const edits = []
  for (const [position, heading] of topLevel.entries()) {
    signal?.throwIfAborted()
    const index = indices.get(heading)
    if (index === undefined || index < firstIndex || data.paragraphs[index]?.role !== 'heading') continue
    const previous = topLevel[position - 1]
    if (!isWord(previous, 'p')) continue
    const marks = standaloneBreak(previous, heading)
    const properties = child(heading, 'pPr')
    if (!marks || child(heading, 'pPrChange') || child(properties, 'pPrChange') ||
        child(properties, 'sectPr') || child(properties, 'pageBreakBefore')) continue
    // 回读时按顶层块坐标恢复这两段，保证其余内容字节语义不变。
    const spacer = topLevel[position - 2]
    const removed = [previous]
    if (isEmptySpacer(spacer)) removed.unshift(spacer)
    edits.push({position, removed:removed.map(node => node.cloneNode(true)), heading:heading.cloneNode(true)})
    const pPr = properties || doc.createElementNS(W, 'w:pPr')
    if (!properties) heading.insertBefore(pPr, heading.firstChild)
    const breakBefore = doc.createElementNS(W, 'w:pageBreakBefore')
    pPr.insertBefore(breakBefore, children(pPr).find(node => !headingPropertyOrder.has(node.localName)) ?? null)
    const next = pPr.nextSibling
    for (const mark of marks) heading.insertBefore(mark, next)
    for (const paragraph of removed) body.removeChild(paragraph)
  }
  if (!edits.length) return { bytes:source, count:0 }
  const encoded = encodeXml(doc)
  const reopened = xml(encoded)
  const restored = reopened.getElementsByTagNameNS(W, 'body')[0]
  for (const {position, removed, heading} of edits) {
    const node = children(restored)[position - removed.length]
    if (!isWord(node, 'p') || !child(child(node, 'pPr'), 'pageBreakBefore')) throw problem('标题分页回读失败', 422)
    for (const paragraph of removed) restored.insertBefore(reopened.importNode(paragraph, true), node)
    restored.replaceChild(reopened.importNode(heading, true), node)
  }
  if (canonical(reopened.documentElement) !== canonical(xml(parts[main]).documentElement))
    throw problem('标题分页修改影响非目标内容', 422)
  return { bytes:zipSync({...parts,[main]:encoded}), count:edits.length }
}

function keepInlineFigures(source, {data, mainDocument:doc}, firstIndex, minLineTwips, signal) {
  const body = doc.getElementsByTagNameNS(W,'body')[0]
  const paragraphs = paragraphNodes(body)
  const blocks = children(body)
  const indices = new Map(paragraphs.map((paragraph,index) => [paragraph,index]))
  const candidates = new Set(data.captions.filter(c => c.kind === 'figure' && isNumberedFigureCaption(c.text)).map(c => c.index))
  const edits = []
  let original
  for (const [i,picture] of blocks.entries()) {
    signal?.throwIfAborted()
    const caption = blocks[i+1], index = indices.get(picture), next = indices.get(caption)
    if (index === undefined || index < firstIndex || !candidates.has(next) || textOf(picture).trim() ||
        caption.getElementsByTagNameNS(W,'drawing').length || data.paragraphs[next].pagination.pageBreakBefore === true ||
        picture.getElementsByTagNameNS(WP,'inline').length !== 1 ||
        picture.getElementsByTagNameNS(W,'drawing').length !== 1 ||
        ['sectPr','numPr','pPrChange','rPrChange','br','fldChar','fldSimple','instrText','pict','object','ins','del']
          .some(name => picture.getElementsByTagNameNS(W,name).length)) continue
    const info = data.paragraphs[index]
    const old = child(picture,'pPr')
    if (['0','false','off'].includes(attr(child(old,'keepNext')))) continue
    const {rule,rawValue} = info.lineSpacing
    if (!['unspecified','auto','exact','atLeast'].includes(rule) || (rule === 'exact' && !(rawValue > 0))) continue
    if (info.pagination.keepNext === true && (rule === 'atLeast' || rule === 'auto')) continue
    original ??= canonical(doc.documentElement)
    edits.push({index, old:old?.cloneNode(true)})
    const pPr = ensureChild(picture,'pPr')
    ensureChild(pPr,'keepNext').setAttributeNS(W,'w:val','1')
    // 固定行高及缺失行高无法为靠近页边的图片留下可靠空间。
    if (rule === 'exact' || rule === 'unspecified') {
      const spacing = ensureChild(pPr,'spacing')
      spacing.setAttributeNS(W,'w:line',String(rule === 'exact' ? rawValue : minLineTwips))
      spacing.setAttributeNS(W,'w:lineRule','atLeast')
    }
  }
  if (!edits.length) return {bytes:source,count:0}
  const output = encodeXml(doc), reopened = xml(output)
  const saved = paragraphNodes(reopened.getElementsByTagNameNS(W,'body')[0])
  for (const {index,old} of edits) {
    const p = saved[index], pPr = child(p,'pPr')
    if (attr(child(pPr,'keepNext')) !== '1' || canonical(pPr) !== canonical(child(paragraphs[index],'pPr')))
      throw problem('内嵌图片段的分页属性回读失败',422)
    if (old) p.replaceChild(reopened.importNode(old,true),pPr)
    else p.removeChild(pPr)
  }
  if (canonical(reopened.documentElement) !== original) throw problem('图片段分页影响了非目标内容',422)
  return {bytes:zipSync({...unpack(source),[main]:output}),count:edits.length}
}

function splitInlineCaptions(source, structure, firstIndex, pictureLineTwips, signal) {
  const {data, mainDocument} = structure
  const body = mainDocument.getElementsByTagNameNS(W,'body')[0]
  const paragraphs = paragraphNodes(body)
  const targets = data.paragraphs.flatMap(({index,text,numbering,pagination}) => {
    const p = paragraphs[index]
    if (index < firstIndex || p?.parentNode !== body || numbering || pagination.pageBreakBefore === true ||
        !isNumberedFigureCaption(text)) return []
    const inline = [...p.getElementsByTagNameNS(WP,'inline')]
    return inline.length === 1 ? [{index,inline:true,objectHash:canonical(inline[0])}] : []
  })
  let bytes = source, count = 0
  // 从末尾开始，避免新增的图段改变待处理条目索引。
  for (const target of targets.reverse()) {
    signal?.throwIfAborted()
    try {
      bytes = splitPictureCaptions(bytes,[target],signal,{lineTwips:pictureLineTwips}).bytes
      count++
    } catch (error) { if (error.status !== 422) throw error }
  }
  return {bytes,count}
}

function normalizeInlineFigures(source, structure, firstIndex, pictureLineTwips, signal) {
  const split = splitInlineCaptions(source,structure,firstIndex,pictureLineTwips,signal)
  const revised = split.count ? readStructure(split.bytes) : structure
  const kept = keepInlineFigures(split.bytes,revised,firstIndex,pictureLineTwips,signal)
  return {bytes:kept.bytes,count:split.count+kept.count,data:revised.data}
}

export function normalizeTemplatePagination(source, firstIndex, signal, {preservePictureLayout=false, pictureLineTwips=20, inlineOnly=false} = {}) {
  const initial = readStructure(source)
  const { data, mainDocument } = initial
  if (inlineOnly) {
    const result = preservePictureLayout ? {bytes:source,count:0} : normalizeInlineFigures(source, initial, firstIndex, pictureLineTwips, signal)
    return {bytes:result.bytes,affected:result.count,validation:{checks:[`已核验 ${result.count} 张内嵌图片与题注的分页约束`]}}
  }
  if (preservePictureLayout) {
    const {bytes, count} = normalizeHeadingBreaks(source, data, firstIndex, signal)
    return {bytes, affected:count, validation:{checks:[`已核验 ${count} 处标题分页，保留图片布局`]}}
  }
  const root = mainDocument.getElementsByTagNameNS(W, 'body')[0]
  const paragraphs = paragraphNodes(root)
  const indices = new Map(paragraphs.map((node,index) => [node,index]))
  const blocks = new Map(children(root).map((node,index) => [node,index]))
  const figures = new Map(data.captions.filter(caption => caption.kind === 'figure').map(caption => [caption.index, caption]))
  const targets = []
  for (const [objectIndex, anchor] of [...mainDocument.getElementsByTagNameNS(WP, 'anchor')].entries()) {
    const host = anchor.parentNode?.parentNode?.parentNode
    const index = indices.get(host)
    const title = anchor.getElementsByTagNameNS(WP, 'docPr')[0]?.getAttribute('name')
    if (index === undefined || index < firstIndex || !title || host.parentNode !== root ||
        !anchor.getElementsByTagNameNS(WP, 'wrapTopAndBottom').length) continue
    const relativeTo = anchor.getElementsByTagNameNS(WP, 'positionV')[0]?.getAttribute('relativeFrom')
    const next = paragraphs[index + 1]
    // 上一段正文的浮动图会随行距变化偏离题注。只绑定紧邻、无独立图片的正文题注。
    const adjacent = relativeTo === 'paragraph' && data.paragraphs[index]?.role === 'unclassified-text' &&
      next?.parentNode === root && blocks.get(next) === blocks.get(host) + 1 &&
      isNumberedFigureCaption(figures.get(index + 1)?.text ?? '') &&
      !next.getElementsByTagNameNS(W, 'drawing').length
    const sameParagraph = relativeTo === 'page' && data.paragraphs[index]?.role === 'caption'
    if (!sameParagraph && !adjacent) continue
    targets.push({index:index + Number(adjacent),title,objectIndex,objectHash:canonical(anchor),previousParagraph:adjacent})
  }
  let pictures = source
  let pictureCount = 0
  // 各候选单独验证，复杂对象不会阻止其他图片及标题修复。
  for (const target of targets.reverse()) {
    signal?.throwIfAborted()
    try {
      pictures = splitPictureCaptions(pictures, [target], signal).bytes
      pictureCount++
    } catch (error) {
      if (error.status !== 422) throw error
    }
  }
  const revised = pictures === source ? initial : readStructure(pictures)
  const inline = normalizeInlineFigures(pictures, revised, firstIndex, pictureLineTwips, signal)
  const { bytes, count } = normalizeHeadingBreaks(inline.bytes, inline.data, firstIndex, signal)
  return { bytes, affected:pictureCount+inline.count+count, validation:{checks:[
    `已核验 ${count} 处标题分页和 ${pictureCount+inline.count} 张图片与题注的文档流结构`,
  ]} }
}
