import { zipSync } from 'fflate'
import { encodeXml } from '../word-parts.mjs'
import { canonical, digest, problem, unpack, W, xml } from '../package.mjs'
import { attr, child, children, paragraphNodes, readOoxmlDocument, textOf } from '../ooxml-reader.mjs'
import { ensureChild } from '../ooxml-format.mjs'
import { columnsFit, columnPropertyMatches, mergeSectionColumns, readSectionColumns, setSectionColumns, validateColumns } from './section-columns.mjs'

const main = 'word/document.xml'
const fail = message => { throw problem(message,422) }

export function validateSectionSplit(op) {
  if (!op || typeof op !== 'object' || Object.keys(op).some(key=>!['scope','paragraphIndex','expectedText','columns'].includes(key)) ||
      !Number.isSafeInteger(op.paragraphIndex) || op.paragraphIndex<1 || typeof op.expectedText!=='string' ||
      !op.expectedText.trim() || op.expectedText.length>500 || /[\r\n\f\u000b\u000e]/u.test(op.expectedText)) {
    throw problem('新增分节需提供正文起始段落索引及完整原文')
  }
  if (Object.hasOwn(op,'columns')) validateColumns(op.columns)
}

const requestClauses = request => request.match(/(?:“[^”]*”|「[^」]*」|"[^"]*"|[^“「"。；;\n！？!?])+/gu)?.map(text=>text.trim()) ?? []
export function prohibitsSectionSplit(request) {
  return requestClauses(request).some(text=>/(?:不要|不允许|不得|不必|不|勿|禁止|无需)[^，,]{0,18}(?:拆节|分节符|新增分节|插入分节)/u.test(
    text.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'“”')))
}

// Only a positive, explicitly quoted, unique boundary may authorize this structural write.
export function requestedSectionSplitText(request) {
  if (prohibitsSectionSplit(request)) return
  const targets=new Set(requestClauses(request).flatMap(text=>{
    const match=/^(?:请\s*)?(?:在|于)\s*(?:“([^”]+)”|「([^」]+)」|"([^"]+)")\s*(?:段落|标题)?(?:之前|前)\s*(?:新增|插入|添加|创建)(?:一个)?下一页分节符?(?=$|[，,\s])/u.exec(text)
    return match ? [match[1]??match[2]??match[3]] : []
  }))
  if(targets.size===1)return [...targets][0]
}

export function authorizesSectionSplit(request, expectedText) {
  return typeof expectedText==='string' && requestedSectionSplitText(request)===expectedText
}

export function findSectionSplit(data, index, expectedText) {
  if (!Number.isSafeInteger(index) || index<1 || data.paragraphs[index]?.text!==expectedText) return
  const position=data.sections.findIndex(section=>section.paragraphRange?.first===index)
  const rear=data.sections[position]
  if(position>0 && data.sections[position-1].paragraphRange?.last===index-1 && rear.breakType==='nextPage') return rear
}

function sectionEndBlocks(body, sections, blocks) {
  const final=sections.at(-1)
  if (!final || final.parentNode!==body || blocks.at(-1)!==final) fail('缺少明确的末尾分节属性')
  const ends=sections.map(section=>{
    if(section===final)return blocks.length-1
    const pr=section.parentNode, paragraph=pr.parentNode
    if(pr.namespaceURI!==W || pr.localName!=='pPr' || paragraph?.namespaceURI!==W || paragraph.localName!=='p' ||
        paragraph.parentNode!==body || child(paragraph,'pPr')!==pr || child(pr,'sectPr')!==section) fail('文档含无法定位的分节属性')
    return blocks.indexOf(paragraph)
  })
  if(ends.some((end,index)=>index && end<=ends[index-1]))fail('分节边界重复或顺序不明')
  return ends
}

function boundaryCrossesRange(body, target) {
  const open=new Set()
  const starts={bookmarkStart:'bookmark',commentRangeStart:'comment',permStart:'permission',moveFromRangeStart:'moveFrom',moveToRangeStart:'moveTo',customXmlInsRangeStart:'customIns',customXmlDelRangeStart:'customDel',customXmlMoveFromRangeStart:'customFrom',customXmlMoveToRangeStart:'customTo'}
  const ends=Object.fromEntries(Object.entries(starts).map(([name,key])=>[name.replace(/Start$/u,'End'),key]))
  let fields=0
  const walk=node=>{
    if(node.namespaceURI===W){
      const name=node.localName, id=attr(node,'id')
      if(starts[name])open.add(`${starts[name]}:${id}`)
      if(ends[name])open.delete(`${ends[name]}:${id}`)
      if(name==='fldChar')fields+=({begin:1,end:-1})[attr(node,'fldCharType')]??0
    }
    for(const item of children(node))walk(item)
  }
  for(const node of children(body)){
    if(node===target)break
    walk(node)
  }
  return fields!==0 || open.size>0
}

