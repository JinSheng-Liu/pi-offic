import { isDeepStrictEqual } from 'node:util'
import { XMLSerializer } from '@xmldom/xmldom'
import { zipSync, strToU8 } from 'fflate'
import { readOoxmlDocument as readEditorDocument, paragraphNodes, textOf } from './ooxml-reader.mjs'
import { ensureChild } from './ooxml-format.mjs'
import { docRels, openWordParts } from './word-parts.mjs'
import { unpack, xml, W, canonical, problem } from './package.mjs'

export const numberingFormats = ['Arabic', 'UpperRoman', 'LowerRoman', 'UpperLetter', 'LowerLetter', 'ChineseCounting']
const ooxmlFormats = { Arabic: 'decimal', UpperRoman: 'upperRoman', LowerRoman: 'lowerRoman', UpperLetter: 'upperLetter', LowerLetter: 'lowerLetter', ChineseCounting: 'chineseCounting' }
const children = node => Array.from(node?.childNodes || []).filter(n => n.nodeType === 1)
const child = (node, name) => children(node).find(n => n.namespaceURI === W && n.localName === name)
const val = (node, key = 'val') => node?.getAttributeNS(W, key)
const encode = doc => new TextEncoder().encode(new XMLSerializer().serializeToString(doc))
const manualPrefix = /^(?:第(?:\d+|[一二三四五六七八九十百千]+)章\s*|[（(](?:\d+|[一二三四五六七八九十百千]+)[）)]\s*|(?:\d+(?:\.\d+)*|[一二三四五六七八九十百千]+)[、.)．]\s*|\d+(?:\.\d+)*\s+)$/u

function effectiveLevel(root, id, index) {
  const num = children(root).find(n => n.localName === 'num' && Number(val(n, 'numId')) === id)
  const override = children(num).find(n => n.localName === 'lvlOverride' && Number(val(n, 'ilvl')) === index)
  const definition = children(root).find(n => n.localName === 'abstractNum' && val(n, 'abstractNumId') === val(child(num, 'abstractNumId')))
  return child(override, 'lvl') || children(definition).find(n => n.localName === 'lvl' && Number(val(n, 'ilvl')) === index)
}

function matchesLevel(level, expected) {
  return val(child(level, 'numFmt')) === ooxmlFormats[expected.numbering]
    && val(child(level, 'lvlText')) === expected.formatString.map(v => typeof v === 'number' ? `%${v + 1}` : v).join('')
    && Number(val(child(level, 'start'))) === (expected.startingNumber ?? 1)
}

export function hasNumberingDefinition(bytes, id, levels) {
  const part = unpack(bytes)['word/numbering.xml']
  if (!part) return false
  const root = xml(part).documentElement
  return levels.every((level, index) => matchesLevel(effectiveLevel(root, id, index), level))
}

function preserveLevelLayout(level, previous) {
  // Automation exposes list indents, but not an absent indent or the suffix.
  // Copy only layout properties; the editor still owns numbering and counters.
  for (const name of ['pPr', 'suff']) {
    const current = child(level, name)
    if (current) level.removeChild(current)
    const original = child(previous, name)
    if (original) level.insertBefore(level.ownerDocument.importNode(original, true),
      child(level, name === 'suff' ? 'lvlText' : 'rPr') || null)
  }
  if (!previous) {
    const suffix = level.ownerDocument.createElementNS(W, 'w:suff')
    suffix.setAttributeNS(W, 'w:val', 'nothing')
    level.insertBefore(suffix, child(level, 'lvlText'))
  }
}

function readPrefixRunProperties(bytes, targets) {
  const doc = xml(unpack(bytes)['word/document.xml'])
  const paragraphs = paragraphNodes(doc.getElementsByTagNameNS(W, 'body')[0])
  const result = new Map()
  for (const [index, item] of targets) {
    if (!item.removePrefix) continue
    const paragraph = paragraphs[index]
    let offset = 0
    for (const run of children(paragraph)) {
      if (run.namespaceURI !== W || run.localName !== 'r') continue
      const text = Array.from(run.getElementsByTagNameNS(W, 't'))
        .map(node => node.textContent || '').join('')
      if (text.length && offset < item.removePrefix.length) {
        result.set(index, child(run, 'rPr')?.cloneNode(true))
        break
      }
      offset += text.length
    }
  }
  return result
}

