import { problem, unpack, W, xml } from '../package.ts'
import { textOf } from '../ooxml-reader.ts'
import { isFrontPanelHeading, statementRole } from './front-matter-roles.ts'
import { referenceRegion, restoreReferenceCover, standalonePageBreak } from './reference-cover.ts'
import { applySampleFooterTotals } from '../sections/sample-footer.ts'

const englishCoverOpeningRe = /^(?:Thesis|Dissertation)\s+(?:for|submitted)\b/iu

function findCoverOpening(blocks) {
  if (blocks.some((block) => block.namespaceURI !== W || block.localName !== 'p')) return
  const paragraphs = blocks.map((node, index) => ({
    node,
    index,
    text: nodes(node, 't').map((run) => run.textContent).join('').replace(/\s+/gu, ' ').trim(),
  }))
  const openings = paragraphs.filter((paragraph) => englishCoverOpeningRe.test(paragraph.text))
  if (openings.length !== 1) return
  const opening = openings[0]
  const preceding = paragraphs.slice(0, opening.index).filter((paragraph) => paragraph.text)
  const english = paragraphs.slice(opening.index).filter((paragraph) => paragraph.text)
  if (!preceding.length || english.length < 2) return
  return { opening, preceding, english }
}

export function sampleCoverBoundary(blocks) {
  const cover = findCoverOpening(blocks)
  if (!cover) return
  const { opening, preceding } = cover
  const direct = nodes(opening.node, 'pageBreakBefore').some((node) => !['0', 'false', 'off'].includes(node.getAttributeNS(W, 'val')))
  const boundary = blocks
    .slice(preceding.at(-1).index + 1, opening.index)
    .some((node) => nodes(node, 'br').some((br) => br.getAttributeNS(W, 'type') === 'page'))
  return { opening: opening.node, direct, boundary }
}

const allRegions = ['cover', 'declaration', 'authorization', 'panelHeading']
const nodes = (node, name) => [...node.getElementsByTagNameNS(W, name)]
const children = node => [...node.childNodes].filter(child => child.nodeType === 1)
const child = (node, name) => children(node).find(element => element.namespaceURI === W && element.localName === name)
const normalize = text => text.normalize('NFKC').replace(/\s+/gu, '')
const ambiguous = () => problem('样板与文稿前置页的字段或段落结构无法逐一对应。', 422)
const bodyOf = bytes => xml(unpack(bytes)['word/document.xml'])

function regionBlocks(doc, region) {
  try { return referenceRegion(doc,region).blocks }
  catch (error) { if (error.status !== 422) throw error }
}

function isCover(blocks) {
  return blocks?.some(block => /^\s*(?:thesis|dissertation)\b/iu.test(textOf(block)) ||
    /^(?:毕业论文|(?:硕士|博士)(?:专业)?学位论文)$/u.test(normalize(textOf(block))) ||
    nodes(block,'pStyle').some(style => /^title$/iu.test(style.getAttributeNS(W,'val'))))
}

export function sampleFrontMatterRegions(bytes) {
  const doc = bodyOf(bytes)
  return allRegions.filter(region => {
    const blocks = regionBlocks(doc,region)
    return region === 'cover' ? isCover(blocks) : Boolean(blocks)
  })
}

function significant(blocks) {
  return blocks.filter(block => normalize(textOf(block)) || nodes(block,'drawing').length || nodes(block,'pict').length)
}

const month = /^(?:January|February|March|April|May|June|July|August|September|October|November|December)[\d*,]+$/iu
function corresponding(a,b) {
  if (a === b || isFrontPanelHeading(a) && isFrontPanelHeading(b)) return true
  const role = statementRole(a)
  if (role && role === statementRole(b)) return true
  if (/^[\d*]+年[\d*]+月[\d*]+日$/u.test(a) && /^[\d*]+年[\d*]+月[\d*]+日$/u.test(b)) return true
  if (month.test(a) && month.test(b)) return true
  const title = /^(?:报告|项目|文档|合同|report|project|contract)(?:名称|标题|题目|name|title):/iu
  if (title.test(a) && title.exec(a)[0] === title.exec(b)?.[0]) return true
  const left = a.indexOf(':')
  if (left >= 2 && a.slice(0,left+1) === b.slice(0,left+1)) return true
  const pattern = text => text.replace(/《[^》]*》/gu,'《》').replace(/\([√✓]?\)/gu,'()')
    .replace(/[\d*]*(?=[年月日])/gu,'').replace(/[\d*]+/gu,'#')
  const leftPattern = pattern(a), rightPattern = pattern(b)
  return leftPattern === rightPattern || (leftPattern.length >= 16 && rightPattern.startsWith(leftPattern.slice(0,16)))
}

