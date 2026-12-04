import { canonical, digest, problem, unpack, W, xml } from '../package.ts'
import { locateToc, pageEntries } from './native-toc.ts'
import { linkedTocCache } from './linked-toc-pages.ts'
import { zipSync } from 'fflate'
import { encodeXml } from '../word-parts.ts'
import { validPageLabel } from './toc-layout.ts'
import { boundCaptionListCache } from '../objects/caption-list-pages.ts'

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

function readPageGroups(doc, bytes, {mainDirectory = true, captionLists = false}) {
  const groups = []
  if (mainDirectory) {
    const mainGroup = readCache(doc, bytes)
    if (mainGroup.kind === 'linked' && [...mainGroup.entries.values()].some(entry => !entry.bound)) {
      throw problem('当前目录需要先绑定原生页码字段。',422)
    }
    groups.push(mainGroup)
  }
  if (captionLists) {
    const entries = boundCaptionListCache(doc)
    if (!entries.size) throw problem('当前稿缺少可核对的图表清单页码域。',422)
    groups.push({kind:'caption-lists', entries})
  }
  return groups
}

export function directoryPagePlan(bytes, requested) {
  const doc = xml(unpack(bytes)[main])
  const targets = {mainDirectory:[],captionLists:[]}
  const errors = {}
  for (const name of Object.keys(targets)) {
    if (!requested[name]) continue
    try {
      const [group] = readPageGroups(doc,bytes,{mainDirectory:false,[name]:true})
      targets[name] = [...group.entries.keys()]
    } catch (error) {
      if (error.status !== 422) throw error
      errors[name] = error.message
    }
  }
  const anchors = [...targets.mainDirectory,...targets.captionLists]
  if (anchors.length > 1000 || new Set(anchors).size !== anchors.length) {
    throw problem('当前稿缺少完整且唯一的目录页码字段。',422)
  }
  return {anchors,targets,errors}
}

// 编辑器可以少报无法定位的书签。只保存能够完整回读的目录组。
export function completeDirectoryPageGroups(plan, pages) {
  const fail = () => problem('目录页码结果含无效或重复的书签。',422)
  const allowed = new Set(plan.anchors)
  if (!Array.isArray(pages) || pages.length > allowed.size || pages.some(entry =>
    !Array.isArray(entry) || entry.length !== 2 || !allowed.has(entry[0]) || !validPageLabel(entry[1]))) throw fail()
  const values = new Map(pages)
  if (values.size !== pages.length) throw fail()
  const scope = {}, complete = []
  for (const [name,anchors] of Object.entries(plan.targets)) {
    scope[name] = anchors.length > 0 && anchors.every(anchor => values.has(anchor))
    if (scope[name]) for (const anchor of anchors) complete.push([anchor,values.get(anchor)])
  }
  return {scope,pages:complete}
}

export function writeNativeTocPageCache(bytes, pages, scope = {}) {
  const fail = () => problem('无法核对现有目录与提交的页码，未修改文稿。', 422)
  if (!Array.isArray(pages) || !pages.length || pages.length > 1000 || pages.some(entry =>
    !Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || !validPageLabel(entry[1]))) throw fail()
  const values = new Map(pages)
  const parts = unpack(bytes), doc = xml(parts[main])
  const groups = readPageGroups(doc, bytes, scope)
  const allEntries = groups.flatMap(group => [...group.entries])
  const entries = new Map(allEntries)
  if (entries.size !== allEntries.length || values.size !== pages.length || entries.size !== values.size || [...entries.keys()].some(name => !values.has(name))) throw fail()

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
  const saved = readPageGroups(reopened, outputBytes, scope)
  if (saved.length !== groups.length || saved.some((group,index) => group.kind !== groups[index].kind ||
      group.entries.size !== groups[index].entries.size || [...group.entries.keys()].some(name => !groups[index].entries.has(name)))) throw fail()
  const savedEntries = new Map(saved.flatMap(group => [...group.entries]))
  for (const [name, value] of values) {
    const entry = savedEntries.get(name)
    if (entry?.cached !== value) throw fail()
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
