import { zipSync } from 'fflate'
import { canonical, problem, unpack, W, xml } from '../package.mjs'
import { attr, child, children, paragraphNodes } from '../ooxml-reader.mjs'
import { WP } from '../objects/object-flow.mjs'
import { splitPictureCaptions } from '../objects/picture-caption-flow.mjs'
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

export function normalizeTemplatePagination(source, firstIndex, signal) {
  const { data, mainDocument } = readStructure(source)
  const root = mainDocument.getElementsByTagNameNS(W, 'body')[0]
  const indices = new Map(paragraphNodes(root).map((node,index) => [node,index]))
  const targets = []
  for (const [objectIndex, anchor] of [...mainDocument.getElementsByTagNameNS(WP, 'anchor')].entries()) {
    const host = anchor.parentNode?.parentNode?.parentNode
    const index = indices.get(host)
    const title = anchor.getElementsByTagNameNS(WP, 'docPr')[0]?.getAttribute('name')
    if (index === undefined || index < firstIndex || data.paragraphs[index]?.role !== 'caption' || !title ||
        anchor.getElementsByTagNameNS(WP, 'positionV')[0]?.getAttribute('relativeFrom') !== 'page' ||
        !anchor.getElementsByTagNameNS(WP, 'wrapTopAndBottom').length) continue
    targets.push({index,title,objectIndex,objectHash:canonical(anchor)})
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
  const revised = pictures === source ? data : readStructure(pictures).data
  const { bytes, count } = normalizeHeadingBreaks(pictures, revised, firstIndex, signal)
  return { bytes, affected:pictureCount+count, validation:{checks:[
    `已核验 ${count} 处标题分页和 ${pictureCount} 张图片与题注的文档流结构`,
  ]} }
}
