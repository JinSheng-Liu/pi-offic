import { posix } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { canonical, problem, unpack, W, xml } from '../package.mjs'
import { sectionNodes } from './nodes.mjs'
import { inspectFooters } from './footer-inspection.mjs'
import { centeredFloatingPage, ordinaryPage, pageParagraphs } from './footer-fields.mjs'
import { ensureChild } from '../ooxml-format.mjs'
import { R, encodeXml, internalStoryPath, openWordParts } from '../word-parts.mjs'

export const sectionNumberFormats = ['hidden', 'decimal', 'upperRoman', 'lowerRoman']
const variants = ['default', 'first', 'even']
const elements = node => [...(node?.childNodes || [])].filter(n => n.nodeType === 1)
const descendants = (node, name) => [...node.getElementsByTagNameNS(W, name)]
const attr = (node, name) => node?.getAttributeNS(W, name)
const enabled = node => Boolean(node && !['0', 'false', 'off'].includes(attr(node, 'val')))
const emptyFooter = strToU8(`<w:ftr xmlns:w="${W}"><w:p/></w:ftr>`)
export function validateSectionPageNumbers(op) {
  if (Object.keys(op).some(k => !['scope', 'sections'].includes(k)) || !Array.isArray(op.sections)
    || !op.sections.length || op.sections.length > 100) throw problem('分节页码需指定 1–100 个现有分节')
  const seen = new Set()
  for (const rule of op.sections) {
    if (!rule || Object.keys(rule).some(k => !['index', 'format', 'start','alignment','startOnly'].includes(k))
      || !Number.isSafeInteger(rule.index) || rule.index < 0 || seen.has(rule.index)
      || !sectionNumberFormats.includes(rule.format)
      || (rule.startOnly !== undefined && (rule.startOnly !== true || rule.start === undefined || rule.alignment !== undefined))
      || (rule.alignment !== undefined && (rule.format==='hidden'||rule.alignment!=='center'))
      || (rule.start !== undefined && (rule.format === 'hidden' || !Number.isInteger(rule.start) || rule.start < 1 || rule.start > 32767))) {
      throw problem('分节页码参数无效：索引不能重复，起点须为 1–32767 的整数')
    }
    seen.add(rule.index)
  }
}

function resolve(sections, parts, rels, kind) {
  const inherited = new Map()
  return sections.map(section => {
    const refs = new Map()
    for (const node of elements(section).filter(n => n.namespaceURI === W && n.localName === `${kind}Reference`)) {
      const variant = attr(node, 'type') || 'default'
      const id = node.getAttributeNS(R, 'id')
      const path = internalStoryPath(rels, id, kind)
      if (!variants.includes(variant) || refs.has(variant) || !parts[path]) throw problem('分节页眉页脚引用无效或重复', 422)
      refs.set(variant, node)
      inherited.set(variant, { id, path })
    }
    return { refs, effective: new Map(inherited) }
  })
}

function pageContainer(p,root) {
  const container=p.parentNode
  if(container===root)return container
  const control=container?.parentNode
  if(container?.namespaceURI===W&&container.localName==='sdtContent'&&control?.namespaceURI===W
    &&control.localName==='sdt'&&control.parentNode===root&&!descendants(control,'dataBinding').length
    &&!descendants(control,'lock').some(n=>['contentLocked','sdtContentLocked'].includes(attr(n,'val'))))return container
  return null
}