function copyProperties(target, source, name) {
  const existing = child(target,name)
  const property = child(source,name)
  if (existing) target.removeChild(existing)
  if (property) return target.insertBefore(property.cloneNode(true),target.firstChild)
}

const fieldLine = /_{3,}/u
const runUnderline = run => child(child(run,'rPr') ?? run,'u')

function protectFieldLine(run, sourceRun) {
  const underline = runUnderline(sourceRun)
  if (!underline && !fieldLine.test(textOf(sourceRun))) return
  const properties = child(run,'rPr') ?? run.insertBefore(run.ownerDocument.createElementNS(W,'w:rPr'),run.firstChild)
  if (!child(properties,'u')) {
    const property = underline?.cloneNode(true) ?? run.ownerDocument.createElementNS(W,'w:u')
    if (!underline) property.setAttributeNS(W,'w:val','single')
    properties.appendChild(property)
  }
}

function sampleFieldValueRun(runs, labelEnd) {
  let end = 0
  const values = runs.filter(run => {
    end += normalize(textOf(run)).length
    return end > labelEnd
  })
  return values.findLast(run => {
    const underline = runUnderline(run)
    return underline && underline.getAttributeNS(W,'val') !== 'none'
  }) ?? values.findLast(run => fieldLine.test(textOf(run))) ??
    values.findLast(run => /[\p{L}\p{N}]/u.test(textOf(run)))
}

function alignWrappedCoverField(paragraph, sampleText) {
  if (!/^[^:]+:_{3,}$/u.test(sampleText)) return
  const indent = child(paragraph,'ind')
  if (!indent || ['left','leftChars','start','startChars','hanging','hangingChars']
    .some(name => indent.hasAttributeNS(W,name))) return
  const firstLine = indent.getAttributeNS(W,'firstLine')
  const firstLineChars = indent.getAttributeNS(W,'firstLineChars')
  if (!(Number(firstLineChars || firstLine) > 0)) return
  // 占位符替换为真实内容后，字段值可能会发生换行。
  for (const [from,to,value] of [['firstLine','left',firstLine], ['firstLineChars','leftChars',firstLineChars]]) {
    if (value === '') continue
    indent.removeAttributeNS(W,from)
    indent.setAttributeNS(W,`w:${to}`,value)
  }
}

const fieldName = /^[\p{L}][\p{L}\p{N}]{0,23}:$/u
function pairedFields(reference) {
  const runs = children(reference).filter(run => run.localName === 'r')
  const labels = runs.map(run => normalize(textOf(run))).filter(text => fieldName.test(text))
  if (labels.length !== 2 || labels[0] === labels[1] || !/\t{2,}| {12,}/u.test(textOf(reference))) return
  return labels.map(label => runs.find(run => normalize(textOf(run)) === label))
}

