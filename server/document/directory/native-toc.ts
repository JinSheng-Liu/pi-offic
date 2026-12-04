import { randomBytes } from 'node:crypto'
import { zipSync } from 'fflate'
import { encodeXml as encode } from '../word-parts.ts'
import { tocHeadingLabel } from '../../../shared/toc-heading-labels.ts'
import { unpack, xml, W, canonical, compareProtectedParts, problem } from '../package.ts'
import { paragraphNodes, readOoxmlDocument } from '../ooxml-reader.ts'
import { inspectStructure } from '../structure-read.ts'
import { hasNativeToc, validPageLabel } from './toc-layout.ts'
import { readTabContext, singleColumnWidthAt } from '../sections/section-columns.ts'
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
const elements = node => Array.from(node.childNodes).filter(n => n.nodeType === 1)
const levelSwitch = /\\o\s+"1-([1-9])"/iu
const title = value => value.trim().replace(/^(?:第[一二三四五六七八九十百\d]+[章节]|[一二三四五六七八九十百]+[、．.]|\d+(?:\.\d+)*[.、．]?)[\s　]*/, '').replace(/\s/g,'')
const tocEntryText = value => value.replace(/[\t\r\n\f\u000b\u000e]+/g, ' ').trim()

const attr=(node,name)=>node?.getAttributeNS(W,name)
const descendants=(node,name)=>[...node.getElementsByTagNameNS(W,name)]
const pageCode=/^\s*PAGEREF\s+("[^"\s]+"|[^\s"\\]+)(?:\s+\\h)?\s*$/iu

const legacyLinkCode = /^\s*HYPERLINK\s+\\l\s+(?:"(_Toc[\w]+)"|(_Toc[\w]+))\s*$/iu

function legacyPageLabels(region) {
  const entries = new Map()
  for (const row of region?.cache ?? []) {
    const tokens = descendants(row, 'r').flatMap(run => elements(run).filter(node => node.localName !== 'rPr'))
    const instructions = tokens.filter(node => node.localName === 'instrText')
    const link = instructions.find(node => legacyLinkCode.test(node.textContent))
    if (!link || instructions.some(node => node !== link && !/^\s*TOC\s/iu.test(node.textContent))) continue
    const begin = tokens.indexOf(link)
    if (attr(tokens[begin - 1], 'fldCharType') !== 'begin' ||
        attr(tokens[begin + 1], 'fldCharType') !== 'separate') continue
    const displayed = tokens.slice(begin + 2)
    const tab = displayed.findIndex(node => node.localName === 'tab')
    if (tab < 1 || displayed.some(node => node.namespaceURI !== W) ||
        displayed.slice(0, tab).some(node => node.localName !== 't')) continue
    const suffix = displayed.slice(tab + 1)
    if (!suffix.some(node => attr(node, 'fldCharType') === 'end') ||
        suffix.some(node => node.localName !== 't' && attr(node, 'fldCharType') !== 'end')) continue
    const text = tocEntryText(displayed.slice(0, tab).map(node => node.textContent).join(''))
    const label = suffix.filter(node => node.localName === 't').map(node => node.textContent).join('').trim()
    if (!text || !validPageLabel(label)) continue
    const match = legacyLinkCode.exec(link.textContent)
    const tabs = elements(row).find(node => node.localName === 'pPr')?.getElementsByTagNameNS(W, 'tabs')[0]
    entries.set(text, entries.has(text) ? null : { name: match[1] ?? match[2], label, tabs })
  }
  return entries
}