export function validateNumberingGroups(groups) {
  if (!Array.isArray(groups) || !groups.length || groups.length > 30) throw problem('编号需要1–30个明确分组')
  const used = new Set()
  for (const group of groups) {
    if (!group || Object.keys(group).some(k => !['levels', 'items'].includes(k)) ||
        !Array.isArray(group.levels) || !group.levels.length || group.levels.length > 9 ||
        !Array.isArray(group.items) || !group.items.length || group.items.length > 500) throw problem('编号分组需要1–9层定义和1–500个段落')
    for (const [index, level] of group.levels.entries()) {
      if (!level || Object.keys(level).some(k => !['numbering', 'formatString', 'startingNumber', 'textIndent', 'bulletNumberPictureIndent'].includes(k)) ||
          !numberingFormats.includes(level.numbering) || !Array.isArray(level.formatString) ||
          !level.formatString.length || level.formatString.length > 20 ||
          !level.formatString.includes(index) ||
          level.formatString.some(v => typeof v === 'number' ? !Number.isInteger(v) || v < 0 || v > index : typeof v !== 'string' || v.length > 20 || /[\x00-\x1f%]/u.test(v))) throw problem('编号层级或格式无效；格式数组用0–8引用当前及上级编号')
      if (level.startingNumber !== undefined && (!Number.isInteger(level.startingNumber) || level.startingNumber < 1 || level.startingNumber > 32767)) throw problem('编号起点必须为1–32767')
      for (const key of ['textIndent', 'bulletNumberPictureIndent']) {
        if (level[key] !== undefined && (!Number.isFinite(level[key]) || level[key] < 0 || level[key] > 720)) throw problem('编号缩进需为0–720磅')
      }
    }
    let previous = -1
    for (const item of group.items) {
      if (!item || Object.keys(item).some(k => !['index', 'level', 'removePrefix'].includes(k)) ||
          !Number.isInteger(item.index) || item.index < 0 || !Number.isInteger(item.level) ||
          item.level < 0 || item.level >= group.levels.length) throw problem('编号目标索引或层级无效')
      if (used.has(item.index)) throw problem('编号目标不能重复或属于多个分组')
      if (item.index <= previous) throw problem('每组编号段落须按文档顺序排列')
      if (item.removePrefix !== undefined && (typeof item.removePrefix !== 'string' || item.removePrefix.length > 50 || !manualPrefix.test(item.removePrefix))) throw problem('只能删除明确的手工编号前缀，不能删除标题正文')
      used.add(item.index)
      previous = item.index
    }
  }
}

function add(parent, name, attrs = {}, before = null) {
  const node = parent.ownerDocument.createElementNS(W, `w:${name}`)
  for (const [key, value] of Object.entries(attrs)) node.setAttributeNS(W, `w:${key}`, String(value))
  parent.insertBefore(node, before)
  return node
}

function removePrefix(paragraph, prefix) {
  if (!prefix) return
  let remaining = prefix.length
  for (const run of children(paragraph)) {
    if (remaining === 0) break
    if (run.namespaceURI === W && run.localName === 'pPr') continue
    if (run.namespaceURI !== W || run.localName !== 'r') throw problem('手工编号跨越复杂结构，无法安全移除', 422)
    for (const node of children(run)) {
      if (!remaining) break
      if (node.namespaceURI === W && node.localName === 'rPr') continue
      if (node.namespaceURI !== W || node.localName !== 't') throw problem('手工编号跨越非文字节点，无法安全移除', 422)
      const text = textOf(node)
      const cut = Math.min(remaining, text.length)
      remaining -= cut
      if (cut === text.length) run.removeChild(node)
      else {
        node.textContent = text.slice(cut)
        if (/^\s|\s$/u.test(node.textContent)) node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      }
    }
  }
  if (remaining) throw problem('无法定位完整手工编号', 422)
}

