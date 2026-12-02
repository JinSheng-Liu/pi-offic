import { zipSync } from 'fflate'
import { W, canonical, problem, unpack, xml } from '../package.mjs'
import { validPageLabel } from './page-label.mjs'
import { paragraphNodes, textOf } from '../ooxml-reader.mjs'
import { inspectStructure } from '../structure-read.mjs'
import { encodeXml } from '../word-parts.mjs'

const main = 'word/document.xml'
const elements = node => [...node.childNodes].filter(n => n.nodeType === 1)
const attr = (node, name) => node?.getAttributeNS(W, name)
const is = (node, name) => node?.namespaceURI === W && node.localName === name
const children = (node, name) => elements(node).filter(n => is(n, name))
const text = node => [...node.getElementsByTagNameNS(W, 't')].map(n => n.textContent).join('')
const normalized = value => value.normalize('NFC').replace(/\s+/gu, '')
const tocTitle = /^(?:目录|Contents|TableofContents)$/iu
const linkCode = /^\s*HYPERLINK\s+\\l\s+(?:"(_Toc[A-Za-z0-9_]{1,100})"|(_Toc[A-Za-z0-9_]{1,100}))\s*$/iu
const emptyRow = row => elements(row).every(n => is(n, 'pPr'))
const unsafe = detail => problem(detail || '未找到可刷新的正文原生目录，或现有链接目录的条目、页码边界或书签不明确，未修改。', 422)

export function hasDirectoryTitle(doc) {
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  return paragraphNodes(body).some(paragraph => tocTitle.test(normalized(textOf(paragraph))))
}

function token(run, name) {
  if (!is(run, 'r')) return
  const items = elements(run).filter(n => !is(n, 'rPr'))
  return items.length === 1 && is(items[0], name) ? items[0] : undefined
}
const marker = (run, kind) => attr(token(run, 'fldChar'), 'fldCharType') === kind
const pageCode = name => ` PAGEREF ${name} \\h `

function readRow(row, last, fail) {
  const all = elements(row)
  const [begin, code, separate, title, tab, start, ...suffix] = is(all[0], 'pPr') ? all.slice(1) : all
  const match = linkCode.exec(token(code, 'instrText')?.textContent ?? '')
  if (!match || !marker(begin, 'begin') || !marker(separate, 'separate') || !is(title, 'sdt') || !token(tab, 'tab') || !is(start, 'bookmarkStart')) fail()
  const name = match[1] ?? match[2]
  const titleContent = children(title, 'sdtContent')
  if (titleContent.length !== 1 || !elements(titleContent[0]).length || elements(titleContent[0]).some(run => !token(run, 't'))) fail()
  if (row.getElementsByTagNameNS(W, 'sectPr').length || row.getElementsByTagNameNS(W, 'pPrChange').length || row.getElementsByTagNameNS(W, 'rPrChange').length) fail()
  const existing = marker(suffix[0], 'begin')
  const prefix = existing ? suffix.slice(0, 3) : []
  const [number, ...tail] = suffix.slice(prefix.length)
  const [end, pageEnd, linkEnd, outerEnd] = existing ? tail : [undefined, ...tail]
  const label = token(number, 't')?.textContent?.trim() ?? ''
  if (!(existing ? validPageLabel(label) : /^\d{1,6}$/u.test(label)) || !is(pageEnd, 'bookmarkEnd') ||
      !attr(start, 'id') || attr(start, 'id') !== attr(pageEnd, 'id') || attr(start, 'name') !== name+'Page' ||
      !marker(linkEnd, 'end') || tail.length > (existing ? 4 : 3) || outerEnd && (!last || !is(outerEnd, 'bookmarkEnd')) ||
      existing && (token(prefix[1], 'instrText')?.textContent !== pageCode(name) || !marker(prefix[2], 'separate') || !marker(end, 'end'))) fail()
  return { row, name, label:normalized(text(titleContent[0])), cached:label, number, pageEnd, start, outerEnd, fieldRuns:existing ? [...prefix, end] : [] }
}

