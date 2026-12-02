import { unpack, xml, W, problem } from '../package.mjs'
import { readOoxmlDocument } from '../ooxml-reader.mjs'
import { readSingleColumnWidthAt } from './section-columns.mjs'

export const children=(n,name)=>Array.from(n?.childNodes||[]).filter(c=>c.nodeType===1&&(!name||c.namespaceURI===W&&c.localName===name))
export function readTabContext(bytes){
  const parts=unpack(bytes),doc=xml(parts['word/document.xml']),body=doc.getElementsByTagNameNS(W,'body')[0],ps=[]
  const walk=n=>{if(n.namespaceURI===W&&n.localName==='p'){ps.push(n);return}for(const c of children(n))walk(c)}
  walk(body)
  return {parts,doc,body,ps,reader:readOoxmlDocument(bytes)}
}
export function singleColumnWidthAt(p,body){
  const width = readSingleColumnWidthAt(p, body)
  if(width===null||width<100||width>14400)throw problem('无法确认目标所在分节的单栏版心宽度',422)
  return width
}