// Write native numbering definitions and bind only the selected paragraphs.
export function applyNativeNumbering(bytes, { groups }, signal) {
  signal?.throwIfAborted()
  validateNumberingGroups(groups)
  const before = readEditorDocument(bytes)
  const targets = new Map(groups.flatMap(g => g.items).map(item => [item.index, item]))
  const prefixStyles = readPrefixRunProperties(bytes, targets)
  for (const [index, item] of targets) {
    const p = before.paragraphs[index]
    if (!p || !p.text.trim()) throw problem('编号目标不存在或为空段落', 422)
    if (item.removePrefix && (!p.text.startsWith(item.removePrefix) || !p.text.slice(item.removePrefix.length).trim())) throw problem('手工编号前缀与当前段落不匹配', 422)
  }
  // A separator belongs to the paragraph layout, not to the number being replaced.
  groups = groups.map(group => ({ ...group, items: group.items.map(item => ({
    ...item, ...(item.removePrefix ? { removePrefix: item.removePrefix.trimEnd() } : {}),
  })) }))
  targets.clear()
  for (const group of groups) for (const item of group.items) targets.set(item.index, item)
  const parts = unpack(bytes)
  const document = xml(parts['word/document.xml'])
  const paragraphs = paragraphNodes(document.getElementsByTagNameNS(W, 'body')[0])
  const existingPart = parts['word/numbering.xml']
  const numbering = xml(existingPart || strToU8(`<w:numbering xmlns:w="${W}"/>`))
  const root = numbering.documentElement
  const nextId = (name, key) => Math.max(name === 'num' ? 0 : -1, ...children(root).filter(n => n.localName === name).map(n => Number(val(n, key)) || 0)) + 1
  const created = []
  for (const group of groups) {
    signal?.throwIfAborted()
    const lists = new Set(group.items.map(item => Number(before.paragraphs[item.index].effectivePPr.numPr?.numId?.val)).filter(id => id > 0))
    if (lists.size > 1) throw problem('不能隐式合并多个已有原生列表，请分别分组', 422)
    const existing = lists.size === 1
    const id = existing ? [...lists][0] : nextId('num', 'numId')
    let num = children(root).find(n => n.localName === 'num' && Number(val(n, 'numId')) === id)
    if (existing) {
      const selected = new Set(group.items.map(item => item.index))
      if (!num || before.paragraphs.some((p, index) => Number(p.effectivePPr.numPr?.numId?.val) === id && !selected.has(index))) throw problem('修改已有原生列表须完整选择该组', 422)
      if (group.items.some(item => item.removePrefix && Number(before.paragraphs[item.index].effectivePPr.numPr?.numId?.val) === id)) throw problem('已有原生列表不能再次删除手工前缀', 422)
    } else {
      const abstractId = nextId('abstractNum', 'abstractNumId')
      const definition = add(root, 'abstractNum', { abstractNumId: abstractId }, children(root).find(n => ['num', 'numIdMacAtCleanup'].includes(n.localName)))
      add(definition, 'multiLevelType', { val: group.levels.length > 1 ? 'multilevel' : 'singleLevel' })
      num = add(root, 'num', { numId: id }, child(root, 'numIdMacAtCleanup'))
      add(num, 'abstractNumId', { val: abstractId })
    }
    for (const [index, format] of group.levels.entries()) {
      const previous = existing ? effectiveLevel(root, id, index) : undefined
      const old = children(num).find(n => n.localName === 'lvlOverride' && Number(val(n, 'ilvl')) === index)
      const override = add(num, 'lvlOverride', { ilvl: index }, old || null)
      if (old) num.removeChild(old)
      const level = add(override, 'lvl', { ilvl: index })
      add(level, 'start', { val: format.startingNumber ?? 1 })
      add(level, 'numFmt', { val: ooxmlFormats[format.numbering] })
      if (child(previous, 'lvlRestart')) level.appendChild(child(previous, 'lvlRestart').cloneNode(true))
      add(level, 'lvlText', { val: format.formatString.map(v => typeof v === 'number' ? `%${v + 1}` : v).join('') })
      add(level, 'lvlJc', { val: val(child(previous, 'lvlJc')) || 'left' })
      if (format.textIndent === undefined && format.bulletNumberPictureIndent === undefined) {
        preserveLevelLayout(level, previous)
      } else {
        const left = Math.round((format.textIndent ?? 0) * 20)
        const marker = Math.round((format.bulletNumberPictureIndent ?? 0) * 20)
        add(add(level, 'pPr'), 'ind', { left, ...(marker > left ? { firstLine: marker - left } : { hanging: left - marker }) })
      }
      const styledTarget = group.items.find(item => prefixStyles.has(item.index))
      const prefixStyle = styledTarget && prefixStyles.get(styledTarget.index)
      if (prefixStyle) {
        const current = child(level, 'rPr')
        if (current) level.removeChild(current)
        level.appendChild(numbering.importNode(prefixStyle, true))
      }
      if (!matchesLevel(level, format)) throw problem('原生编号格式回读校验失败', 422)
    }
    for (const item of group.items) {
      const paragraph = paragraphs[item.index]
      removePrefix(paragraph, item.removePrefix)
      const pr = ensureChild(paragraph, 'pPr')
      if (child(pr, 'numPr')) pr.removeChild(child(pr, 'numPr'))
      const numbering = add(pr, 'numPr', {}, children(pr).find(n => !['pStyle','keepNext','keepLines','pageBreakBefore','framePr','widowControl'].includes(n.localName)))
      add(numbering, 'ilvl', { val: item.level }); add(numbering, 'numId', { val: id })
    }
    created.push({ id, group })
  }
  if (!existingPart) {
    const relationships = openWordParts(parts)
    relationships.register('word/numbering.xml', 'numbering')
    relationships.save()
  }
  parts['word/document.xml'] = encode(document)
  parts['word/numbering.xml'] = encode(numbering)
  const output = Buffer.from(zipSync(parts))
  validateResult(bytes, output, targets, created)
  signal?.throwIfAborted()
  return { bytes: output, affected: targets.size, validation: {
    status: 'passed',
    checks: ['原生列表定义与层级绑定', '手工前缀精确移除，其余文字和字符样式保持', '默认转换保留段落布局及原有编号间隔', '独立分组与编号格式回读验证', '非目标文档部件保持'],
    limitations: ['编号显示、缩进与分页仍需页面验收'],
    visualVerified: false,
  } }
}