function editFooter(bytes, visible, alignment) {
  if (!bytes && !visible) return undefined
  const doc = xml(bytes || emptyFooter), root = doc.documentElement
  const pages = pageParagraphs(root)
  if(visible&&centeredFloatingPage(root,pages))return bytes
  for (const { p, simple, instructions, matches, joined } of pages) {
    const markers = descendants(p, 'fldChar').map(n => attr(n, 'fldCharType'))
    const content = elements(p).filter(n => n.localName !== 'pPr').flatMap(n => n.localName === 'r' ? elements(n) : [n])
    const fieldNodes = content.filter(n => n.localName === 'fldChar')
    const cachedOnly = simple.length
      ? !content.some(n => n.localName === 't' && n.textContent.trim())
      : content.every((n, i) => n.localName !== 't' || !n.textContent.trim()
        || (i > content.indexOf(fieldNodes[1]) && i < content.indexOf(fieldNodes[2])))
    const text = descendants(p, 't').map(n => n.textContent).join('').trim()
    // Refuse mixed fields, numbered lists, tracked content, tables and text boxes.
    const container=pageContainer(p,root)
    const safe = !joined && pages.length === 1 && container && matches.length === 1
      && cachedOnly && ordinaryPage.test(matches[0]) && /^[0-9IVXLCDM]*$/iu.test(text)
      && elements(p).every(n => n.namespaceURI === W && ['pPr','r','fldSimple'].includes(n.localName))
      && !descendants(p, 'numPr').length && !descendants(p, 'pPrChange').length
      && descendants(p, 'r').every(r => elements(r).every(n => n.namespaceURI === W && ['rPr','t','instrText','fldChar'].includes(n.localName)))
      && (simple.length === 1 ? !instructions.length && !markers.length && elements(descendants(p, 'fldSimple')[0]).every(n => n.namespaceURI === W && n.localName === 'r')
        : !simple.length && instructions.length === 1 && markers.join(',') === 'begin,separate,end')
    if (!safe) throw problem('存在混排、嵌套或自带数字格式的 PAGE 域；未修改此分节页码', 422)
    if (!visible) {
      // Only remove the standalone page paragraph; keep any neighboring footer content.
      if (elements(container).length === 1) container.replaceChild(doc.createElementNS(W, 'w:p'), p)
      else container.removeChild(p)
    } else if (alignment && attr(elements(elements(p).find(n=>n.localName==='pPr')).find(n=>n.localName==='jc'),'val')!==alignment) {
      ensureChild(ensureChild(p,'pPr'),'jc').setAttributeNS(W,'w:val',alignment)
      return encodeXml(doc)
    }
  }
  if (pages.length) return visible ? bytes : encodeXml(doc)
  if (!visible) return bytes
  if (elements(root).some(p => p.namespaceURI !== W || p.localName !== 'p'
    || elements(p).some(n => n.namespaceURI !== W || n.localName !== 'pPr'))) {
    throw problem('此页脚已有内容但没有独立 PAGE 域，无法安全决定插入位置', 422)
  }
  const p = doc.createElementNS(W, 'w:p')
  if (elements(root).length === 1 && !elements(root.firstChild).length && root.firstChild?.localName === 'p') root.replaceChild(p, root.firstChild)
  else root.appendChild(p)
  ensureChild(ensureChild(p, 'pPr'), 'jc').setAttributeNS(W, 'w:val', 'center')
  const field = ensureChild(p, 'fldSimple')
  field.setAttributeNS(W, 'w:instr', ' PAGE ')
  field.setAttributeNS(W, 'w:dirty', 'true')
  // No fabricated cached page number; the office renderer calculates it.
  ensureChild(ensureChild(field, 'r'), 't')
  return encodeXml(doc)
}

