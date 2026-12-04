import {zipSync} from 'fflate'
import {canonical, problem, unpack, W, xml} from '../package.ts'
import { validPageLabel } from '../directory/toc-layout.ts'
import {paragraphNodes, textOf} from '../ooxml-reader.ts'
import {inspect} from '../structure.ts'
import {thesisLayout} from '../templates/layout-template-roles.ts'
import {encodeXml} from '../word-parts.ts'

const main='word/document.xml'
const is=(n,key)=>n?.namespaceURI===W&&n.localName===key
const el=n=>[...n.childNodes].filter(child=>child.nodeType===1)
const nodes=(n,key)=>[...n.getElementsByTagNameNS(W,key)]
const attr=(n,k)=>n?.getAttributeNS(W,k)
const key=s=>s.normalize('NFC').replace(/\s/gu,'')
const caption=/^[图表]\s*\d+(?:[.\-－]\d+)*\s*[：:]\s*\S/u
const captionList=/^(?:插图|插图清单|图目录|表格|附表清单|表目录)$/u
const error=()=>problem('图表清单、题注或页码边界无法唯一确认，未修改清单。',422)

function payload(run, name) {
  if(!is(run,'r'))return
  const children=el(run).filter(n=>!is(n,'rPr'))
  if(children.length===1&&is(children[0],name))return children[0]
}
const field=(run,type)=>attr(payload(run,'fldChar'),'fldCharType')===type

function readRow(row) {
  const runs=el(row).filter(n=>!is(n,'pPr'))
  const tabs=runs.flatMap((r,i)=>payload(r,'tab')?[i]:[])
  if(tabs.length!==1||tabs[0]===0||nodes(row,'sectPr').length||nodes(row,'pPrChange').length||nodes(row,'rPrChange').length)throw error()
  const contents=runs.slice(0,tabs[0]).map(r=>payload(r,'t'))
  if(contents.some(x=>!x))throw error()
  const label=contents.map(x=>x.textContent).join('')
  if(!caption.test(label))throw error()
  let suffix=runs.slice(tabs[0]+1), name, controls=[]
  if(field(suffix[0],'begin')) {
    const code=payload(suffix[1],'instrText')?.textContent
    name=/^ PAGEREF (PiCaptionPage\d+) \\h $/u.exec(code??'')?.[1]
    if(!name||!field(suffix[2],'separate')||!field(suffix.at(-1),'end'))throw error()
    controls=[...suffix.slice(0,3),suffix.at(-1)]
    suffix=suffix.slice(3,-1)
  }
  const numbers=suffix.map(r=>payload(r,'t'))
  const labelCache=numbers.map(n=>n?.textContent??'').join('').trim()
  if(!numbers.length||numbers.some(n=>!n)||!(name ? labelCache === '' || validPageLabel(labelCache) : /^\d{1,6}$/u.test(labelCache)))throw error()
  return {label,name,controls,first:suffix[0],cached:labelCache,resultNodes:numbers}
}

export function boundCaptionListCache(doc) {
  const body = nodes(doc,'body')[0]
  const starts = Map.groupBy(nodes(body,'bookmarkStart'), node => attr(node,'name'))
  const ends = Map.groupBy(nodes(body,'bookmarkEnd'), node => attr(node,'id'))
  const entries = new Map()
  const rows = new Set()
  for (const code of nodes(body,'instrText')) {
    if (!/^\s*PAGEREF\s+PiCaptionPage\d+\b/u.test(code.textContent)) continue
    const row = code.parentNode?.parentNode
    const control = row?.parentNode
    if (!is(row,'p') || !is(control,'sdtContent') || !is(control.parentNode,'sdt') || control.parentNode.parentNode !== body || rows.has(row)) throw error()
    rows.add(row)
    const entry = readRow(row)
    const marks = starts.get(entry.name)
    const target = marks?.[0]?.parentNode
    const closing = ends.get(attr(marks?.[0],'id'))
    if (!entry.name || entries.has(entry.name) || marks?.length !== 1 || !is(target,'p') || target.parentNode !== body ||
        closing?.length !== 1 || closing[0].parentNode !== target || el(target).indexOf(marks[0]) >= el(target).indexOf(closing[0]) ||
        key(textOf(target)) !== key(entry.label)) throw error()
    entries.set(entry.name,entry)
  }
  return entries
}