export function pageEntries(region) {
  const entries=new Map()
  for(const row of region?.cache??[]) {
    const fail=()=>{throw problem('目录页码域或制表位边界不明确，未刷新目录',422)}
    const instructions=descendants(row,'instrText').filter(n=>/PAGEREF\b/iu.test(n.textContent))
    if(descendants(row,'fldSimple').some(n=>/PAGEREF\b/iu.test(attr(n,'instr')||'')))fail()
    if(!instructions.length)continue
    const match=instructions.length===1&&pageCode.exec(instructions[0].textContent)
    if(!match)fail()
    const name=match[1].replace(/^"|"$/gu,'')
    const links=descendants(row,'hyperlink')
    const legacy=descendants(row,'instrText').find(n=>/^\s*HYPERLINK\b/iu.test(n.textContent))
    if(links.length>1 || links.length===1&&attr(links[0],'anchor')!==name || legacy&&legacy.textContent.trim().split(/\s+/u).at(-1)?.replace(/"/gu,'')!==name || entries.has(name))fail()
    const runs=descendants(row,'r'), i=runs.indexOf(instructions[0].parentNode)
    const right=kind=>run=>descendants(run,'fldChar').some(n=>attr(n,'fldCharType')===kind)
    const end=runs.findIndex((run,j)=>j>i&&right('end')(run))
    if(i<2 || !right('begin')(runs[i-1]) || !descendants(runs[i-2],'tab').length || end<i+2)fail()
    const suffix=runs.slice(i-2,end+1).map(run=>run.cloneNode(true))
    const separator=elements(suffix[0]).at(-1)
    if(separator?.localName!=='tab')fail()
    for(const child of elements(suffix[0]))if(child!==separator&&child.localName!=='rPr') {
      if(child.localName!=='t'&&child.localName!=='tab')fail()
      suffix[0].removeChild(child)
    }
    const tokens=suffix.flatMap(run=>elements(run).filter(n=>n.localName!=='rPr'))
    const middle=tokens.slice(3,-1)
    const cached=middle.slice(1).map(n=>n.textContent).join('')
    if(tokens.some(n=>n.namespaceURI!==W)||tokens[0]?.localName!=='tab'||tokens[1]?.localName!=='fldChar'||
       attr(tokens[1],'fldCharType')!=='begin'||tokens[2]?.localName!=='instrText'||tokens[2].textContent!==instructions[0].textContent||
       middle[0]?.localName!=='fldChar'||attr(middle[0],'fldCharType')!=='separate'||middle.slice(1).some(n=>n.localName!=='t')||
       tokens.at(-1)?.localName!=='fldChar'||attr(tokens.at(-1),'fldCharType')!=='end'||!/^\s*(?:[0-9]+|[ivxlcdm]+)?\s*$/iu.test(cached))fail()
    const resultNodes = runs.slice(i + 1, end + 1).flatMap(run => elements(run))
      .slice(0, -1).filter(node => node.localName === 't')
    const endNode = elements(runs[end]).at(-1)
    entries.set(name,{suffix,tabs:elements(row).find(n=>n.localName==='pPr')?.getElementsByTagNameNS(W,'tabs')[0],
      cached:cached.trim(),resultNodes,endNode})
  }
  return entries
}

// 目录可能直接位于正文顶层，也可能包裹在顶层内容控件中。
export function nativeTocFields(doc) {
  const body=doc.getElementsByTagNameNS(W,'body')[0]
  const fieldCode = node => node.localName === 'instrText' ? node.textContent : node.getAttributeNS(W,'instr')
  const headings = [], captions = []
  for (const field of [...body.getElementsByTagNameNS(W,'instrText'), ...body.getElementsByTagNameNS(W,'fldSimple')]) {
    const code = fieldCode(field)
    if (!/^\s*TOC(?:\s|$)/iu.test(code)) continue
    const switches = code.match(/"[^"]*"|\\[a-z]\b/giu) ?? []
    const list = switches.some(flag => /^\\[ac]$/iu.test(flag)) ? captions : headings
    list.push(field)
  }
  return { headings, captions }
}

export function locateToc(doc, fields = nativeTocFields(doc).headings) {
  const body=doc.getElementsByTagNameNS(W,'body')[0]
  if(!fields.length)return null
  const fail=()=>{throw problem('更新要求唯一且边界明确的正文原生目录',422)}
  if(fields.length!==1||fields[0].localName!=='instrText')fail()
  const instruction=fields[0], row=instruction.parentNode?.parentNode, content=row?.parentNode
  const block=content===body?null:content?.parentNode
  if(row?.namespaceURI!==W||row.localName!=='p'||instruction.parentNode?.localName!=='r'
    || (content!==body && (content?.namespaceURI!==W||content.localName!=='sdtContent'
      || block?.namespaceURI!==W||block.localName!=='sdt'||block.parentNode!==body)))fail()
  return {instruction,content,block,...tocCache(content,row,instruction,Boolean(block))}
}

function tocCache(content,row,instruction,inControl) {
  const fail=()=>{throw problem('无法安全划分原生目录域及缓存，未写入',422)}
  const rows=elements(content), first=rows.indexOf(row)
  if(first<0)fail()
  const tokens=row=>Array.from(row.getElementsByTagNameNS(W,'*')).filter(n=>['fldChar','instrText','t','tab','br','cr'].includes(n.localName)&&n.parentNode?.localName==='r')
  const marker=n=>n.getAttributeNS(W,'fldCharType')
  const firstTokens=tokens(rows[first])
  let last=first
  if(!firstTokens.some(n=>n.localName==='fldChar')) {
    if(!inControl||firstTokens.length!==1||firstTokens[0]!==instruction)fail()
    while(rows[last+1]?.localName==='p'&&elements(rows[last+1]).some(n=>n.localName==='hyperlink'))last++
  } else {
    if(firstTokens[0]?.localName!=='fldChar'||marker(firstTokens[0])!=='begin')fail()
    let depth=0, separated=false, ended=false
    for(;last<rows.length&&!ended;last++) {
      if(rows[last].namespaceURI!==W||rows[last].localName!=='p')fail()
      for(const n of tokens(rows[last])) {
        if(ended)fail()
        if(n.localName==='fldChar') {
          const kind=marker(n)
          if(kind==='begin') { if(depth&&!separated)fail(); depth++ }
          else if(kind==='separate'&&depth) { if(depth===1)separated=true }
          else if(kind==='end'&&depth) { if(--depth===0)ended=true }
          else fail()
        } else if(!separated&&n!==instruction)fail()
      }
    }
    if(!ended||!separated)fail()
    last--
  }
  // Word 可能把目录结束标记单独放在分节末尾段落中。
  const endRow=rows[last]
  const terminal=last>first&&tokens(endRow).length===1&&marker(tokens(endRow)[0])==='end'
    && elements(endRow).every(n=>n.namespaceURI===W&&(n.localName==='pPr'||n.localName==='r'
      && elements(n).every(c=>c.namespaceURI===W&&['rPr','fldChar','lastRenderedPageBreak'].includes(c.localName)))) ? endRow : null
  const cache=rows.slice(first,terminal?last:last+1)
  const allowed={p:['pPr','r','hyperlink'],r:['rPr','fldChar','instrText','t','tab','br','cr'],hyperlink:['r']}
  const safe=n=>n.namespaceURI===W&&Object.hasOwn(allowed,n.localName)&&elements(n).every(child=>
    child.namespaceURI===W&&allowed[n.localName].includes(child.localName)&&(!['r','hyperlink'].includes(child.localName)||safe(child)))
  if(cache.some(p=>!safe(p)||p.getElementsByTagNameNS(W,'sectPr').length||p.getElementsByTagNameNS(W,'pPrChange').length
    || p.getElementsByTagNameNS(W,'rPrChange').length
    || /^TOCHeading$/iu.test(p.getElementsByTagNameNS(W,'pStyle')[0]?.getAttributeNS(W,'val')||'')
    || [...p.getElementsByTagNameNS(W,'hyperlink')].some(n=>!/^_Toc/u.test(n.getAttributeNS(W,'anchor')))))fail()
  return {cache,terminal}
}

export async function prepareNativeToc(bytes, request) {
  if (request.levels !== undefined && ![1, 2, 3, 4].includes(request.levels)) throw problem('目录显示级数须为 1–4')
  const parts = unpack(bytes), doc = xml(parts['word/document.xml'])
  const body = doc.getElementsByTagNameNS(W,'body')[0]
  let anchor
  let firstLevel = 1
  let lastLevel = request.levels ?? 3
  if (request.mode === 'refresh') {
    const region=locateToc(doc)
    if(!region)throw problem('未找到可刷新的正文原生目录，不自动插入',422)
    const {instruction}=region
    if (request.levels !== undefined) {
      if (!levelSwitch.test(instruction?.textContent || '')) {
        throw problem('此目录的级数设置无法安全更新，请先核对目录域。', 422)
      }
      instruction.textContent = instruction.textContent.replace(levelSwitch, () => `\\o "1-${request.levels}"`)
    }
    const range = /\\o\s+"([1-9])-([1-9])"/iu.exec(instruction?.textContent || '')
    firstLevel = Number(range?.[1] ?? firstLevel)
    lastLevel = Number(range?.[2] ?? lastLevel)
    anchor = region.cache[0]
  } else {
    const data=inspectStructure(bytes)
    const paragraphs=[]
    const walk=node=>{if(node.namespaceURI===W&&node.localName==='p'){paragraphs.push(node);return}for(const child of elements(node))walk(child)}
    walk(body)
    if (hasNativeToc(bytes)) throw problem('已存在原生目录，请更新而非重复插入',422)
    if (!data.paragraphs.some(p=>p.heading>=1 && p.heading<=lastLevel)) throw problem('请先建立正文标题层级，再生成目录',422)
    if (request.mode === 'replace') {
      const indices = request.indices
      if(!Array.isArray(indices)||!indices.length||indices.length>100||indices.some((n,i)=>!Number.isInteger(n)||n<0||i>0&&n!==indices[i-1]+1))throw problem('手工目录转换需要连续条目索引',422)
      const selected = indices.map(index=>paragraphs[index])
      const headingNames = new Set(data.paragraphs.filter(p=>p.heading>=1&&p.heading<=lastLevel&&!indices.includes(p.index)).map(p=>title(p.text)))
      for (const [i,p] of selected.entries()) {
        if (!p || p.parentNode!==body || i>0 && elements(body).indexOf(p)!==elements(body).indexOf(selected[i-1])+1) throw problem('目录条目必须为连续顶层段落',422)
        if (elements(p).some(n=>n.namespaceURI!==W||!['pPr','r'].includes(n.localName)) || [...p.getElementsByTagNameNS(W,'r')].some(r=>elements(r).some(n=>!['rPr','t','tab'].includes(n.localName))) || p.getElementsByTagNameNS(W,'sectPr').length) throw problem('手工目录含复杂对象，不能安全替换',422)
        const label = data.paragraphs[indices[i]].text.replace(/\t\s*[0-9ivxlcdm]+\s*$/i,'')
        if (!headingNames.has(title(label))) throw problem('目录条目与正文标题不对应，拒绝删除',422)
      }
      anchor = selected.at(-1).nextSibling
      while(anchor && anchor.nodeType!==1)anchor=anchor.nextSibling
      selected.forEach(p=>body.removeChild(p))
    } else anchor = paragraphs[request.paragraphIndex]
    if (!anchor || anchor.namespaceURI!==W || anchor.localName!=='p' || anchor.parentNode!==body) throw problem('目录插入位置必须为明确顶层段落之前',422)
  }
  if (!anchor) throw problem('无法定位目录',422)
  let paraId = anchor.getAttributeNS(W14,'paraId')
  if(!paraId){paraId=randomBytes(4).toString('hex').toUpperCase();anchor.setAttributeNS(W14,'w14:paraId',paraId)}
  parts['word/document.xml']=encode(doc)
  const prepared = zipSync(parts)
  const entries = readOoxmlDocument(prepared, { resolveListMarkers: true }).paragraphs
    .flatMap((p, index) => !p.generatedToc && p.outlineLevel >= firstLevel && p.outlineLevel <= lastLevel && p.text.trim()
      ? [{ index, level:p.outlineLevel, text:tocEntryText(tocHeadingLabel(p.text, p.listMarker)) }] : [])
  if(!entries.length)throw problem('没有符合目录层级的正文标题',422)
  const headings = entries.map(entry => entry.text)
  return { bytes: prepared, paraId, headings, entries, firstLevel, lastLevel, mode: request.mode === 'refresh' ? 'refresh' : 'insert' }
}

export function writeNativeToc(prepared, signal) {
  const parts = unpack(prepared.bytes), doc = xml(parts['word/document.xml'])
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const paragraphs = []
  const scan = node => {
    if (node.namespaceURI === W && ['del', 'moveFrom'].includes(node.localName)) return
    if (node.namespaceURI === W && node.localName === 'p') { paragraphs.push(node); return }
    for (const child of elements(node)) scan(child)
  }
  scan(body)
  if (!prepared.entries.length) throw problem('没有符合目录层级的正文标题', 422)
  const anchor = paragraphs.find(p => p.getAttributeNS(W14, 'paraId') === prepared.paraId)
  const old = prepared.mode === 'refresh' ? locateToc(doc) : null
  if(prepared.mode==='refresh'&&!old)throw problem('目录位置已失效',422)
  const oldPages=pageEntries(old)
  const oldLabels = legacyPageLabels(old)
  const titles = Map.groupBy(prepared.entries, entry => entry.text)
  const add = (parent, name, attrs = {}) => {
    const node = doc.createElementNS(W, `w:${name}`)
    for (const [key, value] of Object.entries(attrs)) node.setAttributeNS(W, `w:${key}`, String(value))
    parent.appendChild(node)
    return node
  }
  let content, next
  if (old) {
    content=old.content
    next=old.cache.at(-1).nextSibling
    for(const row of old.cache) content.removeChild(row)
  } else {
    if (!anchor || anchor.parentNode !== body) throw problem('目录位置已失效', 422)
    const block=doc.createElementNS(W,'w:sdt')
    const pr = add(block, 'sdtPr')
    add(add(pr, 'docPartObj'), 'docPartGallery', { val:'Table of Contents' })
    body.insertBefore(block, anchor)
    content=add(block,'sdtContent')
  }
  const bookmarks = [...doc.getElementsByTagNameNS(W, 'bookmarkStart')]
  const names = new Set(bookmarks.map(node => node.getAttributeNS(W, 'name')))
  let id = Math.max(0, ...bookmarks.map(node => Number(node.getAttributeNS(W, 'id')) || 0))
  const usedPages=new Set()
  for (const [index, entry] of prepared.entries.entries()) {
    signal?.throwIfAborted()
    const target = paragraphs[entry.index]
    if (!target) throw problem('目录标题位置失效', 422)
    const candidates=elements(target).filter(n=>n.namespaceURI===W&&n.localName==='bookmarkStart').map(n=>attr(n,'name')).filter(n=>/^_Toc/u.test(n))
    const matching=candidates.filter(name=>oldPages.has(name))
    if(matching.length>1)throw problem('目录标题对应多个页码书签，未刷新目录',422)
    let name=matching[0]??candidates[0]
    if (!name) {
      do { name = `_TocPi${++id}` } while (names.has(name))
      names.add(name)
      const start = add(target, 'bookmarkStart', { id, name })
      target.insertBefore(start, elements(target).find(n => n !== start && n.localName !== 'pPr') || null)
      add(target, 'bookmarkEnd', { id })
    }
    const p = add(content, 'p')
    if(next)content.insertBefore(p,next)
    const pr=add(p,'pPr')
    add(pr, 'pStyle', { val:`TOC${entry.level}` })
    const retained=oldPages.get(name)
    const legacy = titles.get(entry.text)?.length === 1 ? oldLabels.get(entry.text) : null
    const cached = !retained && legacy && (!names.has(legacy.name) || candidates.includes(legacy.name)) ? legacy : null
    const tabs = retained?.tabs ?? cached?.tabs
    if(tabs)pr.appendChild(tabs.cloneNode(true))
    if (index === 0) {
      add(add(p, 'r'), 'fldChar', { fldCharType:'begin', dirty:'true' })
      const instruction = add(add(p, 'r'), 'instrText')
      instruction.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      instruction.textContent = ` TOC \\o "${prepared.firstLevel}-${prepared.lastLevel}" \\h \\z \\u `
      add(add(p, 'r'), 'fldChar', { fldCharType:'separate' })
    }
    const link=add(p,'hyperlink',{anchor:name})
    add(add(link,'r'),'t').textContent=entry.text
    if(retained) {
      if(usedPages.has(name))throw problem('目录页码书签重复，未刷新目录',422)
      usedPages.add(name)
      for(const run of retained.suffix)link.appendChild(run.cloneNode(true))
    } else {
      add(add(link,'r'),'tab')
      add(add(link,'r'),'fldChar',{fldCharType:'begin',dirty:'true'})
      const field=add(add(link,'r'),'instrText')
      field.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
      field.textContent=` PAGEREF ${name} \\h `
      add(add(link,'r'),'fldChar',{fldCharType:'separate'})
      if (cached) add(add(link,'r'),'t').textContent = cached.label
      add(add(link,'r'),'fldChar',{fldCharType:'end'})
    }
    if (index === prepared.entries.length - 1 && !old?.terminal) add(add(p, 'r'), 'fldChar', { fldCharType:'end' })
  }
  parts['word/document.xml'] = encode(doc)
  return zipSync(parts)
}

export function validateNativeToc(prepared, output, headings, levels, trackedParagraphs = []) {
  const before=unpack(prepared),after=unpack(output)
  const source=xml(before['word/document.xml']),result=xml(after['word/document.xml'])
  const sourceRegion=locateToc(source), outputRegion=locateToc(result)
  if(!outputRegion)throw problem('原生目录生成结果无效',422)
  if (levels !== undefined && Number(levelSwitch.exec(outputRegion.instruction.textContent)?.[1]) !== levels) {
    throw problem('目录级数回读与模板不一致', 422)
  }
  const outputCache=outputRegion.cache
  const links=outputCache.flatMap(p=>[...p.getElementsByTagNameNS(W,'hyperlink')])
  if(!links.length)throw problem('原生目录没有可跳转的章节条目',422)
  if (headings) {
    const labels = outputCache.map(p => {
      let value = ''
      const read = node => {
        if(node.namespaceURI===W&&['pPr','rPr'].includes(node.localName))return
        if(node.namespaceURI===W && node.localName==='t')value+=node.textContent
        else if(node.namespaceURI===W && node.localName==='tab')value+='\t'
        else for(const child of elements(node))read(child)
      }
      read(p)
      return value.split('\t')[0].trim()
    }).filter(Boolean)
    const matches = (value, index) => value === headings[index] ||
      !descendants(outputCache[index],'instrText').some(n=>pageCode.test(n.textContent)) && value.startsWith(headings[index]) && /^[0-9ivxlcdm]+$/i.test(value.slice(headings[index].length).trim())
    if (labels.length !== headings.length || labels.some((value,index)=>!matches(value,index))) throw problem(`目录条目与正文标题或自动编号不一致（实际${labels.length}项，预期${headings.length}项），拒绝保存`,422)
  }
  const anchors=new Set(links.map(n=>attr(n,'anchor')))
  const bookmarks=descendants(result,'bookmarkStart')
  if(anchors.size!==links.length||[...anchors].some(name=>!name||bookmarks.filter(n=>attr(n,'name')===name).length!==1))throw problem('目录跳转目标缺失或不唯一',422)
  const originalPages=pageEntries(sourceRegion), renewedPages=pageEntries(outputRegion)
  if((originalPages.size||renewedPages.size)&&[...anchors].some(name=>!renewedPages.has(name)))throw problem('目录刷新丢失了页码域或页码域与跳转不匹配，拒绝保存',422)
  const sourceMarks=descendants(source,'bookmarkStart')
  const selectedParagraphs=new Set(bookmarks.filter(n=>anchors.has(attr(n,'name'))).map(n=>n.parentNode))
  for(const [name,original] of originalPages) {
    const match=bookmarks.find(n=>attr(n,'name')===name)
    if(!anchors.has(name)&&!(sourceMarks.some(n=>attr(n,'name')===name)&&match&&selectedParagraphs.has(match.parentNode)))continue
    const next=renewedPages.get(name)
    const signature=e=>e.tabs?canonical(e.tabs):null
    if(!next || !anchors.has(name) || signature(original)!==signature(next) || original.suffix.map(n=>canonical(n)).join()!==next.suffix.map(n=>canonical(n)).join())throw problem('目录刷新丢失了原有页码域或制表位，拒绝保存',422)
  }
  const cachedPageNumbers=[...renewedPages.values()].filter(e=>e.cached).length
  const directory={nativeField:true,resolvedLinks:links.length,pageFields:renewedPages.size,cachedPageNumbers,
    cacheStatus:cachedPageNumbers===0?'pending-update':cachedPageNumbers===links.length?'retained-unverified':'partially-cached',previewDisplay:'not-checked',pageAccuracy:'not-verified'}
  const originalMarks=[...source.getElementsByTagNameNS(W,'bookmarkStart')]
  const originalNames=new Set(originalMarks.map(n=>n.getAttributeNS(W,'name')))
  const originalIds=new Set([...originalMarks,...source.getElementsByTagNameNS(W,'bookmarkEnd')].map(n=>n.getAttributeNS(W,'id')))
  const directoryBookmarks = new Set([...anchors].filter(name=>/^_Toc/u.test(name)&&!originalNames.has(name)))
  let paragraphIndices
  if (trackedParagraphs.length) {
    const preservedIndices = (doc, region) => {
      const cache = new Set(region?.cache)
      const body = doc.getElementsByTagNameNS(W,'body')[0]
      return paragraphNodes(body).flatMap((node,index) => cache.has(node) ? [] : [index])
    }
    const previous = preservedIndices(source,sourceRegion)
    const next = preservedIndices(result,outputRegion)
    if (previous.length !== next.length) throw problem('目录刷新后无法验证正文段落位置',422)
    const positions = new Map(previous.map((index,offset) => [index,next[offset]]))
    paragraphIndices = Object.fromEntries(trackedParagraphs.filter(index => positions.has(index)).map(index => [index,positions.get(index)]))
  }
  for(const region of [sourceRegion,outputRegion].filter(Boolean)) {
    for(const row of region.cache)region.content.removeChild(row)
    if(!sourceRegion && region.block && !elements(region.content).length)region.block.parentNode.removeChild(region.block)
  }
  // 仅允许在保护性比对中排除本次新生成的目录书签。
  for (const doc of [source, result]) {
    for (const link of [...doc.getElementsByTagNameNS(W, 'hyperlink')]) directoryBookmarks.delete(link.getAttributeNS(W, 'anchor'))
  }
  const clean=doc=>{
    const ids=new Set()
    for(const n of [...doc.getElementsByTagNameNS(W,'bookmarkStart')]) {
      const id=n.getAttributeNS(W,'id')
      if(doc===result && directoryBookmarks.has(n.getAttributeNS(W,'name')) && !originalIds.has(id)) {
        ids.add(id);n.parentNode.removeChild(n)
      }
    }
    for(const n of [...doc.getElementsByTagNameNS(W,'bookmarkEnd')])if(ids.has(n.getAttributeNS(W,'id')))n.parentNode.removeChild(n)
    for(const n of [...doc.getElementsByTagName('*')]){n.removeAttributeNS(W14,'paraId');n.removeAttributeNS(W14,'textId')}
  }
  clean(source);clean(result)
  if(canonical(source.documentElement)!==canonical(result.documentElement))throw problem('原生目录操作改变了非目标正文或格式，拒绝保存',422)
  // 上方已对掩码处理后的正文执行过更严格的比对。
  const validation=compareProtectedParts(before,{...after,'word/document.xml':before['word/document.xml']})
  validation.checks.push('真实TOC域及章节跳转验证','目录标题及自动编号回读验证','非目录正文与格式保持')
  return {...validation,directory,...(paragraphIndices && {paragraphIndices}),limitations:[...validation.limitations,'目录页码未核验；旧缓存不代表已重算']}
}

// 复用现有原生段落格式化边界，绝不伪造页码。
export async function formatTocEntries(bytes, signal, formatParagraphs) {
  const { ps, body, reader } = readTabContext(bytes)
  const operations = []
  for (const [index, p] of reader.paragraphs.entries()) {
    if (!(p.generatedToc || /^TOC\d+$/i.test(p.styleId || '')) || p.tableNestingLevel || !p.text.trim()) continue
    if (!/^[^\t]+\t[0-9IVXLCDMivxlcdm]+\s*$/.test(p.text)) continue
    const position = singleColumnWidthAt(ps[index], body) / 20
    operations.push({ scope: 'indices', indices: [index], paragraph: { tocPageTabPosition: position, alignment: 'Left', firstLineIndent: 0, rightIndent: 0 } })
  }
  if (!operations.length) {
    return {
      bytes,
      affected: 0,
      validation: {
        status: 'unverified',
        checks: ['未找到可安全格式化的原生目录页码条目'],
        limitations: ['未重算目录页码；非标准条目须单独检查'],
      },
    }
  }
  let result = { bytes, affected: 0 }
  for (let start = 0; start < operations.length; start += 30) {
    const next = await formatParagraphs(result.bytes, operations.slice(start, start + 30), signal)
    result = { ...next, affected: result.affected + next.affected }
  }
  result.validation.limitations.push('目录页码未重算；实际分页需页面验收')
  return result
}