function validateResult(source, output, targets, created) {
  const before = readEditorDocument(source), after = readEditorDocument(output)
  if (before.paragraphs.length !== after.paragraphs.length) throw problem('编号改变了段落数量', 422)
  const chars = p => p.runs.flatMap(r => Array.from({ length: r.text.length }, () => ({ font: r.font, fonts: r.effectiveFonts })))
  for (let i = 0; i < before.paragraphs.length; i++) {
    const cut = targets.get(i)?.removePrefix?.length || 0
    if (after.paragraphs[i].text !== before.paragraphs[i].text.slice(cut) ||
        !isDeepStrictEqual(chars(after.paragraphs[i]), chars(before.paragraphs[i]).slice(cut))) throw problem('编号改变了非前缀文字或字符样式', 422)
  }
  const a = unpack(source), b = unpack(output)
  const original = xml(a['word/document.xml']), changed = xml(b['word/document.xml'])
  const ps = doc => [...doc.getElementsByTagNameNS(W, 'p')]
  const oldPs = ps(original), newPs = ps(changed)
  if (oldPs.length !== newPs.length || oldPs.length !== before.paragraphs.length) throw problem('编号暂不支持含独立文本框等多故事结构的目标', 422)
  const w14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
  for (let i = 0; i < oldPs.length; i++) for (const key of ['paraId', 'textId']) {
    if (!oldPs[i].hasAttributeNS(w14, key)) newPs[i].removeAttributeNS(w14, key)
  }
  for (const { id, group } of created) for (const item of group.items) {
    const p = newPs[item.index], old = oldPs[item.index]
    const pr = child(p, 'pPr'), oldPr = child(old, 'pPr')
    const numPr = child(pr, 'numPr')
    if (Number(val(child(numPr, 'numId'))) !== id || Number(val(child(numPr, 'ilvl'))) !== item.level) throw problem('编号列表绑定校验失败', 422)
    const copy = pr.cloneNode(true), oldCopy = oldPr?.cloneNode(true)
    copy.removeChild(child(copy, 'numPr'))
    if (child(oldCopy, 'numPr')) oldCopy.removeChild(child(oldCopy, 'numPr'))
    if ((children(copy).length ? canonical(copy) : '') !== (oldCopy && children(oldCopy).length ? canonical(oldCopy) : '')) throw problem('编号改变了原段落样式或缩进', 422)
    p.parentNode.replaceChild(changed.importNode(old, true), p)
  }
  if (canonical(changed.documentElement) !== canonical(original.documentElement)) throw problem('编号改变了非目标结构', 422)
  // Existing numbering definitions/relationships/content types must survive unchanged.
  const appendOnly = new Set(['word/numbering.xml', docRels, '[Content_Types].xml'])
  for (const [name, bytes] of Object.entries(a)) {
    if (name.endsWith('/') || name === 'word/document.xml') continue
    if (!b[name]) throw problem(`编号丢失原有部件：${name}`, 422)
    if (Buffer.from(bytes).equals(Buffer.from(b[name]))) continue
    if (appendOnly.has(name)) {
      const previous = xml(bytes), next = xml(b[name])
      if (name === 'word/numbering.xml') for (const { id, group } of created) {
        const old = children(previous.documentElement).find(n => n.localName === 'num' && Number(val(n, 'numId')) === id)
        if (!old) continue
        const current = children(next.documentElement).find(n => n.localName === 'num' && Number(val(n, 'numId')) === id)
        const stripped = node => {
          const copy = node.cloneNode(true)
          for (const n of children(copy)) if (n.localName === 'lvlOverride' && Number(val(n, 'ilvl')) < group.levels.length) copy.removeChild(n)
          return canonical(copy)
        }
        if (!current || stripped(current) !== stripped(old)) throw problem('修改编号影响了未指定的原生层级', 422)
        current.parentNode.replaceChild(next.importNode(old, true), current)
      }
      const nodes = children(next.documentElement).map(n => canonical(n))
      if (children(previous.documentElement).some(n => !nodes.includes(canonical(n)))) throw problem(`编号改变原有定义：${name}`, 422)
    } else if (!/\.(xml|rels)$/.test(name) || canonical(xml(bytes).documentElement) !== canonical(xml(b[name]).documentElement)) {
      throw problem(`编号改变非目标部件：${name}`, 422)
    }
  }
}
