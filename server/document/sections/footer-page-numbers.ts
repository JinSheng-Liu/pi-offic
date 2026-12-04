import {zipSync} from 'fflate'
import {docRels, encodeXml, R} from '../word-parts.ts'
import {W,unpack,xml,problem,compareProtected} from '../package.ts'
import {sectionNodes} from './nodes.ts'
import {centeredFloatingPage, footerRelationships, ordinaryPage, pageParagraphs, resolveFooterSections} from './footer-fields.ts'
const children=(n,name)=>Array.from(n.childNodes||[]).filter(c=>c.namespaceURI===W&&c.localName===name)
const PR='http://schemas.openxmlformats.org/package/2006/relationships'
const CT='http://schemas.openxmlformats.org/package/2006/content-types'

// 严格限定只处理仅含 PAGE 域的页脚段落。
// 若页脚部件被多个分节共享，除非所有引用分节均被选中，否则拒绝修改。
export function formatFooterPageNumber(bytes,op,signal) {
  const parts=unpack(bytes),document=xml(parts['word/document.xml'])
  const sections=sectionNodes(document.getElementsByTagNameNS(W,'body')[0])
  if(op.sectionIndices.some(i=>!sections[i]))throw problem('页脚分节索引超出范围',422)
  const uses = new Map()
  resolveFooterSections(parts, sections, {writing:true}).forEach((footers, index) => {
    for (const path of new Set(footers.values())) {
      if (!uses.has(path)) uses.set(path, new Set())
      uses.get(path).add(index)
    }
  })
  const selected=new Set(op.sectionIndices),targets=[...uses].filter(([,indices])=>[...indices].some(i=>selected.has(i)))
  const output={...parts},undoParts={},checks=[]
  let affected=0
  for(const [path,indices]of targets){
    signal?.throwIfAborted()
    const doc=xml(parts[path]),undo=[]
    const property=(owner,group,key,attrs)=>{
      let pr=children(owner,group)[0];const created=!pr
      if(!pr){pr=doc.createElementNS(W,'w:'+group);owner.insertBefore(pr,owner.firstChild)}
      const old=children(pr,key)[0],node=old?old.cloneNode(true):doc.createElementNS(W,'w:'+key)
      for(const [k,v]of Object.entries(attrs))node.setAttributeNS(W,'w:'+k,String(v))
      if(key==='rFonts')for(const k of ['asciiTheme','hAnsiTheme','eastAsiaTheme','cstheme','csTheme'])node.removeAttributeNS(W,k)
      if(old)pr.replaceChild(node,old);else{
        const order=group==='rPr'?['rStyle','rFonts','b','bCs','i','iCs','caps','smallCaps','strike','dstrike','outline','shadow','emboss','imprint','noProof','snapToGrid','vanish','webHidden','color','spacing','w','kern','position','sz','szCs','highlight','u','effect','bdr','shd','fitText','vertAlign','rtl','cs','em','lang','eastAsianLayout','specVanish','oMath','rPrChange']:['pStyle','keepNext','keepLines','pageBreakBefore','framePr','widowControl','numPr','suppressLineNumbers','pBdr','shd','tabs','suppressAutoHyphens','kinsoku','wordWrap','overflowPunct','topLinePunct','autoSpaceDE','autoSpaceDN','bidi','adjustRightInd','snapToGrid','spacing','ind','contextualSpacing','mirrorIndents','suppressOverlap','jc','textDirection','textAlignment','textboxTightWrap','outlineLvl','divId','cnfStyle','rPr','sectPr','pPrChange']
        const next=Array.from(pr.childNodes).find(c=>c.namespaceURI===W&&order.indexOf(c.localName)>order.indexOf(key));pr.insertBefore(node,next||null)
      }
      undo.push(()=>{if(old)pr.replaceChild(old,node);else pr.removeChild(node);if(created&&!pr.childNodes.length)owner.removeChild(pr)})
    }
    const pages = pageParagraphs(doc.documentElement)
    const centeredBox = op.alignment==='Centered' && !op.font
      && centeredFloatingPage(doc.documentElement, pages, { requireParagraphCenter:false })
    for(const {p, joined} of pages){
      const instructions=Array.from(p.getElementsByTagNameNS(W,'instrText'))
      const simple=Array.from(p.getElementsByTagNameNS(W,'fldSimple'))
      if (joined) continue
      if([...indices].some(i=>!selected.has(i)))throw problem('页脚被未选分节共享，请同时选中或先解除链接',422)
      if (centeredBox) {
        property(p,'pPr','jc',{val:'center'})
        affected++
        continue
      }
      for(let parent=p.parentNode;parent!==doc.documentElement;parent=parent?.parentNode){
        if(!parent||parent.namespaceURI!==W||!['sdt','sdtContent'].includes(parent.localName))throw problem('页码位于表格或复杂页脚结构中，暂不支持',422)
      }
      const elements=Array.from(p.childNodes).filter(n=>n.nodeType===1)
      if(elements.some(n=>n.namespaceURI!==W||!['pPr','r','fldSimple'].includes(n.localName)))throw problem('页码段落含其他结构',422)
      const texts=Array.from(p.getElementsByTagNameNS(W,'t')).map(n=>n.textContent).join('')
      if(!/^\s*[0-9IVXLCDMivxlcdm]*\s*$/.test(texts)||instructions.some(n=>!ordinaryPage.test(n.textContent))||simple.length>1)throw problem('仅支持独立 PAGE 页码段落，不能覆盖页脚其他文字或域',422)
      const runs=Array.from(p.getElementsByTagNameNS(W,'r'))
      if(runs.some(r=>Array.from(r.childNodes).some(n=>n.nodeType===1&&(n.namespaceURI!==W||!['rPr','t','instrText','fldChar'].includes(n.localName)))))throw problem('页码包含复杂运行内容',422)
      const marks=Array.from(p.getElementsByTagNameNS(W,'fldChar')).map(n=>n.getAttributeNS(W,'fldCharType'))
      if(simple.length?instructions.length||marks.length:instructions.length!==1||marks.join(',')!=='begin,separate,end')throw problem('PAGE 域结构不完整或存在多个域',422)
      if(op.alignment)property(p,'pPr','jc',{val:op.alignment==='Centered'?'center':op.alignment.toLowerCase()})
      for(const r of runs){
        if(op.font?.name)property(r,'rPr','rFonts',{ascii:op.font.name,hAnsi:op.font.name,eastAsia:op.font.name,cs:op.font.name})
        if(op.font?.size!==undefined){property(r,'rPr','sz',{val:Math.round(op.font.size*2)});property(r,'rPr','szCs',{val:Math.round(op.font.size*2)})}
      }
      affected++
    }
    output[path]=encodeXml(doc)
    for(const restore of undo.reverse())restore()
    undoParts[path]=encodeXml(doc)
  }
  if(!affected)throw problem('选中分节没有可格式化的 PAGE 页码，不自动新增',422)
  compareProtected(bytes,zipSync({...output,...undoParts}),{formatting:false})
  checks.push('页码域与非目标内容保持','指定页脚页码格式写入')
  signal?.throwIfAborted()
  return {bytes:zipSync(output),affected,validation:{status:'passed',checks,limitations:['仅修改已有页码的字体和对齐；不新增编号、不重算目录页码，页面位置仍需渲染检查']}}
}