function readLinkedToc(doc, bytes, signal) {
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const candidates = children(body, 'sdt').flatMap(block => children(block, 'sdtContent').filter(content => {
    const first = elements(content)[0]
    return is(first, 'p') && tocTitle.test(normalized(text(first)))
  }))
  if (candidates.length !== 1) throw unsafe()
  const content = candidates[0], allRows = elements(content).slice(1)
  if (allRows.at(-1) && emptyRow(allRows.at(-1))) allRows.pop()
  if (!allRows.length || allRows.length > 100 || allRows.some(row => !is(row, 'p'))) throw unsafe()
  const fail = () => { throw unsafe() }
  const rows = allRows.map((row, index) => readRow(row, index === allRows.length - 1, fail))
  const data = inspectStructure(bytes), paragraphs = paragraphNodes(body)
  const byNode = new Map(paragraphs.map((p, index) => [p, data.paragraphs[index]]))
  const starts = [...body.getElementsByTagNameNS(W, 'bookmarkStart')]
  const bookmarks = Map.groupBy(starts, mark => attr(mark, 'name'))
  const startIds = Map.groupBy(starts, mark => attr(mark, 'id'))
  const ends = Map.groupBy([...body.getElementsByTagNameNS(W, 'bookmarkEnd')], mark => attr(mark, 'id'))
  const maxIndex = byNode.get(allRows.at(-1))?.index
  let prior = maxIndex
  if (paragraphs.length !== data.paragraphs.length || !Number.isSafeInteger(prior)) fail()
  let deepest = 0
  for (const row of rows) {
    signal?.throwIfAborted()
    const target = bookmarks.get(row.name), mark = target?.[0], p = byNode.get(mark?.parentNode)
    const level = Number(/_WPSOffice_Level([1-4])$/iu.exec(row.name)?.[1])
    if (target?.length !== 1 || !is(mark?.parentNode, 'p') || mark.parentNode.parentNode !== body) {
      throw unsafe('链接目录的目标书签缺失、重复或位于不支持的结构中。')
    }
    if (!p || p.index <= prior || p.textTruncated || p.role !== 'heading' || p.heading !== level ||
        !row.label || normalized(p.text) !== row.label) {
      throw unsafe('链接目录的条目文字、层级或顺序与目标标题不一致。')
    }
    const id = attr(mark, 'id'), end = ends.get(id), siblings = elements(mark.parentNode)
    if (!id || startIds.get(id)?.length !== 1 || end?.length !== 1 || siblings.indexOf(end[0]) <= siblings.indexOf(mark)) fail()
    deepest = Math.max(deepest, level)
    row.level = level
    prior = p.index
  }
  return { content, rows, startIds, ends, deepest, byNode, firstRow:allRows[0] }
}

export function linkedTocCache(doc, bytes) {
  const { rows } = readLinkedToc(doc, bytes)
  return new Map(rows.map(({ name, number, cached }) => [name, { cached, resultNodes:[token(number, 't')] }]))
}

export function linkedTocTemplateEvidence(doc, bytes) {
  const fields = [...doc.getElementsByTagNameNS(W, 'instrText')]
  if (!fields.some(field => linkCode.test(field.textContent))) return
  try {
    const {rows, deepest} = readLinkedToc(doc, bytes)
    return {levels:deepest, entries:rows.length}
  } catch (error) {
    if (error.status !== 422) throw error
    return {reason:error.message}
  }
}

