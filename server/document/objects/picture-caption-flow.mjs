import {zipSync} from 'fflate'
import {canonical,digest,problem,unpack,W,xml} from '../package.mjs'
import {paragraphNodes} from '../ooxml-reader.mjs'
import {flowObjects,flowTarget,WP} from './object-flow.mjs'
import {isNumberedFigureCaption} from './caption-label.mjs'
import {encodeXml} from '../word-parts.mjs'

const main='word/document.xml'
const elements=node=>[...node.childNodes].filter(n=>n.nodeType===1)
const invalid=()=>problem('图片与同段题注不能安全拆分，未修改。',422)

// Internal candidate computation only. The caller must authorize the targets,
// rebind indices, refresh page references and verify the complete candidate.
export function splitPictureCaptions(source,targets,signal,{lineTwips=500}={}) {
  if(!targets.length||targets.length>10||new Set(targets.map(t=>t.index)).size!==targets.length)throw invalid()
  const parts=unpack(source),before=xml(parts[main])
  const body=before.getElementsByTagNameNS(W,'body')[0],paragraphs=paragraphNodes(body)
  const anchors=[...before.getElementsByTagNameNS(WP,'anchor')]
  const selected=targets.map(({index,title,objectIndex,objectHash,previousParagraph=false,inline=false})=>{
    if(!Number.isSafeInteger(index)||index<0)throw invalid()
    const caption=paragraphs[index], hostIndex=previousParagraph?index-1:index
    const p=paragraphs[hostIndex]
    if(!p||!caption||caption.parentNode!==body||p.parentNode!==body||
      p.getElementsByTagNameNS(W,'drawing').length!==1)throw invalid()
    if(previousParagraph&&([...p.childNodes].length===0||caption.getElementsByTagNameNS(W,'drawing').length||
      p.getElementsByTagNameNS(W,'bookmarkStart').length||p.getElementsByTagNameNS(W,'bookmarkEnd').length ||
      elements(body).indexOf(caption)!==elements(body).indexOf(p)+1))throw invalid()
    const drawing=p.getElementsByTagNameNS(W,'drawing')[0]
    const object=p.getElementsByTagNameNS(WP,inline?'inline':'anchor')[0]
    if (!object || object.parentNode !== drawing || drawing.parentNode.parentNode !== p) throw invalid()
    if (inline) {
      if (previousParagraph || elements(drawing).length !== 1 || objectHash !== canonical(object)) throw invalid()
    } else {
      try{flowTarget(object,'inlinePicture')}catch{throw invalid()}
      if(!title||object.getElementsByTagNameNS(WP,'docPr')[0]?.getAttribute('name')!==title||
        (objectHash!==undefined?(objectIndex!==anchors.indexOf(object)||objectHash!==canonical(object)):
          anchors.filter(a=>a.getElementsByTagNameNS(WP,'docPr')[0]?.getAttribute('name')===title).length!==1)||
        !['0','false'].includes(object.getAttribute('behindDoc')))throw invalid()
    }
    const run=drawing.parentNode,children=elements(p)
    if(elements(run).some(n=>n.namespaceURI!==W||!['rPr','drawing'].includes(n.localName)))throw invalid()
    if(children.some(n=>n.namespaceURI!==W||!['pPr','r','bookmarkStart','bookmarkEnd'].includes(n.localName)))throw invalid()
    if(['sectPr','br','fldChar','instrText','fldSimple','ins','del','numPr'].some(name=>p.getElementsByTagNameNS(W,name).length))throw invalid()
    const pageBreak=p.getElementsByTagNameNS(W,'pageBreakBefore')[0]
    if(pageBreak && (!inline || !['0','false','off'].includes(pageBreak.getAttributeNS(W,'val'))))throw invalid()
    for(const r of children.filter(n=>n.localName==='r'&&n!==run)){
      if(elements(r).some(n=>n.namespaceURI!==W||!['rPr','t'].includes(n.localName)))throw invalid()
    }
    const text=[...caption.getElementsByTagNameNS(W,'t')].map(n=>n.textContent).join('')
    if(!(inline ? isNumberedFigureCaption(text) : /^图\s*\d+(?:[.－-]\d+)*\s*[:：]?\s*\S/u.test(text))||text.length>300||
      children.slice(0,children.indexOf(run)).some(n=>n.getElementsByTagNameNS(W,'t').length))throw invalid()
    return {index,hostIndex,inline,objectIndex:anchors.indexOf(object),runPosition:[...p.childNodes].indexOf(run)}
  })
  if(selected.some(item=>selected.some(other=>item!==other&&item.hostIndex===other.index)))throw invalid()
  const objectIndices=selected.filter(t=>!t.inline).map(t=>t.objectIndex)
  const converted=objectIndices.length ? flowObjects(source,{scope:'floatingObjects',objectLayout:'inlinePicture',objectIndices},signal)
    : {bytes:source,validation:{checks:[]}}
  const convertedParts=unpack(converted.bytes),doc=xml(convertedParts[main])
  const outputBody=doc.getElementsByTagNameNS(W,'body')[0],convertedParagraphs=paragraphNodes(outputBody)
  for(const {index,hostIndex} of selected){
    signal?.throwIfAborted()
    const p=convertedParagraphs[index], run=convertedParagraphs[hostIndex].getElementsByTagNameNS(W,'drawing')[0].parentNode
    const host=doc.createElementNS(W,'w:p'),pr=doc.createElementNS(W,'w:pPr')
    const keep=doc.createElementNS(W,'w:keepNext'),spacing=doc.createElementNS(W,'w:spacing')
    spacing.setAttributeNS(W,'w:line',String(lineTwips));spacing.setAttributeNS(W,'w:lineRule','atLeast')
    pr.appendChild(keep);pr.appendChild(spacing);host.appendChild(pr);host.appendChild(run)
    p.parentNode.insertBefore(host,p)
  }
  const output=encodeXml(doc),check=xml(output),saved=paragraphNodes(check.getElementsByTagNameNS(W,'body')[0])
  const sorted=selected.toSorted((a,b)=>a.index-b.index)
  for(let n=sorted.length-1;n>=0;n--){
    const target=sorted[n],host=saved[target.index+n],caption=saved[target.index+n+1]
    const run=host.getElementsByTagNameNS(W,'drawing')[0]?.parentNode
    if(!run||host.nextSibling!==caption)throw invalid()
    const originalHost=target.hostIndex===target.index?caption:saved[target.hostIndex+n]
    originalHost.insertBefore(run,originalHost.childNodes[target.runPosition]??null)
    host.parentNode.removeChild(host)
  }
  if(canonical(check.documentElement)!==canonical(xml(convertedParts[main]).documentElement))throw invalid()
  for(const key of new Set([...Object.keys(parts),...Object.keys(convertedParts)])){
    if(key!==main&&(!parts[key]||!convertedParts[key]||digest(parts[key])!==digest(convertedParts[key])))throw invalid()
  }
  signal?.throwIfAborted()
  return {bytes:zipSync({...convertedParts,[main]:output}),
    paragraphMap:paragraphs.map((_,index)=>index+sorted.filter(t=>t.index<=index).length),
    pictures:sorted.map((t,n)=>({oldIndex:t.index,index:t.index+n,captionIndex:t.index+n+1})),
    validation:{status:'passed',checks:[...converted.validation.checks,'图片独立段落精确还原验证','原题注格式、文字与书签保持'],
      limitations:['候选结构已核验；尚需重绑定目标、页码更新及全文视觉验收']}}
}
