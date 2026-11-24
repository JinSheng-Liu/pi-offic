import { posix } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { problem, unpack, xml, W, canonical } from './package.mjs'
import { sectionNodes } from './structure.mjs'
import { child, paragraphNodes, textOf } from './ooxml-reader.mjs'
import { applyFontProperties, applyParagraphProperties, ensureChild } from './ooxml-format.mjs'
import { R, openWordParts, internalStoryPath, encodeXml } from './word-parts.mjs'

const layoutKeys = ['titlePage', 'evenAndOddHeaders', 'headerDistanceTwips', 'footerDistanceTwips']
const children = node => Array.from(node?.childNodes || []).filter(n => n.nodeType === 1)

export function validateFurniture(op) {
  const keys = ['scope', 'sectionIndices', 'kind', 'variant', 'text', 'font', 'alignment', ...layoutKeys]
  if (!op || Object.keys(op).some(key => !keys.includes(key)) ||
      !Array.isArray(op.sectionIndices) || !op.sectionIndices.length ||
      new Set(op.sectionIndices).size !== op.sectionIndices.length ||
      op.sectionIndices.some(i => !Number.isInteger(i) || i < 0)) throw problem('页眉页脚范围无效')
  if (['titlePage', 'evenAndOddHeaders'].some(key => op[key] !== undefined && typeof op[key] !== 'boolean') ||
      ['headerDistanceTwips', 'footerDistanceTwips'].some(key => op[key] !== undefined &&
        (!Number.isInteger(op[key]) || op[key] < 0 || op[key] > 31680))) throw problem('页眉页脚布局参数无效')
  if (op.text !== undefined && (typeof op.text !== 'string' || !op.text.trim() || op.text.length > 2000 || /[\r\n]/u.test(op.text))) throw problem('页眉页脚文字需为1–2000字符的单行文字')
  if (op.alignment !== undefined && !['Left', 'Centered', 'Right'].includes(op.alignment)) throw problem('页眉页脚对齐无效')
  if (op.font !== undefined && (!op.font || typeof op.font !== 'object' || Array.isArray(op.font) ||
      !Object.keys(op.font).length || Object.keys(op.font).some(k => !['name', 'size', 'bold', 'italic'].includes(k)) ||
      op.font.name !== undefined && (typeof op.font.name !== 'string' || !op.font.name.trim()) ||
      op.font.size !== undefined && (!Number.isFinite(op.font.size) || op.font.size < 1 || op.font.size > 200) ||
      ['bold', 'italic'].some(k => op.font[k] !== undefined && typeof op.font[k] !== 'boolean'))) throw problem('页眉页脚字体参数无效')
  const story = op.text !== undefined || op.font !== undefined || op.alignment !== undefined
  if (story || op.kind !== undefined || op.variant !== undefined) {
    if (!['header', 'footer'].includes(op.kind) || !['default', 'first', 'even'].includes(op.variant))
      throw problem('请指定有效的页眉页脚类型及变体')
  }
  if (!story && !layoutKeys.some(key => op[key] !== undefined)) throw problem('未指定页眉页脚修改')
}

function canReplaceStory(root) {
  const paragraphs = children(root)
  return paragraphs.length <= 1 && paragraphs.every(p => p.namespaceURI === W && p.localName === 'p' &&
    children(p).every(node => node.namespaceURI === W && (node.localName === 'pPr' ||
      node.localName === 'r' && children(node).every(child => child.namespaceURI === W && ['rPr', 't'].includes(child.localName)))))
}

function protectedStory(root) {
  const tags = ['fldSimple', 'fldChar', 'instrText', 'drawing', 'pict', 'object', 'tbl', 'sdt', 'ins', 'del', 'hyperlink']
  return tags.map(tag => Array.from(root.getElementsByTagNameNS(W, tag), node => canonical(node, true)))
}

function resolveStories(sections, relationships, parts, kind) {
  let inherited = new Map()
  return sections.map(section => {
    const slots = new Map([...inherited].map(([type, story]) => [type, { ...story, inherited: true }]))
    const seen = new Set()
    for (const ref of children(section).filter(node => node.namespaceURI === W && node.localName === `${kind}Reference`)) {
      const type = ref.getAttributeNS(W, 'type')
      const path = internalStoryPath(relationships.rels, ref.getAttributeNS(R, 'id'), kind)
      if (!parts[path] || seen.has(type)) throw problem('页眉页脚部件缺失或引用重复', 422)
      seen.add(type)
      slots.set(type, { path, inherited: false })
    }
    inherited = slots
    return slots
  })
}

function editStory(content, op) {
  const doc = xml(content)
  const root = doc.documentElement
  const before = protectedStory(root)
  const textBefore = textOf(root)
  if (op.text !== undefined) {
    if (!canReplaceStory(root)) throw problem('目标页眉页脚有多段或复杂内容，请仅修改格式', 422)
    const paragraph = ensureChild(root, 'p')
    const run = child(paragraph, 'r') || ensureChild(paragraph, 'r')
    for (const entry of children(paragraph).filter(n => n.localName === 'r' && n !== run)) paragraph.removeChild(entry)
    for (const entry of children(run).filter(n => n.localName === 't')) run.removeChild(entry)
    const text = ensureChild(run, 't')
    text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
    text.textContent = op.text
  }
  const paragraphs = paragraphNodes(root)
  if (!paragraphs.length) throw problem('页眉页脚为空，请先明确需要的文字', 422)
  for (const paragraph of paragraphs) {
    if (op.alignment) applyParagraphProperties(ensureChild(paragraph, 'pPr'), { alignment: op.alignment })
    if (!op.font) continue
    applyFontProperties(ensureChild(ensureChild(paragraph, 'pPr'), 'rPr'), op.font)
    const walk = node => {
      if (node !== paragraph && node.namespaceURI === W && ['p','drawing','pict','del','moveFrom'].includes(node.localName)) return
      if (node.namespaceURI === W && node.localName === 'r') { applyFontProperties(ensureChild(node, 'rPr'), op.font); return }
      for (const entry of children(node)) walk(entry)
    }
    walk(paragraph)
  }
  const encoded = encodeXml(doc)
  const reopened = xml(encoded).documentElement
  if (textOf(reopened) !== (op.text ?? textBefore) || JSON.stringify(before) !== JSON.stringify(protectedStory(reopened))) {
    throw problem('页眉页脚修改改变了受保护的域、对象或文字', 422)
  }
  return encoded
}

