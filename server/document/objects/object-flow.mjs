import {zipSync} from 'fflate'
import {encodeXml} from '../word-parts.mjs'
import {W,A,unpack,xml,canonical,compareProtected,problem} from '../package.mjs'
import {attr,child,children} from '../ooxml-reader.mjs'
import {readSectionColumns} from '../sections/section-columns.mjs'
import { ensureChild } from '../ooxml-format.mjs'
export const WP='http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const MC='http://schemas.openxmlformats.org/markup-compatibility/2006'
const direct=(n,ns,name)=>Array.from(n?.childNodes||[]).filter(c=>c.namespaceURI===ns&&c.localName===name)
const descendants=(n,ns,name)=>Array.from(n.getElementsByTagNameNS(ns,name))
const text=n=>descendants(n,W,'t').map(t=>t.textContent||'').join('')

export function flowTarget(anchor,mode) {
  if(!anchor)throw problem('浮动对象索引超出范围',422)
  let host=anchor
  while(host&&!(host.namespaceURI===W&&host.localName==='p'))host=host.parentNode
  if(host?.parentNode?.namespaceURI!==W||host.parentNode.localName!=='body')throw problem('只支持正文顶层对象，表内、修订及包装对象需单独处理',422)
  if(descendants(host,WP,'anchor').length!==1)throw problem('同段多个浮动对象无法确定布局关系',422)
  if(mode==='inlinePicture') {
    if(anchor.parentNode.localName!=='drawing'||anchor.parentNode.parentNode.localName!=='r'||anchor.parentNode.parentNode.parentNode!==host||descendants(anchor,W,'txbxContent').length||descendants(anchor,A,'graphicData')[0]?.getAttribute('uri')!=='http://schemas.openxmlformats.org/drawingml/2006/picture')throw problem('只支持无兼容分支的独立浮动图片',422)
    if(!direct(anchor,WP,'extent').length||!direct(anchor,WP,'docPr').length)throw problem('浮动图片结构不完整',422)
    return {host,source:anchor}
  }
  let source=anchor
  while(source.parentNode&&!(source.namespaceURI===MC&&source.localName==='AlternateContent'))source=source.parentNode
  if(source.namespaceURI!==MC||source.localName!=='AlternateContent'||source.parentNode.localName!=='r'||source.parentNode.parentNode!==host)throw problem('仅支持明确的题注兼容分支',422)
  const choices=direct(source,MC,'Choice'),fallbacks=direct(source,MC,'Fallback')
  if(choices.length!==1||fallbacks.length!==1)throw problem('题注兼容分支不唯一',422)
  const boxes=descendants(choices[0],W,'txbxContent'),fallback=descendants(fallbacks[0],W,'txbxContent')
  if(boxes.length!==1||fallback.length!==1||canonical(boxes[0])!==canonical(fallback[0]))throw problem('题注兼容分支内容不一致，不能合并',422)
  const paragraphs=direct(boxes[0],W,'p'),label=text(boxes[0]).trim()
  if(paragraphs.filter(p=>text(p).trim()).length!==1)throw problem('文本框含多段文字或累积题注，需要确认保留内容，不能全部展开',422)
  if(!/^[图表]\s*\d+(?:[.－-]\d+)*\s*\S/u.test(label)||!paragraphs.length)throw problem('不是可确认的图表题注',422)
  // Only plain text paragraphs: no fields, bookmarks, hyperlinks, revisions or embedded objects.
  const allowed=new Set(['txbxContent','p','pPr','r','rPr','t'])
  const scan=n=>{for(const child of Array.from(n.childNodes||[]).filter(c=>c.nodeType===1)){
    if(n.namespaceURI===W&&['pPr','rPr'].includes(n.localName))continue
    if(child.namespaceURI!==W||!allowed.has(child.localName))throw problem('复杂题注内容暂不支持移入文档流',422)
    scan(child)
  }}
  scan(boxes[0])
  if(descendants(boxes[0],W,'sectPr').length)throw problem('题注含分节设置',422)
  const copy=host.cloneNode(true)
  for(const branch of descendants(copy,MC,'AlternateContent'))branch.parentNode.removeChild(branch)
  const pictures=descendants(host,WP,'inline').length
  let next=host.nextSibling;while(next&&next.nodeType!==1)next=next.nextSibling
  if(label.startsWith('表'))while(next?.namespaceURI===W&&next.localName==='p'&&Array.from(next.childNodes).filter(n=>n.nodeType===1).every(n=>n.namespaceURI===W&&n.localName==='pPr'&&!Array.from(n.childNodes).some(c=>c.nodeType===1))){
    next=next.nextSibling;while(next&&next.nodeType!==1)next=next.nextSibling
  }
  // An adjacent table establishes placement even when its caption is anchored
  // in the preceding explanatory paragraph. Preserve that paragraph in place.
  const adjacentTable=label.startsWith('表')&&pictures===0&&next?.namespaceURI===W&&next.localName==='tbl'
  if(text(copy).trim()&&!adjacentTable)throw problem('宿主段落含其他正文，无法安全决定题注位置',422)
  let previous=host.previousSibling;while(previous&&previous.nodeType!==1)previous=previous.previousSibling
  const precedingPicture=pictures===0&&previous?.namespaceURI===W&&previous.localName==='p'&&!text(previous).trim()&&descendants(previous,WP,'inline').length===1&&descendants(previous,WP,'anchor').length===0
  if(!(label.startsWith('图')&&(pictures===1||precedingPicture))&&!(label.startsWith('表')&&pictures===0&&next?.namespaceURI===W&&next.localName==='tbl'))throw problem('题注与图片或表格没有明确的相邻关系',422)
  // Empty textbox padding is not body content; keep all nonempty or formatted paragraphs.
  while(paragraphs.length>1){
    const last=paragraphs.at(-1),elements=Array.from(last.childNodes).filter(n=>n.nodeType===1)
    if(elements.some(n=>n.namespaceURI!==W||n.localName!=='pPr'||Array.from(n.childNodes).some(c=>c.nodeType===1)))break
    paragraphs.pop()
  }
  return {host,source,paragraphs,before:adjacentTable?next:host.nextSibling}
}

