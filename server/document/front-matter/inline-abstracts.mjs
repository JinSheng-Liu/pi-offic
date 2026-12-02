import {zipSync} from 'fflate'
import {canonical, problem, unpack, W, xml} from '../package.mjs'
import {paragraphNodes} from '../ooxml-reader.mjs'
import {encodeXml} from '../word-parts.mjs'

const children = node => Array.from(node.childNodes).filter(n => n.nodeType === 1)
const is = (node, name) => node?.namespaceURI === W && node.localName === name
export const abstractLabel = /^(中文摘要|摘\s*要|英文摘要|Abstract|Résumé)(?:\s*[:：]\s*(.*))?$/isu
const prefix = /^\s*(?:中文摘要|摘\s*要|英文摘要|Abstract|Résumé)\s*[:：]/iu
const main = 'word/document.xml'

function plan(p) {
  if (!is(p?.parentNode, 'body') || p.getElementsByTagNameNS(W,'rPrChange').length) return
  const items=children(p), pr=items.find(n=>is(n,'pPr')), runs=items.filter(n=>is(n,'r'))
  if (items.length!==runs.length+Number(Boolean(pr)) || pr && !children(pr).every(n=>is(n,'rPr') || is(n,'pStyle'))) return
  const texts=runs.map(r=>children(r).filter(n=>!is(n,'rPr')))
  if (texts.some(nodes=>nodes.length!==1 || !is(nodes[0],'t'))) return
  const value=texts.map(([t])=>t.textContent).join(''), length=prefix.exec(value)?.[0].length
  if (!length || !value.slice(length).trim()) return
  return {pr,runs,texts,value,length}
}

export function abstractSplitTargets(bytes, indices) {
  if(!indices.length)return []
  const paragraphs=paragraphNodes(xml(unpack(bytes)[main]).getElementsByTagNameNS(W,'body')[0])
  return indices.flatMap(index=>plan(paragraphs[index]) ? [{index,anchor:canonical(paragraphs[index])}] : [])
}

export function splitInlineAbstracts(bytes, targets) {
  if(!targets.length)return bytes
  const parts=unpack(bytes), doc=xml(parts[main]), paragraphs=paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0])
  for(const {index,anchor} of targets) {
    const p=paragraphs[index], split=plan(p)
    if(!split || canonical(p)!==anchor)throw problem('同段摘要边界已变化，未提交',422)
    const {pr,runs,texts,value,length}=split
    const heading=doc.createElementNS(W,'w:p')
    // Keep identity, style and other paragraph metadata on the original body paragraph.
    if(pr)heading.appendChild(pr.cloneNode(true))
    p.parentNode.insertBefore(heading,p)
    let offset=0
    for(const [i,run] of runs.entries()) {
      const [text]=texts[i], end=offset+text.textContent.length
      if(end<=length)heading.appendChild(run)
      else if(offset<length) {
        const left=run.cloneNode(true), splitAt=length-offset
        const part=left.getElementsByTagNameNS(W,'t')[0]
        part.textContent=text.textContent.slice(0,splitAt)
        text.textContent=text.textContent.slice(splitAt)
        for(const node of [part,text])if(/^\s|\s$/u.test(node.textContent))node.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
        heading.appendChild(left)
      }
      offset=end
    }
    const read=node=>Array.from(node.getElementsByTagNameNS(W,'t'),n=>n.textContent).join('')
    if(read(heading)!==value.slice(0,length)||read(p)!==value.slice(length))throw problem('同段摘要拆分改变了原文，未提交',422)
  }
  parts[main]=encodeXml(doc)
  return zipSync(parts)
}