export function formatHeaderFooter(bytes, op, signal) {
  validateFurniture(op)
  signal?.throwIfAborted()
  const parts = unpack(bytes)
  const document = xml(parts['word/document.xml'])
  const sections = sectionNodes(document.getElementsByTagNameNS(W, 'body')[0])
  const relationships = openWordParts(parts)
  const selected = new Set(op.sectionIndices)
  const edit = op.text !== undefined || op.font !== undefined || op.alignment !== undefined
  if (op.sectionIndices.some(i => !sections[i])) throw problem('页眉页脚分节超出范围', 422)
  let changedDocument = false
  if (edit) {
    const resolve = () => resolveStories(sections, relationships, parts, op.kind)
    const original = resolve()
    const separate = (index, previous) => {
      const directory = previous ? posix.dirname(previous.path) : 'word'
      let counter = 1, path
      do { path = `${directory}/${op.kind}${counter++}.xml` } while (parts[path])
      const root = op.kind === 'header' ? 'hdr' : 'ftr'
      parts[path] = previous ? parts[previous.path] : strToU8(`<w:${root} xmlns:w="${W}"><w:p/></w:${root}>`)
      if (previous) {
        const relPath = name => posix.join(posix.dirname(name), '_rels', posix.basename(name) + '.rels')
        if (parts[relPath(previous.path)]) parts[relPath(path)] = parts[relPath(previous.path)]
      }
      const ref = document.createElementNS(W, `w:${op.kind}Reference`)
      ref.setAttributeNS(W, 'w:type', op.variant)
      ref.setAttributeNS(R, 'r:id', relationships.register(path, op.kind))
      const section = sections[index]
      const next = children(section).find(node => !['headerReference', ...(op.kind === 'footer' ? ['footerReference'] : [])].includes(node.localName))
      section.insertBefore(ref, next || null)
      changedDocument = true
    }
    for (let i = 1; i < sections.length; i++) {
      const story = original[i].get(op.variant)
      if (!selected.has(i) && selected.has(i - 1) && (!story || story.inherited)) separate(i, story)
    }
    for (const i of [...selected].sort((a, b) => a - b)) {
      const current = resolve()[i].get(op.variant)
      if (!current && op.text === undefined) throw problem('页眉页脚为空，请先明确需要的文字', 422)
      if (!current || current.inherited && !selected.has(i - 1)) separate(i, current)
    }
    const resolved = resolve()
    const selectedPaths = new Set([...selected].map(i => resolved[i].get(op.variant).path))
    if (resolved.some((slots, i) => [...slots].some(([variant, story]) =>
      (!selected.has(i) || variant !== op.variant) && selectedPaths.has(story.path)))) {
      throw problem('目标与其他分节或变体显式共享同一页眉页脚部件，请同时选择这些分节', 422)
    }
    for (const path of selectedPaths) { signal?.throwIfAborted(); parts[path] = editStory(parts[path], op) }
  }
  for (const i of selected) {
    const section = sections[i]
    if (op.titlePage !== undefined) {
      const title = ensureChild(section, 'titlePg')
      title.setAttributeNS(W, 'w:val', op.titlePage ? '1' : '0')
      changedDocument = true
    }
    for (const [key, attr] of [['headerDistanceTwips', 'header'], ['footerDistanceTwips', 'footer']]) if (op[key] !== undefined) {
      const margin = ensureChild(section, 'pgMar')
      for (const [side, fallback] of Object.entries({ top:1440, right:1440, bottom:1440, left:1440, header:720, footer:720, gutter:0 })) {
        if (!margin.hasAttributeNS(W, side)) margin.setAttributeNS(W, `w:${side}`, String(fallback))
      }
      margin.setAttributeNS(W, `w:${attr}`, String(op[key]))
      changedDocument = true
    }
  }
  if (op.evenAndOddHeaders !== undefined) {
    const path = 'word/settings.xml'
    const settings = xml(parts[path] || strToU8(`<w:settings xmlns:w="${W}"/>`))
    ensureChild(settings.documentElement, 'evenAndOddHeaders').setAttributeNS(W, 'w:val', op.evenAndOddHeaders ? '1' : '0')
    if (!parts[path]) relationships.register(path, 'settings')
    parts[path] = encodeXml(settings)
  }
  if (changedDocument) parts['word/document.xml'] = encodeXml(document)
  relationships.save()
  const output = Buffer.from(zipSync(parts))
  unpack(output)
  signal?.throwIfAborted()
  return { bytes: output, affected: op.sectionIndices.length, validation: {
    status: 'passed', checks: ['页眉页脚分节关系与设置回读', ...(edit ? ['目标部件编辑与受保护对象校验'] : [])],
    limitations: ['页面显示需验收'],
    visualVerified: false,
  } }
}