const PIC='http://schemas.openxmlformats.org/drawingml/2006/picture'
const onlyAttributes=(node,keys)=>Array.from(node.attributes).every(a=>
  a.namespaceURI==='http://www.w3.org/2000/xmlns/' || !a.namespaceURI && keys.includes(a.localName))
const one=(node,namespace,name)=>{
  const items=direct(node,namespace,name)
  return items.length===1?items[0]:undefined
}

function pictureExtents(anchor) {
  const graphic=one(anchor,A,'graphic'), data=one(graphic,A,'graphicData')
  const shape=one(one(data,PIC,'pic'),PIC,'spPr'), transform=one(shape,A,'xfrm')
  const outer=one(anchor,WP,'extent'), inner=one(transform,A,'ext')
  if (!outer || !inner || !onlyAttributes(transform,[]) || children(transform).some(n=>n.namespaceURI!==A||!['off','ext'].includes(n.localName))) return
  const size=['cx','cy'].map(key=>Number(outer.getAttribute(key)))
  if (!size.every((value,index)=>Number.isSafeInteger(value)&&value>0&&value<=2147483647&&inner.getAttribute(index?'cy':'cx')===String(value))) return
  return {outer,inner,widthEmu:size[0],heightEmu:size[1]}
}

export function scaledPictureHeight(size,widthEmu) {
  const width=BigInt(size.widthEmu)
  return Number((BigInt(size.heightEmu)*BigInt(widthEmu)+width/2n)/width)
}

