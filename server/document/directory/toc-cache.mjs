import { canonical, digest, problem, unpack, W, xml } from '../package.mjs'
import { locateToc, pageEntries } from './native-toc.mjs'
import { linkedTocCache } from './linked-toc-pages.mjs'
import { zipSync } from 'fflate'
import { encodeXml } from '../word-parts.mjs'
import { validPageLabel } from './page-label.mjs'

const main = 'word/document.xml'
const nodes = (node, name) => [...node.getElementsByTagNameNS(W, name)]
const nameOf = (node, key) => node.getAttributeNS(W, key)

function readCache(doc, bytes) {
  const toc = locateToc(doc)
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
  const anchors = [...entries.keys()]
  return {kind, count:entries.size, anchors, bound:kind === 'native' || [...entries.values()].every(entry => entry.bound), fingerprint:digest(Buffer.from(JSON.stringify({
    anchors, rows:[...rows].map(row => canonical(row,true)),
  })))}
}

export function writeNativeTocPageCache(bytes, pages) {
  const fail = () => problem('无法核对现有目录与提交的页码，未修改文稿。', 422)
  if (!Array.isArray(pages) || !pages.length || pages.length > 1000 || pages.some(entry =>
    !Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !validPageLabel(entry[1]))) throw fail()
  const values = new Map(pages)
  const parts = unpack(bytes), doc = xml(parts[main])
  const {kind, entries} = readCache(doc, bytes)
  if (kind === 'linked' && [...entries.values()].some(entry => !entry.bound)) throw fail()
  if (values.size !== pages.length || entries.size !== values.size || [...entries.keys()].some(name => !values.has(name))) throw fail()

  const original = canonical(doc.documentElement)
  const edits = new Map()
  for (const [name, entry] of entries) {
    const value = values.get(name)
    if (value === entry.cached) continue
    const result = entry.resultNodes
    edits.set(name, result.map(node => node.textContent))
    if (!result.length) {
      const closing = entry.endNode.parentNode
      const run = doc.createElementNS(W, 'w:r')
      const separator = closing.previousSibling
      const properties = Array.from(separator?.childNodes ?? []).find(node => node.namespaceURI === W && node.localName === 'rPr')
      if (properties) run.appendChild(properties.cloneNode(true))
      result.push(run.appendChild(doc.createElementNS(W, 'w:t')))
      closing.parentNode.insertBefore(run, closing)
    }
    result.forEach((node, index) => { node.textContent = index === 0 ? value : '' })
  }
  if (!edits.size) return {bytes, affected:0}

  // 还原回读副本中的页码，确认字段边界、书签和所有其他内容都未变动。
  const output = encodeXml(doc), reopened = xml(output)
  const outputBytes = zipSync({...parts,[main]:output})
  const saved = readCache(reopened, outputBytes)
  if (saved.kind !== kind || saved.entries.size !== values.size) throw fail()
  for (const [name, value] of values) {
    const entry = saved.entries.get(name)
    if (entry?.cached !== value || kind === 'linked' && !entry.bound) throw fail()
    const previous = edits.get(name)
    if (!previous) continue
    if (!previous.length) {
      const inserted = entry.resultNodes[0].parentNode
      inserted.parentNode.removeChild(inserted)
    } else entry.resultNodes.forEach((node, index) => { node.textContent = previous[index] })
  }
  if (canonical(reopened.documentElement) !== original) throw fail()
  return {bytes:outputBytes, affected:edits.size}
}
