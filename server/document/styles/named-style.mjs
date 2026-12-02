import {isDeepStrictEqual} from 'node:util'
import {zipSync} from 'fflate'
import { encodeXml as serialize } from '../word-parts.mjs'
import {unpack,xml,W,digest,canonical,compareProtected,problem} from '../package.mjs'
import {readOoxmlDocument} from '../ooxml-reader.mjs'
import {fontProperties,paragraphProperties} from '../../../shared/ooxml-format-properties.mjs'
import {studioStyleFamily} from '../../../shared/style-gallery.mjs'
const children=n=>Array.from(n?.childNodes||[]).filter(n=>n.nodeType===1)
const child=(n,name)=>children(n).find(n=>n.namespaceURI===W&&n.localName===name)
function add(parent,name,attributes={}) {
 const node=parent.ownerDocument.createElementNS(W,`w:${name}`)
 for(const [key,value] of Object.entries(attributes))node.setAttributeNS(W,`w:${key}`,String(value))
 parent.appendChild(node);return node
}
function removeProperties(container,properties) {
 for(const prop of properties) {
  const node=child(container,prop.localName)
  if(!node)continue
  for(const key of Object.keys(prop.attributes))node.removeAttributeNS(W,key)
  if(!node.attributes.length&&!children(node).length)container.removeChild(node)
 }
}
// Immutable derived styles avoid changing any paragraph outside the selected scope.
export async function applyNamedStyles(bytes,operations,signal,formatParagraphs,paragraphNodes) {
 const original=readOoxmlDocument(bytes), selected=new Set()
 const groups=operations.map(op=>{
  const indices=[...new Set(op.indices)]
  for(const i of indices){
   if(!original.paragraphs[i]||original.paragraphs[i].generatedToc||selected.has(i))throw problem('命名样式目标无效或重叠',422)
   selected.add(i)
  }
  const emphasisKeys=op.preserveInlineEmphasis?['bold','italic'].filter(key=>op.font?.[key]!==undefined):[]
  const baseFont=Object.fromEntries(Object.entries(op.font||{}).filter(([key])=>!emphasisKeys.includes(key)))
  return {op,indices,emphasisKeys,baseFont}
 })
 const direct=groups.flatMap(({op,indices,baseFont})=>Object.keys(baseFont).length||Object.keys(op.paragraph||{}).length
  ? [{scope:'indices',indices,font:baseFont,paragraph:op.paragraph}] : [])
 const formatted=direct.length?(await formatParagraphs(bytes,direct,signal)).bytes:bytes
 const expected=direct.length?readOoxmlDocument(formatted):original,parts=unpack(formatted)
 if(!parts['word/styles.xml'])throw problem('缺少样式定义',422)
 const styles=xml(parts['word/styles.xml']),document=xml(parts['word/document.xml']),nodes=paragraphNodes(document)
 if(nodes.length!==expected.paragraphs.length)throw problem('样式段落定位不一致',422)
 const applied=new Map()
 const existing=children(styles.documentElement).filter(n=>n.namespaceURI===W&&n.localName==='style')
 const byId=new Map(existing.map(node=>[node.getAttributeNS(W,'styleId'),node]))
 for(const {op,indices,emphasisKeys,baseFont} of groups) {
  const fonts=fontProperties(op.font),runFonts=fontProperties(baseFont),paragraphs=paragraphProperties(op.paragraph)
  if(op.paragraph?.outlineLevel!==undefined)paragraphs.push({localName:'outlineLvl',attributes:{val:String(op.paragraph.outlineLevel-1)}})
  for(const index of indices) {
  signal?.throwIfAborted()
  const p=nodes[index]
  let pr=child(p,'pPr')
  if(!pr){pr=document.createElementNS(W,'w:pPr');p.insertBefore(pr,p.firstChild)}
  // Use the original base, not navigation-only styles introduced by formatting.
  let base=original.paragraphs[index].styleId
  const name=op.styleName.trim()
  const signature=digest(new TextEncoder().encode(JSON.stringify({font:fonts,paragraph:paragraphs}))).slice(0,16)
  const alias=`PiFormat_${signature}`
  const field=(node,key)=>child(node,key)?.getAttributeNS(W,'val')
  const family=(node,id)=>node?.getAttributeNS(W,'customStyle')==='1' && studioStyleFamily(id,field(node,'name'),node.getAttributeNS(W,'type'),field(node,'aliases'))
  const replaces=(node,holder,properties)=>children(child(node,holder)).every(property=>property.namespaceURI===W && !children(property).length &&
    properties.some(spec=>spec.localName===property.localName && Array.from(property.attributes).every(attribute=>
      attribute.namespaceURI===W && Object.hasOwn(spec.attributes,attribute.localName))))
  // Avoid building a new inheritance chain on each revision of a role. A base
  // is removable only if every one of its format attributes is superseded.
  const visited=new Set()
  while (!visited.has(base)) {
   visited.add(base)
   const old=byId.get(base), parent=field(old,'basedOn')
   if (!parent || family(old,base)!==name || !replaces(old,'pPr',paragraphs) || !replaces(old,'rPr',fonts)) break
   base=parent
  }
  const props={name,base,font:fonts,paragraph:paragraphs}
  let id,style,attempt=0
  do {
   const key=attempt ? {...props,attempt} : props
   id=`PiStyle${digest(new TextEncoder().encode(JSON.stringify(key))).slice(0,24)}`
   style=byId.get(id)
   if (!style || family(style,id)===name && field(style,'aliases')===alias && field(style,'basedOn')===(byId.has(base)?base:undefined)) break
   attempt++
  } while (true)
  if(!style) {
   style=add(styles.documentElement,'style',{type:'paragraph',customStyle:'1',styleId:id})
   const displayName=existing.some(n=>child(n,'name')?.getAttributeNS(W,'val')===props.name)?`${props.name} · ${id.slice(-6)}`:props.name
   add(style,'name',{val:displayName});add(style,'aliases',{val:alias})
   if(existing.some(n=>n.getAttributeNS(W,'styleId')===base))add(style,'basedOn',{val:base})
   add(style,'uiPriority',{val:10});add(style,'qFormat')
   for(const [name,properties] of [['pPr',paragraphs],['rPr',fonts]])if(properties.length){const holder=add(style,name);for(const prop of properties)add(holder,prop.localName,prop.attributes)}
   existing.push(style);byId.set(id,style)
  }
  let link=child(pr,'pStyle');if(!link){link=document.createElementNS(W,'w:pStyle');pr.insertBefore(link,pr.firstChild)}
  link.setAttributeNS(W,'w:val',id)
  removeProperties(pr,paragraphs)
  // Visit runs and paragraph marks, but never enter nested drawing text boxes.
  const clear=n=>{
   if(n!==p&&n.namespaceURI===W&&['p','drawing','pict'].includes(n.localName))return
   if(n.namespaceURI===W&&['r','pPr'].includes(n.localName))removeProperties(child(n,'rPr'),n.localName==='r'?runFonts:fonts)
   for(const c of children(n))clear(c)
  }
  clear(p);applied.set(index,{id,op,emphasisKeys})
  }
 }
 parts['word/document.xml']=serialize(document);parts['word/styles.xml']=serialize(styles)
 const output=Buffer.from(zipSync(parts)),actual=readOoxmlDocument(output)
 const validation=compareProtected(bytes,output)
 if(actual.text!==original.text)throw problem('命名样式改变正文内容',422)
 for(const [index,{id,op,emphasisKeys}] of applied) {
  const checkedFont=font=>Object.fromEntries(Object.entries(font).filter(([key])=>!emphasisKeys.includes(key)))
  const checkedRuns=paragraph=>paragraph.runs.map(r=>[checkedFont(r.font),r.effectiveFonts])
  const before=expected.paragraphs[index],after=actual.paragraphs[index]
  if(after.styleId!==id)throw problem('命名样式关联重读失败',422)
   if(!isDeepStrictEqual(checkedFont(before.font),checkedFont(after.font))||!isDeepStrictEqual(before.format,after.format)||!isDeepStrictEqual(checkedRuns(before),checkedRuns(after)))throw problem('样式继承与直接格式结果不一致，未提交',422)
  for (const key of emphasisKeys) {
   if (after.styleEmphasis[key]!==op.font[key]) throw problem('段落字形回读失败，未提交',422)
   for (const [runIndex,run] of before.runs.entries()) {
    const next=after.runs[runIndex]
    const property=key==='bold'?'b':'i'
    if (!isDeepStrictEqual(run.value.rPr?.[property],next.value.rPr?.[property])
      || !isDeepStrictEqual(run.value.rPr?.rStyle,next.value.rPr?.rStyle)
      || (run.font[key]!==before.styleEmphasis[key] && next.font[key]!==run.font[key])) {
     throw problem('段内强调保留验证失败，未提交',422)
    }
   }
  }
 }
 // All non-target paragraphs retain their exact XML, in addition to package protection.
 const oldNodes=paragraphNodes(xml(unpack(bytes)['word/document.xml']))
 for(let i=0;i<nodes.length;i++)if(!applied.has(i)&&canonical(oldNodes[i])!==canonical(nodes[i]))throw problem('命名样式影响非目标段落',422)
 validation.checks.push('命名样式定义与段落关联','样式继承结果重读一致','非目标段落保持')
 return {bytes:output,affected:applied.size,validation}
}