export function fitCaptionedFigures(bytes, fits, signal) {
  const parts = unpack(bytes), document = xml(parts['word/document.xml'])
  const drawings = doc => Map.groupBy([...descendants(doc, WP, 'anchor'), ...descendants(doc, WP, 'inline')],
    drawing => one(drawing, WP, 'docPr')?.getAttribute('id'))
  const anchors = drawings(document)
  const original = canonical(document.documentElement)
  const changes = []
  for (const {id, maxHeightEmu} of fits) {
    signal?.throwIfAborted()
    const matches = anchors.get(String(id))
    if (matches?.length !== 1) continue
    const anchor = matches[0], size = pictureExtents(anchor)
    const position = one(anchor, WP, 'positionV')
    const wrap = one(anchor, WP, 'wrapTopAndBottom')
    const effect = one(anchor, WP, 'effectExtent')
    const inline = anchor.localName === 'inline'
    const bottomEffect = Number(effect?.getAttribute('b') ?? 0)
    const availableHeight = maxHeightEmu - bottomEffect
    if (!size || (!inline && (!picturePlacement(anchor).topBottom || position?.getAttribute('relativeFrom') !== 'paragraph' ||
        !one(position, WP, 'posOffset') || children(wrap).length)) ||
        (effect && (!onlyAttributes(effect, ['l','t','r','b']) || children(effect).length)) ||
        !Number.isSafeInteger(bottomEffect) || bottomEffect < 0 ||
        !['0','false'].includes(anchor.getAttribute('locked') || '0') ||
        !Number.isSafeInteger(maxHeightEmu) || availableHeight >= size.heightEmu ||
        availableHeight < size.heightEmu * 0.85) continue
    if (!inline) {
      try { flowTarget(anchor, 'inlinePicture') } catch (error) {
        if (error.status !== 422) throw error
        continue
      }
    }
    const width = Math.floor(size.widthEmu * availableHeight / size.heightEmu)
    const height = scaledPictureHeight(size, width)
    for (const node of [size.outer, size.inner]) {
      node.setAttribute('cx', String(width))
      node.setAttribute('cy', String(height))
    }
    changes.push({id, size, width, height})
  }
  if (!changes.length) return {bytes, ids:[]}
  const updated = encodeXml(document), reopened = xml(updated)
  const reopenedAnchors = drawings(reopened)
  for (const {id, size, width, height} of changes) {
    const actual = pictureExtents(reopenedAnchors.get(String(id))[0])
    if (actual?.widthEmu !== width || actual.heightEmu !== height) throw problem('图片尺寸保存回读失败', 422)
    for (const node of [actual.outer, actual.inner]) {
      node.setAttribute('cx', String(size.widthEmu))
      node.setAttribute('cy', String(size.heightEmu))
    }
  }
  if (canonical(reopened.documentElement) !== original) throw problem('图片尺寸调整影响非目标内容，未提交', 422)
  signal?.throwIfAborted()
  return {bytes:zipSync({...parts, 'word/document.xml':updated}), ids:changes.map(change => change.id)}
}

export function picturePlacement(anchor) {
  const name=direct(anchor,WP,'docPr')[0]?.getAttribute('name')
  const horizontal=direct(anchor,WP,'positionH'), wraps=children(anchor).filter(n=>n.namespaceURI===WP&&n.localName.startsWith('wrap'))
  const right=horizontal.length===1 && horizontal[0].getAttribute('relativeFrom')==='column' &&
    children(horizontal[0]).length===1 && direct(horizontal[0],WP,'align')[0]?.textContent==='right'
  const foreground=['0','false'].includes(anchor.getAttribute('behindDoc'))
  const square=wraps.length===1 && wraps[0].localName==='wrapSquare' && wraps[0].getAttribute('wrapText')==='bothSides' && foreground
  const topBottom=wraps.length===1 && wraps[0].localName==='wrapTopAndBottom' && foreground
  const size=pictureExtents(anchor)
  return {name,right,square,topBottom,...(size&&{widthEmu:size.widthEmu,heightEmu:size.heightEmu})}
}