function arrangePairedFields(target, reference, copy, properties, width) {
  const labels = pairedFields(reference)
  if (!labels || !(width > 0) || children(target).some(node => !['pPr','r'].includes(node.localName))) return
  const runs = children(copy).filter(node => node.localName === 'r')
  if (runs.some(run => children(run).some(node => !['rPr','t','tab'].includes(node.localName)))) return
  const raw = textOf(target).normalize('NFKC')
  // 右侧标签内部也可能包含定位空白或制表符。
  const secondLabel = [...normalize(textOf(labels[1]))].join('\\s*')
  const split = new RegExp(secondLabel,'u').exec(raw)
  const first = new RegExp('^\\s*' + [...normalize(textOf(labels[0]))].join('\\s*'),'u').exec(raw)
  if (!first || !split || split.index < first[0].length) return
  const leftValue = raw.slice(first[0].length,split.index).trim()
  const rightValue = raw.slice(split.index+split[0].length).trim()
  if ([leftValue,rightValue].some(value => /[:\t\r\n]/u.test(value) || value.length > 30)) return
  const make = name => copy.ownerDocument.createElementNS(W,'w:'+name)
  const set = (node,name,value) => node.setAttributeNS(W,'w:'+name,String(value))
  const pr = child(copy,'pPr')
  const oldTabs = child(pr,'tabs')
  if (oldTabs) pr.removeChild(oldTabs)
  const tabs = make('tabs')
  for (const [position,leader] of [[0.23,false],[0.55,true],[0.79,false],[0.98,true]]) {
    const tab = make('tab')
    set(tab,'val','left')
    set(tab,'pos',Math.floor(width*position))
    if (leader) set(tab,'leader','underscore')
    tabs.appendChild(tab)
  }
  pr.insertBefore(tabs,children(pr).find(node => ['spacing','ind','jc','rPr','sectPr'].includes(node.localName)) ?? null)
  // 仅去除定位空白，完整保留原稿中标签和取值的原始拼写。
  for (const run of runs) copy.removeChild(run)
  const append = (name,value,style) => {
    const run = make('r')
    const token = make(name)
    if (name === 't') token.textContent = value
    const runProperties = child(style,'rPr')?.cloneNode(true)
    if (runProperties) { run.appendChild(runProperties); properties.push(runProperties) }
    run.appendChild(token)
    copy.appendChild(run)
  }
  const unnormalized = textOf(target)
  // 使用 NFKC 规范化定位字段；若长度无法回映到原文则拒绝修改。
  if (raw.length !== unnormalized.length) throw ambiguous()
  const cleanLabel = value => value.replace(/\s+/gu,/\p{Script=Han}/u.test(value) ? '' : ' ').trim()
  append('t',cleanLabel(unnormalized.slice(0,first[0].length)),labels[0])
  append('tab',null,labels[0])
  append('t',unnormalized.slice(first[0].length,split.index).trim(),labels[0])
  append('tab',null,labels[0])
  append('t',cleanLabel(unnormalized.slice(split.index,split.index+split[0].length)),labels[1])
  append('tab',null,labels[1])
  append('t',unnormalized.slice(split.index+split[0].length).trim(),labels[1])
  append('tab',null,labels[1])
}

// 以参考段落作为样式来源，再将目标稿本身的
// 原始文字片段及其行内边界填回段落。
function mapParagraph(target, source, copy, properties, region) {
  if ([target,source].some(node => node.namespaceURI !== W || node.localName !== 'p' ||
      children(node).some(item => item.namespaceURI !== W ||
        !['pPr','r','bookmarkStart','bookmarkEnd','proofErr'].includes(item.localName)))) throw ambiguous()
  const fromRuns = children(source).filter(node => node.localName === 'r' && textOf(node).trim())
  if (children(source).some(node => node.localName === 'pPr' && nodes(node,'pPrChange').length)) throw ambiguous()
  const toRuns = children(copy).filter(node => node.localName === 'r')
  if (toRuns.some(run => children(run).some(item => item.namespaceURI !== W ||
      !['t','rPr','tab','br','drawing','pict','sym','lastRenderedPageBreak'].includes(item.localName)))) throw ambiguous()
  const fields = normalize(textOf(source))
  const label = fields.split(':')[0]
  const hasLabel = label !== fields
  const valueRun = hasLabel ? sampleFieldValueRun(fromRuns,label.length+1) : null
  let offset = 0
  for (const run of toRuns) {
    const text = normalize(textOf(run))
    const at = offset
    offset += text.length
    if (!fromRuns.length || !text && !(hasLabel && at > label.length && /^[\t ]+$/u.test(textOf(run)))) continue
    const exact = fromRuns.filter(item => normalize(textOf(item)) === text)
    const isValue = hasLabel && at > label.length
    const styleRun = exact.length === 1 ? exact[0] : isValue ? valueRun : fromRuns[0]
    const runProperties = copyProperties(run,styleRun ?? fromRuns[0],'rPr')
    if (runProperties) properties.push(runProperties)
    if (isValue && valueRun) protectFieldLine(run,valueRun)
  }
  const original = child(copy,'pPr')
  const paragraph = child(source,'pPr')?.cloneNode(true) ?? copy.ownerDocument.createElementNS(W,'w:pPr')
  if (region === 'cover') alignWrappedCoverField(paragraph,fields)
  properties.push(paragraph)
  for (const name of ['sectPr','numPr','pPrChange']) {
    const property = child(paragraph,name)
    if (property) paragraph.removeChild(property)
  }
  for (const name of ['numPr','sectPr']) {
    const property = original && child(original,name)
    if (property) paragraph.appendChild(property.cloneNode(true))
  }
  if (original && !child(paragraph,'pageBreakBefore') && child(original,'pageBreakBefore')) {
    const before = children(paragraph).find(node => !['pStyle','keepNext','keepLines'].includes(node.localName))
    paragraph.insertBefore(child(original,'pageBreakBefore').cloneNode(true),before ?? null)
  }
  if (original) copy.replaceChild(paragraph,original)
  else copy.insertBefore(paragraph,copy.firstChild)
}

