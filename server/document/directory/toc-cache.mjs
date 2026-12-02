import { zipSync } from 'fflate'
import { canonical, compareProtectedParts, digest, problem, unpack, W, xml } from '../package.mjs'
import { encodeXml } from '../word-parts.mjs'
import { locateToc, nativeTocFields, pageEntries } from './native-toc.mjs'
import { hasDirectoryTitle, linkedTocCache } from './linked-toc-pages.mjs'
import { validPageLabel } from './page-label.mjs'
import { readCaptionListCache } from '../objects/caption-list-pages.mjs'

const main = 'word/document.xml'
const nodes = (node, name) => [...node.getElementsByTagNameNS(W, name)]
const nameOf = (node, key) => node.getAttributeNS(W, key)

function readCache(doc, bytes, optional = false) {
  const toc = locateToc(doc)
  if (!toc && optional && !hasDirectoryTitle(doc)) return {kind:'none', entries:new Map()}
  if (!toc) return { kind:'linked', entries:linkedTocCache(doc, bytes) }
  return { kind:'native', entries: nativeEntries(doc, toc) }
}

function nativeEntries(doc, toc) {
  const entries = pageEntries(toc)
  const links = toc?.cache.flatMap(row => nodes(row, 'hyperlink').map(link => nameOf(link, 'anchor'))) ?? []
  const bookmarks = Map.groupBy(nodes(doc, 'bookmarkStart'), mark => nameOf(mark, 'name'))
  const endings = Map.groupBy(nodes(doc, 'bookmarkEnd'), mark => nameOf(mark, 'id'))
  // 有些原生目录直接通过 PAGEREF 定位；每一行都必须有可验证的页码域。
  const linkedEntriesMatch = links.length
    ? entries.size === links.length && new Set(links).size === links.length && links.every(name => entries.has(name))
    : entries.size === toc.cache.length
  if (!entries.size || !linkedEntriesMatch || [...entries.keys()].some(name => {
    const marks = bookmarks.get(name)
    return marks?.length !== 1 || endings.get(nameOf(marks[0], 'id'))?.length !== 1 ||
      toc.cache.some(row => row.contains(marks[0]))
  })) throw problem('目录没有完整且唯一的页码域和目标书签', 422)
  return entries
}

function captionEntries(doc, expected) {
  const entries = new Map()
  let unavailable = 0
  for (const field of nativeTocFields(doc).captions) {
    try {
      const region = locateToc(doc, [field])
      const list = nativeEntries(doc, region)
      if ([...list.keys()].some(name => entries.has(name) || expected.has(name)))
        throw problem('图表清单重复引用同一目录书签', 422)
      for (const [name, entry] of list) entries.set(name, entry)
    } catch (error) {
      if (error.status !== 422) throw error
      unavailable++
    }
  }
  return { entries, unavailable }
}

export function inspectNativeCaptionCaches(bytes, excluded = []) {
  const doc = xml(unpack(bytes)[main])
  const { entries, unavailable } = captionEntries(doc, new Set(excluded))
  return { anchors: [...entries.keys()], unavailable }
}

export function validateTocCacheSource(bytes, {optional = false} = {}) {
  const { kind, entries } = readCache(xml(unpack(bytes)[main]), bytes, optional)
  return { kind, anchors:[...entries.keys()] }
}

export function existingTocIdentity(bytes) {
  const doc = xml(unpack(bytes)[main])
  const {kind, entries} = readCache(doc, bytes)
  const rows = new Set()
  for (const entry of entries.values()) {
    let row = entry.resultNodes[0] ?? entry.endNode
    while (row && (row.namespaceURI !== W || row.localName !== 'p')) row = row.parentNode
    if (!row) throw problem('无法确定现有目录条目的段落边界', 422)
    rows.add(row)
  }
  return {kind, count:entries.size, fingerprint:digest(Buffer.from(JSON.stringify({
    anchors:[...entries.keys()], rows:[...rows].map(row => canonical(row,true)),
  })))}
}

function paginationCache(doc, bytes, captionAnchors, {optional, skipDirectory, nativeCaptionAnchors = []}) {
  const {kind,entries} = skipDirectory ? {entries:new Map()} : readCache(doc, bytes, optional)
  const decimalAnchors = kind === 'linked' ? new Set(entries.keys()) : new Set()
  if (captionAnchors.length) {
    for (const [anchor, entry] of readCaptionListCache(doc, captionAnchors)) {
      if (entries.has(anchor)) throw problem('目录和图表清单的书签重复', 422)
      entries.set(anchor, entry)
    }
  }
  if (nativeCaptionAnchors.length) {
    const { entries: native } = captionEntries(doc, new Set(entries.keys()))
    for (const name of nativeCaptionAnchors) {
      if (!native.has(name)) throw problem('原生图表清单的目标已变化', 422)
      entries.set(name, native.get(name))
    }
  }
  return {entries,decimalAnchors}
}

export function writeVerifiedTocCache(bytes, evidence, captionAnchors = [], options = {}) {
  if (evidence?.sourceHash !== digest(bytes)) throw problem('页码证据与当前文档的文件摘要不一致', 409)
  const parts = unpack(bytes)
  const doc = xml(parts[main])
  const { entries, decimalAnchors } = paginationCache(doc, bytes, captionAnchors, options)
  const captionsChecked = captionAnchors.length + (options.nativeCaptionAnchors?.length ?? 0)
  const summary = {checked:entries.size,...(captionsChecked && {captionListChecked:captionsChecked})}
  const labels = evidence.labels
  if (!labels || typeof labels !== 'object' || Array.isArray(labels) ||
      entries.size !== Object.keys(labels).length ||
      [...entries.keys()].some(name => !Object.hasOwn(labels, name) || !validPageLabel(labels[name]) ||
        (decimalAnchors.has(name) && !/^[1-9]\d{0,5}$/u.test(labels[name])))) {
    throw problem('页码证据须覆盖每个目录书签且使用有效的页码', 422)
  }

  const previous = new Map()
  for (const [anchor, { cached, resultNodes, endNode }] of entries) {
    const value = labels[anchor]
    if (value === cached) continue
    previous.set(anchor, resultNodes.map(node => node.textContent))
    if (!resultNodes.length) {
      const endRun = endNode.parentNode
      const run = doc.createElementNS(W, 'w:r')
      const text = doc.createElementNS(W, 'w:t')
      run.appendChild(text)
      endRun.parentNode.insertBefore(run, endRun)
      resultNodes.push(text)
    }
    for (const [index, node] of resultNodes.entries()) node.textContent = index === 0 ? value : ''
  }
  if (!previous.size) return { bytes, changed: 0, ...summary }

  const output = zipSync({ ...parts, [main]: encodeXml(doc) })
  const saved = unpack(output)
  compareProtectedParts(parts, saved, { formatting: false })
  const restored = xml(saved[main])
  const verified = paginationCache(restored, output, captionAnchors, options).entries
  for (const [anchor, { cached, resultNodes }] of verified) {
    if (cached !== labels[anchor]) throw problem('目录页码回读不一致', 422)
    const values = previous.get(anchor)
    if (!values) continue
    if (!values.length) {
      const addedRun = resultNodes[0].parentNode
      addedRun.parentNode.removeChild(addedRun)
    } else {
      for (const [index, node] of resultNodes.entries()) node.textContent = values[index]
    }
  }
  if (canonical(restored.documentElement) !== canonical(xml(parts[main]).documentElement)) {
    throw problem('目录页码更新产生了非目标变化', 422)
  }
  return { bytes: output, changed: previous.size, ...summary }
}