function adjustFloatingPicture(bytes,parts,document,anchors,op,signal) {
  const resize=op.objectLayout==='resizeToWidth'
  const topBottom=op.objectLayout==='topBottom'
  signal?.throwIfAborted()
  const index=op.objectIndices[0], anchor=anchors[index]
  const {host}=flowTarget(anchor,'inlinePicture')
  const original=picturePlacement(anchor)
  if(original.name!==op.expectedName || anchors.filter(node=>direct(node,WP,'docPr').some(pr=>pr.getAttribute('name')===original.name)).length!==1) {
    throw problem('浮动图片名称不匹配或不唯一，请重新定位目标',422)
  }
  const [horizontal]=direct(anchor,WP,'positionH'), [vertical]=direct(anchor,WP,'positionV')
  const wraps=children(anchor).filter(node=>node.namespaceURI===WP&&node.localName.startsWith('wrap'))
  const [wrap]=wraps
  const complex=children(anchor).some(node=>node.namespaceURI!==WP&&node.namespaceURI!==A)
  if(complex ||
      !['0','false'].includes(anchor.getAttribute('simplePos')) || !['0','false'].includes(anchor.getAttribute('behindDoc')) ||
      (anchor.hasAttribute('locked') && !['0','false'].includes(anchor.getAttribute('locked'))) ||
      direct(anchor,WP,'docPr').length!==1 || direct(anchor,WP,'extent').length!==1 ||
      direct(anchor,WP,'positionH').length!==1 || !['column','margin','page'].includes(horizontal.getAttribute('relativeFrom')) ||
      children(horizontal).length!==1 || !['align','posOffset'].some(name=>direct(horizontal,WP,name).length===1) ||
      direct(anchor,WP,'positionV').length!==1 || !['line','paragraph'].includes(vertical.getAttribute('relativeFrom')) ||
      children(vertical).length!==1 || direct(vertical,WP,'posOffset').length!==1 || wraps.length!==1 ||
      !['wrapNone','wrapSquare',...(topBottom?['wrapTopAndBottom']:[])].includes(wrap.localName) || children(wrap).length ||
      !onlyAttributes(horizontal,['relativeFrom']) || !onlyAttributes(wrap,['wrapText','distT','distB','distL','distR'])) {
    throw problem('图片含复杂定位、环绕或兼容属性，未修改',422)
  }
  if (resize && (!original.right || !original.square)) throw problem('等比缩放仅支持已在正文右侧且为四周型环绕的浮动图',422)
  if(topBottom && (horizontal.getAttribute('relativeFrom')!=='column' ||
      !['left','center','right'].includes(direct(horizontal,WP,'align')[0]?.textContent))) {
    throw problem('上下型环绕仅支持相对正文栏的左、中或右对齐定位',422)
  }
  const size=resize||topBottom ? pictureExtents(anchor) : undefined
  const effects=direct(anchor,WP,'effectExtent')
  if ((resize||topBottom) && (!size || effects.length>1 || effects.some(node=>!onlyAttributes(node,['l','t','r','b']) ||
      children(node).length || ['l','t','r','b'].some(key=>Number(node.getAttribute(key))!==0)))) {
    throw problem('图片尺寸记录不一致，或含不支持的变换与效果边界',422)
  }
  let section
  for(let node=host;node&&!section;node=node.nextSibling) {
    section=node.namespaceURI===W&&node.localName==='sectPr'?node:child(child(node,'pPr'),'sectPr')
  }
  const page=child(section,'pgSz'), margin=child(section,'pgMar')
  const width=Number(attr(page,'w'))-Number(attr(margin,'left'))-Number(attr(margin,'right'))-Number(attr(margin,'gutter')??0)
  const extent=resize?op.widthEmu:Number(direct(anchor,WP,'extent')[0].getAttribute('cx'))
  const distance=key=>Number(wrap.getAttribute(key)??anchor.getAttribute(key)??0)
  const distances=['distL','distR'].map(distance)
  if(!section || readSectionColumns(section).count!==1 || child(section,'bidi') || child(section,'sectPrChange') ||
    !Number.isSafeInteger(extent) || extent<=0 || distances.some(d=>!Number.isSafeInteger(d)||d<0) ||
    !(extent+(topBottom?0:distances[0]+distances[1]+720*635)<=width*635)) throw problem('无法确认单栏版心，或图与环绕间距未给正文留足宽度',422)
  const height=resize?scaledPictureHeight(size,extent):size?.heightEmu
  if (resize||topBottom) {
    const availableHeight=Number(attr(page,'h'))-Number(attr(margin,'top'))-Number(attr(margin,'bottom'))
    const offset=Number(direct(vertical,WP,'posOffset')[0].textContent)
    const verticalDistances=['distT','distB'].map(distance)
    if (!Number.isSafeInteger(height) || height<=0 || height>2147483647 || !Number.isSafeInteger(offset) || offset<0 ||
        verticalDistances.some(d=>!Number.isSafeInteger(d)||d<0) ||
        !(height+offset+verticalDistances[0]+verticalDistances[1]<=availableHeight*635)) throw problem('图片及上下间距超出纵向版心',422)
  }
  if (resize) {
    const validation={status:'passed',verifiedTargets:[`object:${index}.width`,`object:${index}.height`],
      checks:['目标格式重读验证','两处图片尺寸按原比例回读','图片定位、环绕和非目标内容保持'],limitations:['保存稿尺寸已核验；实际绕排与分页需预览。']}
    if(size.widthEmu===extent)return {bytes,affected:0,hasChanges:false,validation}
    const before=canonical(document.documentElement)
    const set=(nodes,width,height)=>{for(const node of nodes){node.setAttribute('cx',String(width));node.setAttribute('cy',String(height))}}
    set([size.outer,size.inner],extent,height)
    const output=encodeXml(document)
    const check=xml(output), saved=pictureExtents(descendants(check,WP,'anchor')[index])
    if(saved?.widthEmu!==extent || saved?.heightEmu!==height)throw problem('等比缩放尺寸回读失败',422)
    set([saved.outer,saved.inner],size.widthEmu,size.heightEmu)
    if(canonical(check.documentElement)!==before)throw problem('等比缩放影响非目标内容，未提交',422)
    signal?.throwIfAborted()
    return {bytes:zipSync({...parts,'word/document.xml':output}),affected:1,validation}
  }
  const verifiedTargets=topBottom?[`object:${index}.wrap`]:[`object:${index}.positionH`,`object:${index}.wrap`]
  const validation={status:'passed',verifiedTargets,checks:['目标格式重读验证','指定浮动图片环绕回读','未选对象和包部件保持'],
    limitations:['已验证保存属性，不代表题注与图同页或实际环绕视觉已通过。']}
  if(topBottom?original.topBottom:original.right&&original.square)return {bytes,affected:0,hasChanges:false,validation}
  signal?.throwIfAborted()
  const before=canonical(document.documentElement)
  if(!topBottom) {
    const position=document.createElementNS(WP,'wp:positionH'), align=document.createElementNS(WP,'wp:align')
    position.setAttribute('relativeFrom','column');align.textContent='right';position.appendChild(align)
    anchor.replaceChild(position,horizontal)
  }
  const wrapName=topBottom?'wrapTopAndBottom':'wrapSquare'
  const replacement=document.createElementNS(WP,`wp:${wrapName}`)
  if(!topBottom)replacement.setAttribute('wrapText','bothSides')
  for(const key of topBottom?['distT','distB']:['distT','distB','distL','distR'])if(wrap.hasAttribute(key))replacement.setAttribute(key,wrap.getAttribute(key))
  anchor.replaceChild(replacement,wrap)
  const output=encodeXml(document)
  const check=xml(output), saved=descendants(check,WP,'anchor')[index], placement=picturePlacement(saved)
  if(placement.name!==op.expectedName || !(topBottom?placement.topBottom:placement.right&&placement.square))throw problem('目标图片位置或环绕回读失败',422)
  if(!topBottom)saved.replaceChild(horizontal.cloneNode(true),direct(saved,WP,'positionH')[0])
  saved.replaceChild(wrap.cloneNode(true),direct(saved,WP,wrapName)[0])
  if(canonical(check.documentElement)!==before)throw problem('浮动图片操作影响非目标内容，未提交',422)
  signal?.throwIfAborted()
  return {bytes:zipSync({...parts,'word/document.xml':output}),affected:1,validation}
}

