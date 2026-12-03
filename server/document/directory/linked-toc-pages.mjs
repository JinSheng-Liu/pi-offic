import { zipSync } from 'fflate'
import { W, canonical, problem, unpack, xml } from '../package.mjs'
import { validPageLabel } from './page-label.mjs'
import { child, paragraphNodes, readOoxmlDocument, textOf } from '../ooxml-reader.mjs'
import { ensureChild } from '../ooxml-format.mjs'
import { readStructure } from '../structure-read.mjs'
import { encodeXml, R } from '../word-parts.mjs'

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
const levelOf = name => Number(/_WPSOffice_Level([1-4])$/iu.exec(name ?? '')?.[1])
const locked = run => /^(?:true|1|on)$/iu.test(attr(token(run, 'fldChar'), 'fldLock') ?? '')
const isRtl = value => value && !['0','false','off','no'].includes(String(value.val))

function readRow(row, last, fail) {
  const all = elements(row)
  const items = is(all[0], 'pPr') ? all.slice(1) : all
  const link = is(items[0], 'hyperlink') ? items[0] : undefined
  const [begin, code, separate] = link ? [] : items
  const match = link ? undefined : linkCode.exec(token(code, 'instrText')?.textContent ?? '')
  if (!link && (!match || !marker(begin, 'begin') || !marker(separate, 'separate'))) fail()
  if (link?.hasAttributeNS(R, 'id') || locked(begin)) fail()
  const name = link ? attr(link, 'anchor') : match[1] ?? match[2]
  if (!/^_Toc[A-Za-z0-9_]{1,100}$/iu.test(name ?? '')) fail()
  const [title, tab, start, ...suffix] = link ? elements(link) : items.slice(3)
  if (!is(title, 'sdt') || !token(tab, 'tab') || !is(start, 'bookmarkStart')) fail()
  const titleContent = children(title, 'sdtContent')
  if (titleContent.length !== 1 || !elements(titleContent[0]).length || elements(titleContent[0]).some(run => !token(run, 't'))) fail()
  if (row.getElementsByTagNameNS(W, 'sectPr').length || row.getElementsByTagNameNS(W, 'pPrChange').length || row.getElementsByTagNameNS(W, 'rPrChange').length) fail()
  const existing = marker(suffix[0], 'begin')
  const prefix = existing ? suffix.slice(0, 3) : []
  const [number, ...tail] = suffix.slice(prefix.length)
  const [end, pageEnd, linkEnd, trailing] = existing ? tail : [undefined, ...tail]
  const outerEnd = link ? items[1] : trailing
  const label = token(number, 't')?.textContent?.trim() ?? ''
  if (!token(number, 't') || !(link && existing && label === '' || (existing ? validPageLabel(label) : /^\d{1,6}$/u.test(label))) ||
      !is(pageEnd, 'bookmarkEnd') || !attr(start, 'id') || attr(start, 'id') !== attr(pageEnd, 'id') || attr(start, 'name') !== name+'Page' ||
      (link ? !existing || tail.length !== 2 || items.length > 2 : !marker(linkEnd, 'end') || tail.length > (existing ? 4 : 3)) ||
      outerEnd && (!last || !is(outerEnd, 'bookmarkEnd')) ||
      existing && (locked(prefix[0]) || token(prefix[1], 'instrText')?.textContent !== pageCode(name) || !marker(prefix[2], 'separate') || !marker(end, 'end'))) fail()
  return { row, name, label:normalized(text(titleContent[0])), cached:label, number, titleRuns:elements(titleContent[0]), pageEnd, start, outerEnd,
    link, legacyRuns:link ? [] : [begin, code, separate, linkEnd], fieldRuns:existing ? [...prefix, end] : [] }
}

function linkedContents(body) {
  if (!body) throw unsafe()
  const candidates = children(body, 'sdt').flatMap(block => children(block, 'sdtContent').filter(content => {
    const first = elements(content)[0]
    return is(first, 'p') && tocTitle.test(normalized(text(first)))
  }))
  if (candidates.length !== 1) throw unsafe()
  const content = candidates[0], allRows = elements(content).slice(1)
  if (allRows.at(-1) && emptyRow(allRows.at(-1))) allRows.pop()
  if (!allRows.length || allRows.length > 100 || allRows.some(row => !is(row, 'p'))) throw unsafe()
  return {content, allRows}
}