// 仅将已有目录标签绑定到现有题注，绝不臆测页码。
export async function bindCaptionListPages(source,signal,{optional=false}={}) {
  const parts=unpack(source),doc=xml(parts[main]),body=nodes(doc,'body')[0]
  const paragraphs=paragraphNodes(body), blocks=el(body)
  if (optional && !paragraphs.some(p => captionList.test(textOf(p).trim()))) return {bytes:source,anchors:[],affected:0,verifiedCount:0,hasChanges:false,validation:{checks:[]}}
  const data=await inspect(source),{toc,chapter}=thesisLayout(data)
  const listStart = toc ?? -1
  const listEnd = chapter ?? data.paragraphs.length
  const listHeadings = data.paragraphs.slice(listStart+1, listEnd)
    .filter(p => !p.tableNestingLevel && captionList.test(p.text.trim()))
  if (optional && !listHeadings.length) return {bytes:source,anchors:[],affected:0,verifiedCount:0,hasChanges:false,validation:{checks:[]}}
  if(paragraphs.length!==data.paragraphs.length)throw error()
  const index=new Map(paragraphs.map((p,i)=>[p,i]))
  const candidates=new Set()
  for(const p of listHeadings) {
    const heading=paragraphs[p.index],parent=heading.parentNode
    const inControl=is(parent,'sdtContent')&&is(parent.parentNode,'sdt')&&parent.parentNode.parentNode===body
    if(inControl&&el(parent)[0]===heading)candidates.add(parent)
    if(parent===body){
      const next=blocks[blocks.indexOf(heading)+1]
      if(is(next,'sdt'))for(const ctl of el(next).filter(n=>is(n,'sdtContent')))candidates.add(ctl)
    }
  }
  if (optional && !candidates.size && listHeadings.every(p => /^(?:插图|表格)$/u.test(p.text.trim()))) {
    return {bytes:source,anchors:[],affected:0,verifiedCount:0,hasChanges:false,validation:{checks:[]}}
  }
  if(!Number.isInteger(toc)||!Number.isInteger(chapter))throw error()
  const list=[...candidates].flatMap(ctl=>el(ctl)).filter(row=>{
    const i=index.get(row),p=data.paragraphs[i]
    if(!is(row,'p')||!p||i<=toc||i>=chapter)throw error()
    if(!p.text.trim()||captionList.test(p.text.trim()))return false
    return true
  })
  if(!list.length||list.length>100||new Set(list).size!==list.length)throw error()
  const captions=Map.groupBy(data.paragraphs.slice(chapter).filter(p=>!p.tableNestingLevel&&!p.textTruncated&&caption.test(p.text.trim())&&
    (p.role==='caption'||p.role==='inline-picture')&&paragraphs[p.index].parentNode===body), p=>key(p.text))
  const starts=nodes(doc,'bookmarkStart'), ends=Map.groupBy(nodes(doc,'bookmarkEnd'),n=>attr(n,'id'))
  const names=Map.groupBy(starts,n=>attr(n,'name'))
  let next=1+Math.max(0,...[...starts,...nodes(doc,'bookmarkEnd')].map(n=>Number(attr(n,'id'))))
  if(!Number.isSafeInteger(next)||next>2147483500)throw error()
  const make=(tag,attrs={})=>{
    const n=doc.createElementNS(W,`w:${tag}`)
    for(const [k,v] of Object.entries(attrs))n.setAttributeNS(W,`w:${k}`,String(v))
    return n
  }
  const targets=new Set(), anchors=[], changed=[], original=canonical(doc.documentElement)
  const insert=(row,before,child)=>{const r=make('r');r.appendChild(child);row.insertBefore(r,before)}
  for(const row of list){
    signal?.throwIfAborted()
    const {label,name,first,cached,resultNodes}=readRow(row), hits=captions.get(key(label))
    const values=resultNodes.map(node=>node.textContent)
    if(hits?.length!==1||targets.has(hits[0].index))throw error()
    const i=hits[0].index, target=paragraphs[i]
    targets.add(i)
    if(name){
      const marks=names.get(name), start=marks?.[0], end=ends.get(attr(start,'id'))
      if(marks?.length!==1||start.parentNode!==target||end?.length!==1||end[0].parentNode!==target||el(target).indexOf(start)>=el(target).indexOf(end[0]))throw error()
      anchors.push(name)
      if(cached) {
        for(const node of resultNodes)node.textContent=''
        changed.push({row:index.get(row),i,bookmark:name,values})
      }
      continue
    }
    while(names.has(`PiCaptionPage${next}`))next++
    const id=next++, bookmark=`PiCaptionPage${id}`, anchor=el(target).find(n=>!is(n,'pPr'))
    if(!anchor||!Number.isSafeInteger(id)||id>2147483647)throw error()
    target.insertBefore(make('bookmarkStart',{id,name:bookmark}),anchor)
    target.appendChild(make('bookmarkEnd',{id}))
    insert(row,first,make('fldChar',{fldCharType:'begin',dirty:'true'}))
    const instruction=make('instrText')
    instruction.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
    instruction.textContent=` PAGEREF ${bookmark} \\h `
    insert(row,first,instruction)
    insert(row,first,make('fldChar',{fldCharType:'separate'}))
    insert(row,null,make('fldChar',{fldCharType:'end'}))
    anchors.push(bookmark)
    for(const node of resultNodes)node.textContent=''
    changed.push({row:index.get(row),i,id,bookmark,values})
  }
  if(changed.length){
    const output=encodeXml(doc), reopened=xml(output), ps=paragraphNodes(nodes(reopened,'body')[0])
    for(const {row,i,id,bookmark,values} of changed){
      const r=ps[row], evidence=readRow(r), target=ps[i]
      if(evidence.name!==bookmark||evidence.cached||evidence.resultNodes.length!==values.length)throw error()
      evidence.resultNodes.forEach((node,offset)=>{node.textContent=values[offset]})
      if(id!==undefined){
        const start=nodes(target,'bookmarkStart').find(n=>attr(n,'name')===bookmark&&attr(n,'id')===String(id))
        const end=nodes(target,'bookmarkEnd').find(n=>attr(n,'id')===String(id))
        if(!start||!end)throw error()
        for(const n of evidence.controls)r.removeChild(n)
        target.removeChild(start);target.removeChild(end)
      }
    }
    if(canonical(reopened.documentElement)!==original)throw error()
    parts[main]=output
  }
  signal?.throwIfAborted()
  return {bytes:changed.length?zipSync(parts):source,affected:changed.length,verifiedCount:list.length,anchors,
    validation:{status:'passed',checks:['图表清单页码域与唯一对应题注已回读','保留原文字和非目标内容，清除旧页码数字'],limitations:['实际页码未核验']}}
}