export function formatSectionPageNumbers(bytes, op, signal, {preflight=false}={}) {
  validateSectionPageNumbers(op)
  signal?.throwIfAborted()
  const parts = unpack(bytes), original = { ...parts }
  const main = 'word/document.xml', doc = xml(parts[main])
  const sections = sectionNodes(doc.getElementsByTagNameNS(W, 'body')[0])
  const rules = new Map(op.sections.map(rule => [rule.index, rule]))
  if ([...rules.keys()].some(i => !sections[i])) throw problem('分节页码索引超出范围；请先检查现有分节，不会自动插入分节', 422)
  const registry = openWordParts(parts)
  const footers = resolve(sections, parts, registry.rels, 'footer')
  const headers = resolve(sections, parts, registry.rels, 'header')
  const settings = parts['word/settings.xml'] && xml(parts['word/settings.xml'])
  const even = enabled(settings && descendants(settings, 'evenAndOddHeaders')[0])
  const originalPageNumbers = op.sections.some(rule=>rule.startOnly) ? inspectFooters(parts,sections) : []
  const effective = new Map(), checks = []
  const relocations = []
  const makeStory = (content, previous) => {
    const dir = previous ? posix.dirname(previous.path) : 'word'
    let i = 1, path
    do { path = posix.join(dir, `piSectionFooter${i++}.xml`) } while (parts[path])
    parts[path] = content
    if (previous) {
      const relPath = part => posix.join(dir, '_rels', `${posix.basename(part)}.rels`)
      if (parts[relPath(previous.path)]) parts[relPath(path)] = parts[relPath(previous.path)]
    }
    return { id: registry.register(path, 'footer'), path }
  }
  sections.forEach((section, index) => {
    signal?.throwIfAborted()
    const rule = rules.get(index)
    const active = new Set(['default', ...(even ? ['even'] : []), ...(enabled(elements(section).find(n => n.namespaceURI === W && n.localName === 'titlePg')) ? ['first'] : [])])
    if (rule?.startOnly) {
      const current = originalPageNumbers[index]
      if (current.format !== rule.format || !current.footers.some(footer=>active.has(footer.type)&&footer.pageFields.length) || current.footers.some(footer=>!footer.valid)) {
        throw problem('分节当前页码格式或页脚无法核实，未修改起点。',422)
      }
      const num = ensureChild(section,'pgNumType')
      num.setAttributeNS(W,'w:start',String(rule.start))
    }
    if (rule && !rule.startOnly && kindHasPage(headers[index].effective, parts, active)) {
      throw problem(`第 ${index + 1} 节页眉已有 PAGE 域，不能安全迁移或隐藏`, 422)
    }
    if (rule && !rule.startOnly && rule.format !== 'hidden') {
      const num = ensureChild(section, 'pgNumType')
      num.setAttributeNS(W, 'w:fmt', rule.format)
      if (rule.start === undefined) num.removeAttributeNS(W, 'start')
      else num.setAttributeNS(W, 'w:start', String(rule.start))
    }
    for (const variant of variants) {
      const previous = footers[index].effective.get(variant)
      const oldRef = footers[index].refs.get(variant)
      let desired = previous
      if (rule && !rule.startOnly && active.has(variant)) {
        try {
          const content = editFooter(previous && parts[previous.path], rule.format !== 'hidden',rule.alignment)
          if (!preflight && content && content !== parts[previous?.path]) desired = makeStory(content, previous)
        } catch(error) {
          if(error.status!==422)throw error
          const floating=previous && descendants(xml(parts[previous.path]),'txbxContent').some(node=>pageParagraphs(node).length)
          throw problem(`第 ${index+1} 节 ${variant} 页脚：${floating?'PAGE 域位于浮动文本框，不能安全改变页码位置或可见性。':error.message}`,422)
        }
      }
      if(preflight)continue
      const current = oldRef ? previous : effective.get(variant)
      if (current?.id !== desired?.id) {
        // An explicit empty footer prevents new content leaking into an unselected section.
        desired ||= makeStory(emptyFooter)
        const ref = oldRef || doc.createElementNS(W, 'w:footerReference')
        if (!oldRef) {
          ref.setAttributeNS(W, 'w:type', variant)
          section.insertBefore(ref, elements(section).find(n => n.namespaceURI !== W || !['headerReference','footerReference'].includes(n.localName)) || null)
        }
        ref.setAttributeNS(R, 'r:id', desired.id)
        relocations.push({index, variant, expected: desired.path})
      }
      effective.set(variant, desired)
    }
    if (rule) checks.push({ index, format: rule.format, start: rule.start, alignment:rule.alignment, startOnly:rule.startOnly, active: [...active] })
  })
  if(preflight)return
  parts[main] = encodeXml(doc)
  registry.save()
  const output = zipSync(parts), reopened = unpack(output)
  const body = xml(reopened[main]).getElementsByTagNameNS(W, 'body')[0]
  const reopenedSections = sectionNodes(body)
  const after = inspectFooters(reopened, reopenedSections)
  if (after.length !== sections.length || checks.some(({index,format,start,alignment,startOnly,active}) => {
    const actual = after[index]
    return format !== 'hidden' && (actual.format !== format || actual.start !== (start === undefined ? null : String(start)))
      || (startOnly ? JSON.stringify(actual.footers)!==JSON.stringify(originalPageNumbers[index].footers) : active.some(type => {
        const fields=actual.footers.find(f=>f.type===type)?.pageFields||[]
        const footer=actual.footers.find(f=>f.type===type)
        if(format!=='hidden'&&footer?.path&&centeredFloatingPage(xml(reopened[footer.path]).documentElement))return false
        return fields.length!==(format==='hidden'?0:1) || Boolean(alignment&&fields[0]?.alignment!==alignment)
      }))
  }) || relocations.some(({index,variant,expected}) => after[index].footers.find(f => f.type === variant)?.path !== expected)) {
    throw problem('分节页码回读不匹配，未保存', 422)
  }
  const prior = xml(original[main]).getElementsByTagNameNS(W, 'body')[0]
  for (const candidate of [prior, body]) for (const section of sectionNodes(candidate)) {
    for (const node of elements(section).filter(n => n.namespaceURI === W && ['footerReference', 'pgNumType'].includes(n.localName))) section.removeChild(node)
  }
  if (canonical(prior) !== canonical(body)) throw problem('分节页码改变了受保护正文或页面结构', 422)
  signal?.throwIfAborted()
  return { bytes: output, affected: checks.length, validation: { status: 'passed',
    checks: ['分节 PAGE 域、编号格式和起点回读验证', '非目标正文与页面结构保持'],
    limitations: ['仅设置已存在的分节；实际页码、连续分节显示及目录页码未核验'] } }
}

function kindHasPage(stories, parts, active) {
  return [...stories].some(([variant, story]) => active.has(variant) && pageParagraphs(xml(parts[story.path]).documentElement).length)
}