function readLinkedToc(doc, bytes, signal) {
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const {content, allRows} = linkedContents(body)
  const fail = () => { throw unsafe() }
  const rows = allRows.map((row, index) => readRow(row, index === allRows.length - 1, fail))
  const {data, sdkParagraphs} = readStructure(bytes), paragraphs = paragraphNodes(body)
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
    const level = levelOf(row.name)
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
    const {ind, bidi} = sdkParagraphs[byNode.get(row.row).index].effectivePPr
    row.logicalIndent = ind?.start !== undefined || ind?.startChars !== undefined || isRtl(bidi)
    row.characterIndent = ind?.leftChars !== undefined
    prior = p.index
  }
  return { content, rows, startIds, ends, deepest, byNode, firstRow:allRows[0] }
}

export function linkedTocCache(doc, bytes) {
  const { rows } = readLinkedToc(doc, bytes)
  return new Map(rows.map(({ name, number, cached, link, fieldRuns }) => [name, {
    cached, bound:Boolean(link) && fieldRuns.length === 4, resultNodes:[token(number, 't')],
  }]))
}

export function linkedTocTemplateEvidence(doc, bytes) {
  const fields = [...doc.getElementsByTagNameNS(W, 'instrText')]
  if (!fields.some(field => linkCode.test(field.textContent) || /^\s*PAGEREF\s+_Toc\w+_WPSOffice_Level[1-4]\s/iu.test(field.textContent))) return
  try {
    const {rows, deepest} = readLinkedToc(doc, bytes)
    return {levels:deepest, entries:rows.length}
  } catch (error) {
    if (error.status !== 422) throw error
    return {reason:error.message}
  }
}

const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const fontSlots = {ascii:'asciiTheme',hAnsi:'hAnsiTheme',eastAsia:'eastAsiaTheme',cs:'cstheme'}

function commonRunFont(runs) {
  const result = {}
  const size = runs[0]?.font.size
  if (inRange(size * 2, 2, 400) && runs.every(run => run.font.size === size)) result.size = size
  for (const [name,theme] of Object.entries(fontSlots)) {
    const font = runs[0]?.effectiveFonts[name]
    if (typeof font === 'string' && font.length && font.length <= 100 &&
        runs.every(run => run.effectiveFonts[name] === font && !run.effectiveFonts[theme])) result[name] = font
  }
  return result
}

function sampleRowLayout(reference) {
  if (!reference) return new Map()
  const doc = xml(unpack(reference)[main]), body = doc.getElementsByTagNameNS(W, 'body')[0]
  let allRows
  try { ({allRows} = linkedContents(body)) }
  catch (error) { if (error.status !== 422) throw error; return new Map() }
  const indices = new Map(paragraphNodes(body).map((row,index) => [row,index]))
  const {paragraphs} = readOoxmlDocument(reference)
  const byLevel = new Map()
  for (const row of allRows) {
    // 样板只提供各级版式；不使用它的页码、标题文字或目标书签。
    const names = [...row.getElementsByTagNameNS(W, 'instrText')]
      .map(field => linkCode.exec(field.textContent)).filter(Boolean).map(match => match[1] ?? match[2])
    if (!names.length) names.push(...children(row, 'hyperlink').filter(link => !link.hasAttributeNS(R,'id')).map(link => attr(link,'anchor')))
    const level = names.length === 1 && levelOf(names[0])
    if (!level || !row.getElementsByTagNameNS(W,'tab').length) return new Map()
    const paragraph = paragraphs[indices.get(row)]
    const {spacing, ind, bidi} = paragraph?.effectivePPr ?? {}
    const {line, lineRule = 'auto'} = spacing ?? {}
    const values = {}
    const runs = paragraph?.runs ?? []
    const tab = runs.findLastIndex(run => /^\t+$/u.test(run.text))
    const titleFont = tab >= 0 ? commonRunFont(runs.slice(0,tab).filter(run => run.text.trim())) : {}
    const pageRuns = tab >= 0 ? runs.slice(tab+1).filter(run => run.text.trim()) : []
    const pageFont = validPageLabel(pageRuns.map(run => run.text).join('').trim()) ? commonRunFont(pageRuns) : {}
    if (Object.keys(titleFont).length) values.titleFont = titleFont
    if (Object.keys(pageFont).length) values.pageFont = pageFont
    if (inRange(line, 1, 14400) && (lineRule === 'auto' ? inRange(line, 240, 2400) : ['exact','atLeast'].includes(lineRule))) {
      values.spacing = {line, lineRule}
    }
    if (ind && !isRtl(bidi) && ind.start === undefined && ind.startChars === undefined) {
      const {left, leftChars} = ind
      if (inRange(leftChars, 0, 10000)) {
        const size = titleFont.size ?? paragraph.font.size
        // 字符单位保留为主值；不支持字符缩进的渲染器可用样板字号对应的点值。
        const fallback = inRange(left, 0, 14400) ? left : leftChars === 0 ? 0 :
          size > 0 && Number.isFinite(size) ? Math.round(leftChars * size / 5) : undefined
        if (inRange(fallback, 0, 14400)) values.ind = {left: fallback, leftChars}
      } else if (leftChars === undefined && inRange(left, 0, 14400)) {
        values.ind = {left, leftChars: null}
      }
    }
    if (!byLevel.has(level)) byLevel.set(level, values)
    else {
      const agreed = byLevel.get(level)
      for (const key of Object.keys(agreed)) {
        if (key === 'titleFont' || key === 'pageFont') {
          for (const name of Object.keys(agreed[key])) {
            if (agreed[key][name] !== values[key]?.[name]) delete agreed[key][name]
          }
          if (!Object.keys(agreed[key]).length) delete agreed[key]
        } else if (JSON.stringify(agreed[key]) !== JSON.stringify(values[key])) delete agreed[key]
      }
    }
  }
  return byLevel
}