function plainSpacer(block, regionStyle) {
  if (block.namespaceURI !== W || block.localName !== 'p') return false
  return children(block).every(node => node.namespaceURI === W && node.localName === 'pPr' &&
    children(node).every(property => property.namespaceURI === W &&
      (['spacing','rPr','widowControl','snapToGrid','adjustRightInd','jc','ind'].includes(property.localName) ||
        (regionStyle && property.localName === 'pStyle' && property.getAttributeNS(W,'val') === regionStyle))))
}

function compactCoverSpacer(paragraph) {
  const doc = paragraph.ownerDocument
  const properties = child(paragraph,'pPr') ?? paragraph.appendChild(doc.createElementNS(W,'w:pPr'))
  const spacing = doc.createElementNS(W,'w:spacing')
  for (const [name,value] of Object.entries({before:'0',after:'0',line:'20',lineRule:'exact'})) {
    spacing.setAttributeNS(W,`w:${name}`,value)
  }
  const existing = child(properties,'spacing')
  if (existing) properties.replaceChild(spacing,existing)
  else properties.insertBefore(spacing,children(properties).find(property => ['ind','adjustRightInd','jc','rPr'].includes(property.localName)) ?? null)
}

function mapFrontMatterSpacers(target, source, copies, pairs, sourceParagraphs, properties, region) {
  const isCover = region === 'cover'
  const paragraphStyle = block => child(child(block,'pPr') ?? block,'pStyle')?.getAttributeNS(W,'val')
  const targetStyle = isCover ? undefined : paragraphStyle(pairs[0][0])
  const sourceStyle = isCover ? undefined : paragraphStyle(sourceParagraphs[0])
  let targetStart = 0, sourceStart = 0
  const gapCount = isCover ? pairs.length : pairs.length + 1
  for (let i = 0; i < gapCount; i++) {
    const targetEnd = i < pairs.length ? target.indexOf(pairs[i][0]) : target.length
    const sourceEnd = i < pairs.length ? source.indexOf(sourceParagraphs[i]) : source.length
    const targetGap = target.slice(targetStart,targetEnd)
    const sourceGap = source.slice(sourceStart,sourceEnd)
    if ((isCover || targetGap.length === sourceGap.length) &&
        targetGap.every(block => plainSpacer(block,targetStyle)) && sourceGap.every(block => plainSpacer(block,sourceStyle))) {
      for (const [j,spacer] of targetGap.entries()) {
        const copy = copies[targetStart+j]
        if (sourceGap[j]) mapParagraph(spacer,sourceGap[j],copy,properties)
        else compactCoverSpacer(copy)
      }
    }
    targetStart = targetEnd+1
    sourceStart = sourceEnd+1
  }
}

function setPageBreakBefore(paragraph) {
  const doc = paragraph.ownerDocument
  const properties = child(paragraph,'pPr') ?? paragraph.insertBefore(doc.createElementNS(W,'w:pPr'),paragraph.firstChild)
  let before = child(properties,'pageBreakBefore')
  if (!before) {
    before = doc.createElementNS(W,'w:pageBreakBefore')
    const next = children(properties).find(node => !['pStyle','keepNext','keepLines'].includes(node.localName))
    properties.insertBefore(before,next ?? null)
  }
  before.setAttributeNS(W,'w:val','1')
}