export function splitSection(bytes, op, signal, {preflight=false}={}) {
  validateSectionSplit(op)
  signal?.throwIfAborted()
  const parts=unpack(bytes), doc=xml(parts[main]), body=doc.getElementsByTagNameNS(W,'body')[0]
  const sections=[...body.getElementsByTagNameNS(W,'sectPr')], blocks=children(body)
  const ends=sectionEndBlocks(body,sections,blocks)
  const paragraphs=paragraphNodes(body), target=paragraphs[op.paragraphIndex]
  if (!target || textOf(target)!==op.expectedText) fail('分节目标段落原文不匹配')
  if (paragraphs.filter(node=>textOf(node)===op.expectedText).length!==1) fail('分节目标原文重复，无法唯一定位')
  const previous=paragraphs[op.paragraphIndex-1], targetBlock=blocks.indexOf(target)
  if (targetBlock<1 || blocks[targetBlock-1]!==previous ||
      [previous,target].some(p=>children(p).filter(n=>n.namespaceURI===W&&n.localName==='pPr').length>1 || child(child(p,'pPr'),'pPrChange'))) {
    fail('分节边界须为相邻的正文顶层段落，且不含格式修订')
  }
  const sourceIndex=ends.findIndex(end=>end>=targetBlock), original=sections[sourceIndex]
  if (ends[sourceIndex-1]===targetBlock-1) fail('目标段落前已有分节，未重复插入')
  const rearIndex=sourceIndex+1
  const sectionProps=new Set(['headerReference','footerReference','type','pgSz','pgMar','paperSrc','pgNumType','cols','docGrid','bidi','rtlGutter','vAlign','textDirection'])
  const props=children(original)
  if (props.some(node=>node.namespaceURI!==W || !sectionProps.has(node.localName)) ||
      props.some(node=>!['headerReference','footerReference'].includes(node.localName) && props.filter(other=>other.localName===node.localName).length>1) ||
      ![undefined,'nextPage'].includes(attr(child(original,'type')))) fail('分节包含首页不同、特殊节类型、修订或其他未支持的属性，未拆分')
  if (body.getElementsByTagNameNS(W,'footnoteReference').length || body.getElementsByTagNameNS(W,'endnoteReference').length) fail('含脚注或尾注的分节可能改变注释编号，未拆分')
  const reader=readOoxmlDocument(bytes)
  if (reader.paragraphs.length!==paragraphs.length || reader.paragraphs[op.paragraphIndex]?.text!==op.expectedText) fail('分节目标索引与文档读取不一致')
  if (reader.paragraphs[op.paragraphIndex].effectivePPr?.pageBreakBefore?.val ||
      reader.paragraphs[op.paragraphIndex-1].effectivePPr?.keepNext?.val ||
      [previous,target].some(p=>[...p.getElementsByTagNameNS(W,'br')].some(br=>['page','column'].includes(attr(br,'type'))))) {
    fail('目标边界已有分页或与下段同页设置，不能叠加分节')
  }
  if (boundaryCrossesRange(body,target)) fail('分节边界跨越未闭合的域、书签或标注范围')
  if (op.columns) {
    const columns=readSectionColumns(original), size=child(original,'pgSz'), margins=child(original,'pgMar')
    const widths=Object.fromEntries(['left','right','gutter'].map(key=>[key,Number(attr(margins,key)??(key==='gutter'?0:NaN))]))
    if (!size || !margins || !columnsFit(Number(attr(size,'w')),widths,mergeSectionColumns(columns,op.columns))) {
      fail('原节页面设置无法提供有效的分栏版心')
    }
  }
  if(preflight)return

  const originalHash=canonical(doc.documentElement), originalSectionHash=canonical(original)
  const previousHadProps=Boolean(child(previous,'pPr'))
  ensureChild(previous,'pPr').appendChild(original.cloneNode(true))
  ensureChild(original,'type').setAttributeNS(W,'w:val','nextPage')
  child(original,'pgNumType')?.removeAttributeNS(W,'start') // Continue in the new section; the front keeps its original start.
  if (op.columns) setSectionColumns(ensureChild(original,'cols'),op.columns)
  const newSectionHash=canonical(original)
  const output=zipSync({...parts,[main]:encodeXml(doc)})
  const saved=unpack(output), checked=xml(saved[main]), savedBody=checked.getElementsByTagNameNS(W,'body')[0]
  const savedParagraphs=paragraphNodes(savedBody), savedSections=[...savedBody.getElementsByTagNameNS(W,'sectPr')]
  const savedEnds=sectionEndBlocks(savedBody,savedSections,children(savedBody))
  const front=savedSections[sourceIndex], rear=savedSections[rearIndex]
  const savedPrior=child(savedParagraphs[op.paragraphIndex-1],'pPr')
  if (savedSections.length!==sections.length+1 || front?.parentNode!==savedPrior || !rear ||
      savedEnds[rearIndex]!==ends[sourceIndex] || textOf(savedParagraphs[op.paragraphIndex])!==op.expectedText ||
      canonical(front)!==originalSectionHash || canonical(rear)!==newSectionHash) {
    fail('分节位置或属性回读失败，未提交')
  }
  if (op.columns) {
    const columns=readSectionColumns(rear)
    if (Object.entries(op.columns).some(([key,value])=>!columnPropertyMatches(columns,key,value))) fail('新节分栏回读失败，未提交')
  }
  rear.parentNode.replaceChild(front.cloneNode(true),rear)
  savedPrior.removeChild(front)
  if (!previousHadProps) savedPrior.parentNode.removeChild(savedPrior)
  if (canonical(checked.documentElement)!==originalHash || Object.keys(saved).length!==Object.keys(parts).length ||
      Object.keys(parts).some(name=>name!==main && (!saved[name] || digest(saved[name])!==digest(parts[name])))) fail('新增分节影响了非目标内容，未提交')
  signal?.throwIfAborted()
  return {bytes:output,affected:1,validation:{status:'passed',verifiedTargets:[`section:${rearIndex}.start`,...Object.keys(op.columns||{}).map(key=>`section:${rearIndex}.columns.${key}`)],
    checks:['目标格式重读验证','新增分节边界、前置页设置、原文及非目标部件保持'], limitations:['新节页码沿用原格式并续编；未核验实际分页、页码或分栏显示。']}}
}