function eachLayoutProperty(entry, layout, visit) {
  for (const key of ['spacing','ind']) if (layout[key]) visit(entry.row,'pPr',key,layout[key])
  // 域重算时，渲染器从控制运行继承字号；空缓存运行只保留既有结构。
  for (const [key, runs] of [['titleFont',entry.titleRuns],['pageFont',[entry.number,...entry.fieldRuns]]]) {
    if (!layout[key]) continue
    const {size, ...fonts} = layout[key]
    for (const run of runs) {
      if (size !== undefined) visit(run,'rPr','sz',{val:size*2})
      if (Object.keys(fonts).length) visit(run,'rPr','rFonts',{
        ...fonts, ...Object.fromEntries(Object.keys(fonts).map(name => [fontSlots[name],null])),
      })
    }
  }
}
function needsLayout(entry, layout) {
  let needed = false
  eachLayoutProperty(entry,layout,(node, group, key, values) => {
    const property = child(child(node,group),key)
    needed ||= Object.entries(values).some(([name,value]) =>
      (attr(property,name) || null) !== (value === null ? null : String(value)))
  })
  return needed
}

// 保留目录行和书签，将旧外层链接域改为可包含实时页码域的原生链接。
export async function refreshLinkedTocPages(bytes, levels, signal, trackedParagraphs = [], reference) {
  if (levels !== undefined && ![1, 2, 3, 4].includes(levels)) throw problem('目录显示级数须为 1–4')
  const parts = unpack(bytes), doc = xml(parts[main])
  const { content, rows, startIds, ends, deepest, byNode, firstRow } = readLinkedToc(doc, bytes, signal)
  const sampleLayout = sampleRowLayout(reference)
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
    return run
  }
  function normalizeRow(entry, layout) {
    const { row, name, number, pageEnd, fieldRuns, legacyRuns, link } = entry
    if (!fieldRuns.length) {
      fieldRuns.push(add(row, number, name, 'fldChar', 'begin'),
        add(row, number, name, 'instrText'),
        add(row, number, name, 'fldChar', 'separate'),
        add(row, pageEnd, name, 'fldChar', 'end'))
    }
    if (!link) {
      const [begin, code, separate, linkEnd] = legacyRuns
      const native = doc.createElementNS(W, 'w:hyperlink')
      native.setAttributeNS(W, 'w:anchor', name)
      const items = elements(row), start = items.indexOf(separate) + 1
      row.insertBefore(native, begin)
      for (const item of items.slice(start, items.indexOf(linkEnd))) native.appendChild(item)
      for (const run of [begin, code, separate, linkEnd]) row.removeChild(run)
    }
    // 缓存与排版引擎的页码可能不同，留空让支持页码域的编辑器按自身版式显示。
    token(number, 't').textContent = ''
    eachLayoutProperty(entry,layout,(node, group,key,values) => {
      const element = ensureChild(ensureChild(node,group),key)
      for (const [name,value] of Object.entries(values)) {
        if (value === null) element.removeAttributeNS(W,name)
        else element.setAttributeNS(W,`w:${name}`,String(value))
      }
    })
  }
  const layoutFor = entry => {
    const {ind, ...layout} = sampleLayout.get(entry.level) ?? {}
    // 不覆盖双向、逻辑起始边，或无法用直接点值移除的继承字符缩进。
    const canIndent = ind && !entry.logicalIndent && (ind.leftChars !== null || !entry.characterIndent)
    return {...layout, ...(canIndent && {ind})}
  }
  const layouts = new Map(kept.map(entry => [entry,layoutFor(entry)]))
  const changed = kept.filter(entry => !entry.link || entry.cached || needsLayout(entry,layouts.get(entry)))
  const expectedChildren = savedChildren.filter((_node,index) => !removed.includes(rows[index-1]))
  for (const entry of changed) {
    const saved = savedChildren[rows.indexOf(entry)+1].cloneNode(true)
    normalizeRow(readRow(saved, entry === rows.at(-1), fail), layouts.get(entry))
    expectedChildren[kept.indexOf(entry)+1] = saved
    normalizeRow(entry, layouts.get(entry))
  }
  const output = changed.length || removed.length ? encodeXml(doc) : null
  if (output) {
    const resultDoc = xml(output)
    const outputRows = paragraphNodes(resultDoc.getElementsByTagNameNS(W, 'body')[0])
    for (const [index, expected] of kept.entries()) {
      const actual = readRow(outputRows[firstIndex+index], index === kept.length - 1, fail)
      if (!actual.link || actual.cached || actual.fieldRuns.length !== 4 || actual.name !== expected.name ||
          actual.label !== expected.label || needsLayout(actual,layouts.get(expected))) fail()
    }
    const savedContent=outputRows[firstIndex].parentNode
    const comparison=elements(savedContent)
    if(comparison.length!==expectedChildren.length||comparison.some((node,index)=>canonical(node)!==canonical(expectedChildren[index])))fail()
    // Compare the entire story after restoring just the validated directory rows.
    for(const node of comparison)savedContent.removeChild(node)
    for(const node of savedChildren)savedContent.appendChild(resultDoc.importNode(node,true))
    if (canonical(resultDoc.documentElement) !== original) fail()
  }
  signal?.throwIfAborted()
  if (output) parts[main] = output
  const directory = { nativeField:false, resolvedLinks:kept.length, pageFields:kept.length, cachedPageNumbers:0,
    sampleSpacedEntries:kept.filter(row => layouts.get(row).spacing).length,
    sampleIndentedEntries:kept.filter(row => layouts.get(row).ind).length,
    sampleTypedEntries:kept.filter(row => layouts.get(row).titleFont && layouts.get(row).pageFont).length,
    cacheStatus:'pending-update', previewDisplay:'not-checked', pageAccuracy:'not-verified',...(removed.length&&{removedEntries:removed.length}) }
  const validation = { status:'passed', directory, checks:['现有目录页码域与唯一标题书签绑定',removed.length?'仅移除无引用的超出级数目录条目，正文保持':'原目录跳转、文字及其余内容保持',
    ...(directory.sampleSpacedEntries ? [`已回读核验 ${directory.sampleSpacedEntries} 条样板目录行距`] : []),
    ...(directory.sampleIndentedEntries ? [`已回读核验 ${directory.sampleIndentedEntries} 条样板目录缩进`] : []),
    ...(directory.sampleTypedEntries ? [`已回读核验 ${directory.sampleTypedEntries} 条样板目录字体`] : [])],
    limitations:['页码域由渲染器按实际布局计算，服务端核对的是字段和目标书签'] }
  const removedIndices = removed.map(({row}) => byNode.get(row).index)
  const paragraphIndices = Object.fromEntries(trackedParagraphs.filter(index => !removedIndices.includes(index))
    .map(index => [index,index - removedIndices.filter(removed => removed < index).length]))
  return { bytes:output ? zipSync(parts) : bytes, validation, paragraphIndices }
}