function normalizePageBoundary(paragraph, reference) {
  const boundary = standalonePageBreak(paragraph)
  if (!boundary?.br || !standalonePageBreak(reference)) return
  setPageBreakBefore(paragraph)
  boundary.br.parentNode.removeChild(boundary.br)
  for (const cached of nodes(paragraph,'lastRenderedPageBreak')) cached.parentNode.removeChild(cached)
}

function mapSampleBlocks(target, source, region) {
  const boundary = region !== 'cover' && standalonePageBreak(target.at(-1)) ? target.at(-1) : null
  const referenceBoundary = region !== 'cover' && standalonePageBreak(source.at(-1)) ? source.at(-1) : null
  if (boundary) target = target.slice(0,-1)
  if (referenceBoundary) source = source.slice(0,-1)
  const copies = target.map(node => node.cloneNode(true))
  const properties = []
  const pairs = significant(target).map(block => [block,copies[target.indexOf(block)]])
  const from = significant(source)
  if (pairs.length !== from.length || !pairs.length) throw ambiguous()
  const section = nodes(target.at(-1),'sectPr')[0]
  const page = section && child(section,'pgSz')
  const margins = section && child(section,'pgMar')
  const width = page && margins ? Number(page.getAttributeNS(W,'w')) -
    ['left','right','gutter'].reduce((sum,side) => sum + Number(margins.getAttributeNS(W,side) || 0),0) : 0
  for (const [i,[block,copy]] of pairs.entries()) {
    const reference = from[i]
    if (!corresponding(normalize(textOf(block)),normalize(textOf(reference)))) throw ambiguous()
    if (nodes(block,'drawing').length !== nodes(reference,'drawing').length ||
        nodes(block,'pict').length !== nodes(reference,'pict').length) throw ambiguous()
    mapParagraph(block,reference,copy,properties,region)
    if (region === 'cover') arrangePairedFields(block,reference,copy,properties,width)
  }
  mapFrontMatterSpacers(target,source,copies,pairs,from,properties,region)
  if (region === 'cover') {
    const referenceCover = sampleCoverBoundary(source)
    const mappedCover = sampleCoverBoundary(copies)
    if ((referenceCover?.direct || referenceCover?.boundary) && mappedCover &&
        from[pairs.findIndex(([,copy]) => copy === mappedCover.opening)] === referenceCover.opening) {
      if (!mappedCover.boundary) setPageBreakBefore(mappedCover.opening)
      else if (mappedCover.direct && !sampleCoverBoundary(target)?.direct) {
        const properties = child(mappedCover.opening,'pPr')
        properties.removeChild(child(properties,'pageBreakBefore'))
      }
    }
  }
  if (boundary) {
    const copy = boundary.cloneNode(true)
    normalizePageBoundary(copy,referenceBoundary)
    copies.push(copy)
  }
  return {blocks:copies,properties}
}

export function applySampleFrontMatter(bytes, reference, signal, {preserveCover=false} = {}) {
  const requested = new Set(sampleFrontMatterRegions(reference))
  const target = new Set(sampleFrontMatterRegions(bytes))
  const results = []
  let output = bytes
  for (const region of allRegions) {
    if (region === 'cover' && preserveCover) continue
    if (!requested.has(region) && !target.has(region)) continue
    if (!requested.has(region)) {
      results.push({region,state:'pending',reason:'样板缺少对应的前置页区域。'})
      continue
    }
    if (region !== 'cover' && !target.has(region)) {
      results.push({region,state:'pending',reason:region === 'panelHeading' ? '文稿缺少唯一且与表格相邻的前置名单标题。' : '文稿缺少可定位的对应前置页。'})
      continue
    }
    try {
      const changed = restoreReferenceCover(output,reference,signal,region,(target,source) => mapSampleBlocks(target,source,region))
      output = changed.bytes
      results.push({region,state:'applied'})
    } catch (error) {
      if (error.status !== 422) throw error
      results.push({region,state:'pending',reason:error.message})
    }
  }
  const affected = results.filter(result => result.state === 'applied').length
  if (affected) output = applySampleFooterTotals(output,reference,{preserveCover})
  return {bytes:output,affected,
    verification:results, validation:{checks:['按对应区域应用样板段落属性，核对文稿文字与非目标正文','按可对应分节应用样板页脚总页数域要求'],limitations:[]}}
}
