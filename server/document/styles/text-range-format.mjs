import { zipSync } from 'fflate'
import { readOoxmlDocument, findTextRanges, paragraphNodes } from '../ooxml-reader.mjs'
import { formatOoxmlParagraphs } from '../ooxml-format.mjs'
import { encodeXml } from '../word-parts.mjs'
import { unpack, xml, W, canonical, compareProtected, problem } from '../package.mjs'
import { validateOperations } from '../rules.mjs'

// 逐字符记录原有属性和书签位置，以便 OOXML 拆分文字运行后仍能核对未选中的内容。
export function rangeSnapshot(paragraph, project = props => canonical(props), bookmarks = []) {
  const chars = []
  const children = node => Array.from(node.childNodes).filter(n => n.nodeType === 1)
  for (const run of children(paragraph)) {
    if (run.namespaceURI === W && run.localName === 'pPr') continue
    if (run.namespaceURI === W && ['bookmarkStart','bookmarkEnd'].includes(run.localName)) {
      bookmarks.push([chars.length,canonical(run)])
      continue
    }
    if (run.namespaceURI !== W || run.localName !== 'r' || Array.from(run.attributes).some(a => a.namespaceURI !== W || !['rsidR','rsidRPr','rsidDel'].includes(a.localName))) throw problem('该段包含复杂结构，暂不支持局部格式', 422)
    const attributes = JSON.stringify(Array.from(run.attributes).map(a => [a.namespaceURI, a.localName, a.value]).sort())
    const nodes = children(run)
    if (nodes.some(n => n.namespaceURI !== W || !['rPr','t','tab','br','cr'].includes(n.localName))) throw problem('该段包含域或复杂结构，暂不支持局部格式', 422)
    const props = nodes.find(n => n.localName === 'rPr')
    for (const node of nodes.filter(n => n.localName !== 'rPr')) {
      if (node.localName !== 't') {
        const type = node.getAttributeNS(W, 'type')
        const char = node.localName === 'tab' ? '\t' : node.localName === 'cr' ? '\r' : type === 'page' ? '\u000C' : type === 'column' ? '\u000E' : '\u000B'
        chars.push({char, attributes, node:canonical(node), props:props ? project(props,chars.length) : '', protected:props ? canonical(props,true) : ''})
        continue
      }
      if (Array.from(node.attributes).some(a => a.namespaceURI !== 'http://www.w3.org/XML/1998/namespace' || a.localName !== 'space')) throw problem('文字节点含未知属性', 422)
      for (const char of (node.textContent || '').split('')) chars.push({ char, attributes, props: props ? project(props,chars.length) : '', protected: props ? canonical(props, true) : '' })
    }
  }
  return chars
}

// 段落索引沿用 OOXML 读取顺序，绘图和文本框内的文字不进入正文索引。
export function editableParagraphNodes(document) {
  return paragraphNodes(document.getElementsByTagNameNS(W, 'body')[0])
}

export async function formatText(bytes, op, signal) {
  return formatTextRanges(bytes, [op], signal)
}

export async function formatTemplateText(bytes, operations, signal) {
  validateOperations(operations)
  if (operations.some(op => op.scope !== 'text')) throw problem('模板文字批次无效')
  return formatTextRanges(bytes, operations, signal)
}