// 仅响应明确的全文页码请求；完整保留已有页脚
// 文字与图形，仅向空白页脚补充页码域，绝不凭空生成页眉文字。
export function ensurePageNumbers(bytes,signal){
  const parts=unpack(bytes),output={...parts},doc=xml(parts['word/document.xml'])
  const {rels, byId} = footerRelationships(parts)
  if (!rels) throw problem('页脚关系无效', 422)
  const types = xml(parts['[Content_Types].xml'])
  const sections=sectionNodes(doc.getElementsByTagNameNS(W,'body')[0]),undo=[],added=[]
  const targets=new Set();let inherited
  const set=(n,k,v)=>{const had=n.hasAttributeNS(W,k),old=n.getAttributeNS(W,k);n.setAttributeNS(W,'w:'+k,v);undo.push(()=>had?n.setAttributeNS(W,'w:'+k,old):n.removeAttributeNS(W,k))}
  for(const section of sections){
    signal?.throwIfAborted()
    let numbering=children(section,'pgNumType')[0]
    if(!numbering){numbering=doc.createElementNS(W,'w:pgNumType');const next=Array.from(section.childNodes).find(n=>['cols','formProt','vAlign','noEndnote','titlePg','textDirection','docGrid','sectPrChange'].includes(n.localName));section.insertBefore(numbering,next||null);undo.push(()=>section.removeChild(numbering))}
    set(numbering,'fmt','decimal')
    for(const ref of children(section,'footerReference')){
      const rel=byId.get(ref.getAttributeNS(R,'id'))
      const name=rel?.getAttribute('Target')
      if(!name||!/^([^/]+\.xml|footer\d+\.xml)$/.test(name)||rel.getAttribute('TargetMode')==='External')throw problem('页脚引用需单独检查',422)
      const path='word/'+name
      if(!parts[path])throw problem('页脚部件缺失',422)
      targets.add(path)
      if(ref.getAttributeNS(W,'type')==='default')inherited=path
    }
    if(!inherited){
      let i=1;while(output[`word/piFooter${i}.xml`]||Array.from(rels.documentElement.childNodes).some(n=>n.nodeType===1&&n.getAttribute('Id')===`piFooter${i}`))i++
      inherited=`word/piFooter${i}.xml`;added.push(inherited)
      output[inherited]=new TextEncoder().encode(`<w:ftr xmlns:w="${W}"/>`)
      const rel=rels.createElementNS(PR,'Relationship');rel.setAttribute('Id',`piFooter${i}`);rel.setAttribute('Type',R+'/footer');rel.setAttribute('Target',`piFooter${i}.xml`);rels.documentElement.appendChild(rel);undo.push(()=>rels.documentElement.removeChild(rel))
      const type=types.createElementNS(CT,'Override');type.setAttribute('PartName','/'+inherited);type.setAttribute('ContentType','application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml');types.documentElement.appendChild(type);undo.push(()=>types.documentElement.removeChild(type))
      const ref=doc.createElementNS(W,'w:footerReference');ref.setAttributeNS(W,'w:type','default');ref.setAttributeNS(R,'r:id',`piFooter${i}`);section.insertBefore(ref,section.firstChild);undo.push(()=>section.removeChild(ref))
    }
    targets.add(inherited)
  }
  const footerDocs=[]
  for(const path of targets){
    const footer=xml(output[path]);footerDocs.push([path,footer])
    const fields=[...Array.from(footer.getElementsByTagNameNS(W,'instrText')).map(n=>n.textContent),...Array.from(footer.getElementsByTagNameNS(W,'fldSimple')).map(n=>n.getAttributeNS(W,'instr'))]
    if(fields.some(t=>/^\s*PAGE(?:\s|$)/i.test(t)))continue
    const text=Array.from(footer.getElementsByTagNameNS(W,'t')).map(n=>n.textContent).join('').trim()
    if(text||fields.length)throw problem('无PAGE的页脚含其他文字或域，不能自行决定页码布局',422)
    const p=footer.createElementNS(W,'w:p'),r=footer.createElementNS(W,'w:r'),field=footer.createElementNS(W,'w:fldSimple')
    field.setAttributeNS(W,'w:instr',' PAGE ');field.setAttributeNS(W,'w:dirty','true')
    const t=footer.createElementNS(W,'w:t');t.textContent='1';r.appendChild(t);field.appendChild(r);p.appendChild(field);footer.documentElement.appendChild(p);undo.push(()=>footer.documentElement.removeChild(p))
    output[path]=encodeXml(footer)
  }
  output['word/document.xml']=encodeXml(doc);output[docRels]=encodeXml(rels);output['[Content_Types].xml']=encodeXml(types)
  const result=zipSync(output)
  for(const restore of undo.reverse())restore()
  const restored={...output,'word/document.xml':encodeXml(doc),[docRels]:encodeXml(rels),'[Content_Types].xml':encodeXml(types)}
  for(const [path,d]of footerDocs)restored[path]=encodeXml(d)
  for(const path of added)delete restored[path]
  compareProtected(bytes,zipSync(restored),{formatting:false})
  const formatted=formatFooterPageNumber(result,{scope:'footerPageNumber',sectionIndices:sections.map((_,i)=>i),alignment:'Centered'},signal)
  formatted.validation.checks.push('空白页脚补充PAGE且分节编号设为decimal；原有起点保留')
  formatted.validation.limitations=['页码域和居中属性已处理，缓存数字及页面位置需实际布局更新；不重算目录页码']
  return formatted
}