export function flowObjects(bytes,op,signal,{keepPictureWithCaption=false}={}) {
  const parts=unpack(bytes),document=xml(parts['word/document.xml'])
  const anchors=descendants(document,WP,'anchor')
  if(['rightSquare','resizeToWidth','topBottom'].includes(op.objectLayout))return adjustFloatingPicture(bytes,parts,document,anchors,op,signal)
  const targets=op.objectIndices.map(index=>flowTarget(anchors[index],op.objectLayout))
  const undo=[]
  for(const target of targets){
    signal?.throwIfAborted()
    const {source,host}=target
    if(op.objectLayout==='inlinePicture'){
      const inline=document.createElementNS(WP,'wp:inline')
      for(const key of ['distT','distB','distL','distR'])inline.setAttribute(key,'0')
      for(const name of ['extent','effectExtent','docPr','cNvGraphicFramePr','graphic']){
        const child=direct(source,name==='graphic'?A:WP,name)[0]
        if(child)inline.appendChild(child.cloneNode(true))
      }
      source.parentNode.replaceChild(inline,source)
      undo.push(()=>inline.parentNode.replaceChild(source,inline))
    }else{
      const placeholder=document.createComment('pi-flow-verification')
      source.parentNode.replaceChild(placeholder,source)
      const added=target.paragraphs.map(p=>p.cloneNode(true)),next=target.before
      for(const p of added)host.parentNode.insertBefore(p,next)
      const previous = keepPictureWithCaption ? child(host,'pPr')?.cloneNode(true) : undefined
      const changed = keepPictureWithCaption ? ensureChild(host,'pPr') : undefined
      if (changed) ensureChild(changed,'keepNext').setAttributeNS(W,'w:val','1')
      undo.push(()=>{
        for(const p of added) p.parentNode.removeChild(p)
        placeholder.parentNode.replaceChild(source,placeholder)
        if (changed && previous) host.replaceChild(previous,changed)
        else if (changed) host.removeChild(changed)
      })
    }
  }
  const serialize=()=>encodeXml(document)
  // Keep placeholders only in the reversible verification DOM, never in the output.
  const outputDocument=xml(serialize())
  const clean=n=>{for(const c of Array.from(n.childNodes||[])){if(c.nodeType===8&&c.data==='pi-flow-verification')n.removeChild(c);else clean(c)}}
  clean(outputDocument)
  const output=encodeXml(outputDocument)
  for(const restore of undo.reverse())restore()
  compareProtected(bytes,zipSync({...parts,'word/document.xml':serialize()}),{formatting:false})
  const remaining=descendants(outputDocument,WP,'anchor').length
  if(remaining!==anchors.length-targets.length)throw problem('浮动对象转换数量验证失败',422)
  signal?.throwIfAborted()
  return {bytes:zipSync({...parts,'word/document.xml':output}),affected:targets.length,validation:{status:'passed',checks:['对象文档流转换数量验证','非目标包内容保持','兼容题注单份保留'],limitations:['对象已进入文档流，实际分页与位置仍需页面验收；重新读取段落和对象索引后才能继续操作']}}
}