async function formatTextRanges(bytes, operations, signal) {
  signal?.throwIfAborted()
  const body = readOoxmlDocument(bytes)
  const before = xml(unpack(bytes)['word/document.xml'])
  const paragraphs = editableParagraphNodes(before)
  if (paragraphs.length !== body.paragraphs.length) throw problem('复杂文档段落定位暂不支持局部格式', 422)
  const targets = operations.map(op => {
    const index = op.indices[0]
    const paragraph = body.paragraphs[index]
    if (!paragraph) throw problem('段落索引超出范围')
    const matches = findTextRanges(paragraph,op.text)
    const range = matches[op.occurrence ?? 0]
    if (!range || op.occurrence === undefined && matches.length !== 1) throw problem('文字范围未唯一匹配，请提供准确原文或 occurrence', 422)
    const font = { ...op.font }
    if (font.color && !font.color.startsWith('#')) font.color = '#' + font.color
    return { index, text:op.text, occurrence:op.occurrence ?? 0, font, range:{start:range.start,end:range.end} }
  })
  const groups = Map.groupBy(targets, target => target.index)
  for (const group of groups.values()) {
    const ranges = group.map(item => item.range).sort((a,b) => a.start-b.start)
    if (ranges.some((range,index) => index > 0 && range.start < ranges[index-1].end)) throw problem('模板文字范围重叠', 422)
  }
  const formatted = formatOoxmlParagraphs(bytes,targets.map(({index,font,range}) => ({
    indices:[index],op:{font,range},
  })),signal)
  const savedParts = unpack(formatted), after = xml(savedParts['word/document.xml'])
  const savedParagraphs = editableParagraphNodes(after)
  for (const [index,group] of groups) {
    signal?.throwIfAborted()
    const source = paragraphs[index]
    const target = savedParagraphs[index]
    verifyTextRangePreservation(source,target,body.paragraphs[index].text,group.map(item => item.range))
  }
  savedParts['word/document.xml'] = encodeXml(after)
  const output = zipSync(savedParts)
  for (const index of groups.keys()) {
    const target = savedParagraphs[index]
    target.parentNode.replaceChild(after.importNode(paragraphs[index],true),target)
  }
  if (canonical(before.documentElement) !== canonical(after.documentElement)) throw problem('局部格式改变了非目标段落', 422)
  savedParts['word/document.xml'] = encodeXml(after)
  const validation = compareProtected(bytes, zipSync(savedParts))
  const reopened = readOoxmlDocument(output)
  for (const {index,text,occurrence,font} of targets) {
    const verified = findTextRanges(reopened.paragraphs[index],text)[occurrence]
    for (const [key,value] of Object.entries(font)) if (verified?.font[key === 'latinName' ? 'name' : key] !== (key === 'name' ? font.latinName || value : value)) throw problem('局部字体重读验证失败', 422)
    if (font.name && verified.runs.some(r => r.value.rPr?.rFonts?.eastAsia !== font.name || r.value.rPr?.rFonts?.eastAsiaTheme)) throw problem('局部中文字体重读验证失败', 422)
    if (font.latinName) verifyLatinFont(verified.runs.map(r => r.value), font.latinName)
  }
  signal?.throwIfAborted()
  validation.checks.push('局部文字格式重读验证', '未选中文字和格式保持')
  return {bytes:output, affected:operations.length, validation}
}

function verifyTextRangePreservation(source,target,text,ranges) {
  const beforeBookmarks = []
  const snapshot = rangeSnapshot(source,undefined,beforeBookmarks)
  if (snapshot.map(c => c.char).join('') !== text) throw problem('文字范围与文档字符位置不一致', 422)
  // 按原字符区间恢复修订标识。跨越不同修订标识的合并会拒绝提交。
  let offset = 0
  for (const run of Array.from(target.childNodes).filter(n => n.namespaceURI === W && n.localName === 'r')) {
    const length = Array.from(run.childNodes).reduce((sum, n) => sum + (n.namespaceURI !== W ? 0 : n.localName === 't' ? (n.textContent || '').length : ['tab','br','cr'].includes(n.localName) ? 1 : 0), 0)
    const span = snapshot.slice(offset, offset + length)
    if (span.some(c => c.attributes !== span[0].attributes)) throw problem('局部格式合并了不同修订属性的文字', 422)
    if (span.length) {
      for (const name of ['rsidR','rsidRPr','rsidDel']) run.removeAttributeNS(W, name)
      for (const [ns, name, value] of JSON.parse(span[0].attributes)) run.setAttributeNS(ns, `w:${name}`, value)
    }
    offset += length
  }
  const afterBookmarks=[]
  const saved = rangeSnapshot(target,undefined,afterBookmarks)
  if (JSON.stringify(beforeBookmarks)!==JSON.stringify(afterBookmarks)) throw problem('局部格式改变了书签位置或属性',422)
  if (saved.length !== snapshot.length || saved.some((c,i) => c.char !== snapshot[i].char || c.attributes !== snapshot[i].attributes || c.node !== snapshot[i].node || c.protected !== snapshot[i].protected || (c.props !== snapshot[i].props && !ranges.some(range => i >= range.start && i < range.end)))) throw problem('局部格式影响了非目标文字或属性', 422)
  const sourceProps = Array.from(source.childNodes).find(n => n.localName === 'pPr')
  const targetProps = Array.from(target.childNodes).find(n => n.localName === 'pPr')
  if ((sourceProps ? canonical(sourceProps) : '') !== (targetProps ? canonical(targetProps) : '')) throw problem('局部格式改变了段落属性', 422)
}

export function verifyLatinFont(holders, name) {
  for (const holder of holders) {
    const fonts = holder?.rPr?.rFonts
    if (fonts?.ascii !== name || fonts.hAnsi !== name || fonts.asciiTheme || fonts.hAnsiTheme) throw problem('西文字体保存验证失败', 422)
  }
}