// WPS exports some TOCs as an SDT containing complete HYPERLINK rows, rather
// than a TOC field. Never rebuild these rows or modify their authored targets.
export async function refreshLinkedTocPages(bytes, levels, signal, trackedParagraphs = []) {
  if (levels !== undefined && ![1, 2, 3, 4].includes(levels)) throw problem('目录显示级数须为 1–4')
  const parts = unpack(bytes), doc = xml(parts[main])
  const { content, rows, startIds, ends, deepest, byNode, firstRow } = readLinkedToc(doc, bytes, signal)
  const fail = () => { throw unsafe() }
  if (levels !== undefined && levels > deepest) throw problem('现有链接目录不能自动补齐缺失级数。',422)
  const removed = levels === undefined ? [] : rows.filter(row=>row.level>levels)
  const kept = rows.filter(row=>!removed.includes(row))
  if (!kept.length || levels !== undefined && !kept.some(row=>row.level===levels)) throw unsafe()
  if (removed.length) {
    const stories=Object.entries(parts).filter(([name])=>/\.(?:xml|rels)$/iu.test(name)).flatMap(([name,bytes])=>{
      const story=name===main?doc:xml(bytes)
      const nodes=[...story.getElementsByTagName('*')]
      const attrs=nodes.flatMap(n=>[...n.attributes]).filter(a=>a.localName!=='name'||!is(a.ownerElement,'bookmarkStart')).map(a=>a.value)
      return [...attrs,story.documentElement.textContent]
    }).map(value=>value.toLowerCase())
    for (const row of removed) {
      const id=attr(row.start,'id'), name=attr(row.start,'name').toLowerCase()
      if (row.outerEnd||row.row.getElementsByTagNameNS(W,'bookmarkStart').length!==1||
          row.row.getElementsByTagNameNS(W,'bookmarkEnd').length!==1||startIds.get(id)?.length!==1||ends.get(id)?.length!==1||
          stories.some(value=>value.includes(name)))
        throw problem('超出级数的目录条目包含书签边界或仍有引用，未删除。',422)
    }
  }
  const original = canonical(doc.documentElement)
  const savedChildren=elements(content).map(node=>node.cloneNode(true))
  for(const row of removed)content.removeChild(row.row)
  const firstIndex=byNode.get(firstRow).index
  const add = (row, before, name, type, value) => {
    const run = doc.createElementNS(W, 'w:r'), field = doc.createElementNS(W, `w:${type}`)
    if (type === 'fldChar') {
      field.setAttributeNS(W, 'w:fldCharType', value)
      if (value === 'begin') field.setAttributeNS(W, 'w:dirty', 'true')
    } else {
      field.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      field.textContent = pageCode(name)
    }
    run.appendChild(field)
    row.insertBefore(run, before)
  }
  const added = kept.filter(row => !row.fieldRuns.length)
  for (const { row, name, number, pageEnd } of added) {
    add(row, number, name, 'fldChar', 'begin')
    add(row, number, name, 'instrText')
    add(row, number, name, 'fldChar', 'separate')
    add(row, pageEnd, name, 'fldChar', 'end')
  }
  const output = added.length || removed.length ? encodeXml(doc) : null
  if (output) {
    const resultDoc = xml(output)
    const outputRows = paragraphNodes(resultDoc.getElementsByTagNameNS(W, 'body')[0])
    for (const [index, expected] of kept.entries()) {
      const row = outputRows[firstIndex+index]
      const actual = readRow(row, index === kept.length - 1, fail)
      if (actual.fieldRuns.length !== 4 || actual.name !== expected.name || actual.label !== expected.label) fail()
      if (!expected.fieldRuns.length) for (const run of actual.fieldRuns) row.removeChild(run)
      if(canonical(row)!==canonical(savedChildren[rows.indexOf(expected)+1]))fail()
    }
    const savedContent=outputRows[firstIndex].parentNode
    const comparison=elements(savedContent)
    const projection=savedChildren.filter((_node,index)=>!removed.includes(rows[index-1]))
    if(comparison.length!==projection.length||comparison.some((node,index)=>canonical(node)!==canonical(projection[index])))fail()
    // Compare the entire story after restoring just the validated directory rows.
    for(const node of comparison)savedContent.removeChild(node)
    for(const node of savedChildren)savedContent.appendChild(resultDoc.importNode(node,true))
    if (canonical(resultDoc.documentElement) !== original) fail()
  }
  signal?.throwIfAborted()
  if (output) parts[main] = output
  const directory = { nativeField:false, resolvedLinks:kept.length, pageFields:kept.length, cachedPageNumbers:kept.length,
    cacheStatus:'retained-unverified', previewDisplay:'not-checked', pageAccuracy:'not-verified',...(removed.length&&{removedEntries:removed.length}) }
  const validation = { status:'passed', directory, checks:['现有目录页码域与唯一标题书签绑定',removed.length?'仅移除无引用的超出级数目录条目，正文保持':'原目录跳转、文字及其余内容保持'],
    limitations:['旧缓存不代表实际重新分页，目录页码尚未核验'] }
  const removedIndices = removed.map(({row}) => byNode.get(row).index)
  const paragraphIndices = Object.fromEntries(trackedParagraphs.filter(index => !removedIndices.includes(index))
    .map(index => [index,index - removedIndices.filter(removed => removed < index).length]))
  return { bytes:output ? zipSync(parts) : bytes, validation, paragraphIndices }
}
