import {unpack,xml,W,digest} from '../package.mjs'
import {inspect} from '../structure.mjs'
import {hasNativeToc} from '../directory/toc-layout.mjs'
import {refreshLinkedTocPages} from '../directory/linked-toc-pages.mjs'
import {auditTableAppearance,documentTables,tableEdges} from '../tables/native-table-borders.mjs'
import {findSectionSplit,prohibitsSectionSplit,requestedSectionSplitText} from '../sections/section-split.mjs'
import {columnLimits,columnPropertyMatches} from '../sections/section-columns.mjs'
import {inspectLayoutRisks} from '../objects/layout-risks.mjs'
import {scaledPictureHeight} from '../objects/object-flow.mjs'
import {hasNoteSelector,inspectNotes,noteChecks,selectNotes} from '../objects/note-format.mjs'
import {normalizeDocumentTerms, requestAllows, requestsMergedHeaderFill, requestsTocRefresh} from './task-intent.mjs'
import {validateOperations} from '../rules.mjs'
import {findTabularSources, tabularGroupOrdinal, tabularTargets} from '../tables/tabular-targets.mjs'
import {matchesColumnRatios} from '../tables/table-width.mjs'

// A bounded format list; unknown items are never silently discarded.
export async function noteFormatTargets(request, startBytes) {
  const rules=new Map()
  const quoted=/“[^”\r\n]*”|‘[^’\r\n]*’|「[^」\r\n]*」|"[^"\r\n]*"/gu
  const matches=[]
  // Split requirements on punctuation outside paired quotes, including when the
  // literal fragment itself ends in a sentence mark.
  const masked=request.replaceAll('\u0000','\u0001').replace(quoted,value=>{matches.push(value.slice(1,-1));return '\u0000'})
  let quoteIndex=0
  for(const sentence of masked.split(/[。；;\n！？!?]/u)) {
    const values=[...sentence.matchAll(/\u0000/gu)].map(()=>matches[quoteIndex++])
    const text=sentence.trim()
    const explicit=/^(?:请\s*)?(?:只\s*)?(脚注|尾注)(?:\s*(?:ID\s*([0-9]{1,10})|包含\s*(\u0000)))?(?:\s*正文)?\s*[:：]\s*(.+)$/iu.exec(text)
    const natural=/^(?:请\s*)?(?:只\s*)?(?:把|将)\s*包含\s*\u0000\s*的(?:那条|这条|一条)?\s*(脚注|尾注)(?:正文)?\s*(?:改成|改为|设置为|设为)\s*(?:字号\s*)?(\d{1,3}(?:\.\d{1,2})?\s*(?:磅|pt))(?:\s*[，,]\s*其[他余]保持不变)?$/iu.exec(text)
    if(!explicit&&!natural)continue
    const kind=(explicit?.[1]??natural[1])==='脚注'?'footnote':'endnote', noteId=explicit?.[2]
    const noteText=(explicit?.[3]||natural)?values[0]:undefined
    const scope=noteText!==undefined?`${kind}-text-${digest(Buffer.from(noteText)).slice(0,16)}`:noteId===undefined?kind:`${kind}-${noteId}`
    const rule=rules.get(scope)||{kind,noteId,noteText,invalid:false,font:{},paragraph:{}}
    for(const clause of (explicit?.[4]??`字号${natural[2]}`).split(/[，,]/u).map(value=>value.trim())) {
      const font=/^(字体|西文字体)\s*[：:]?\s*([\p{L}\p{N} ._-]{1,100})$/u.exec(clause)
      const metric=/^(字号|段前|段后|固定行距|最小行距)\s*(\d{1,3}(?:\.\d{1,2})?)\s*(?:磅|pt)$/iu.exec(clause)
      const multiple=/^(\d(?:\.\d{1,2})?|10)\s*倍行距$/u.exec(clause)
      const alignment={左对齐:'Left',右对齐:'Right',居中:'Centered',两端对齐:'Justified'}[clause]
      const emphasis=/^(取消)?(加粗|斜体)$/u.exec(clause)
      const color=/^颜色\s*(#[0-9a-f]{6})$/iu.exec(clause)
      let property,key,value
      if(font){property='font';key=font[1]==='字体'?'name':'latinName';value=font[2].trim()}
      else if(metric){key={字号:'size',段前:'spaceBefore',段后:'spaceAfter',固定行距:'lineSpacing',最小行距:'lineSpacingAtLeast'}[metric[1]];property=key==='size'?'font':'paragraph';value=Number(metric[2])}
      else if(multiple||clause==='单倍行距'){property='paragraph';key='lineSpacingMultiple';value=multiple?Number(multiple[1]):1}
      else if(typeof alignment==='string'){property='paragraph';key='alignment';value=alignment}
      else if(emphasis){property='font';key=emphasis[2]==='加粗'?'bold':'italic';value=!emphasis[1]}
      else if(color){property='font';key='color';value=color[1].toUpperCase()}
      if(!key || value==='' || Object.hasOwn(rule[property],key)&&rule[property][key]!==value)rule.invalid=true
      else rule[property][key]=value
    }
    rules.set(scope,rule)
  }
  let baseline=[]
  if([...rules.values()].some(rule=>rule.noteText!==undefined)) {
    const parts=unpack(await startBytes())
    baseline=inspectNotes(parts,xml(parts['word/document.xml']))
  }
  const targets=[...rules].map(([scope,rule])=>{
    const text=rule.kind==='footnote'?'脚注':'尾注'
    const prohibited=new RegExp(`(?:不要|不得|禁止|不允许|无需)\\s*(?:修改|调整|设置|更改|改动)\\s*(?:任何)?${text}`,'u').test(masked)
    let invalid=rule.invalid||prohibited
    if(!invalid)try {
      validateOperations([{scope:'notes',kind:rule.kind,noteId:rule.noteId,noteText:rule.noteText,
        ...(Object.keys(rule.font).length>0&&{font:rule.font}),...(Object.keys(rule.paragraph).length>0&&{paragraph:rule.paragraph})}])
    } catch { invalid=true }
    const matching=rule.noteText!==undefined&&!invalid?selectNotes(baseline,rule):[]
    const baselineMatches=matching.length
    const resolvedId=baselineMatches===1&&matching[0].supported&&matching[0].referenceCount===1?matching[0].id:undefined
    return {id:`structure-notes-${scope}`,label:`核验${text}${rule.noteText!==undefined?`「${rule.noteText.slice(0,32)}」`:rule.noteId===undefined?'':` ID ${rule.noteId}`}正文格式`,
      kind:'noteFormat',noteKind:rule.kind,noteId:rule.noteId,noteText:rule.noteText,baselineMatches,resolvedId,invalid,font:rule.font,paragraph:rule.paragraph}
  })
  for(const target of targets)if(targets.some(other=>other!==target&&other.noteKind===target.noteKind&&
    (!hasNoteSelector(target)||!hasNoteSelector(other)||((target.noteId??target.resolvedId)!==undefined&&
      (target.noteId??target.resolvedId)===(other.noteId??other.resolvedId)))))target.invalid=true
  return targets
}

export function authorizesNoteFormat(targets, op) {
  const target=targets.find(target=>target.kind==='noteFormat'&&target.noteKind===op.kind&&target.noteId===op.noteId&&
    target.noteText===op.noteText&&!target.invalid&&(op.noteText===undefined||target.resolvedId!==undefined))
  return target && ['font','paragraph'].every(property=>Object.entries(op[property]||{}).every(([key,value])=>
    Object.hasOwn(target[property],key) && (key==='color' && typeof value==='string'
      ? target[property][key]===`#${value.replace(/^#/, '').toUpperCase()}` : target[property][key]===value))) &&
    (!op.font?.name || !target.font.latinName || op.font.latinName===target.font.latinName) ? target : undefined
}

export async function pictureResizeTargets(startBytes,request) {
  const masked=request.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'“”')
  if (/(?:不要|不得|禁止|不允许|无需)[^。；;\n]{0,36}(?:缩放|图片尺寸|图片宽度)/u.test(masked)) return []
  const requests=[...request.matchAll(/(?:^|[。；;\n])\s*(?:请\s*)?(?:只\s*)?(?:将|把)\s*(?:浮动)?图片\s*(?:“([^”\r\n]{1,160})”|「([^」\r\n]{1,160})」|"([^"\r\n]{1,160})")\s*的?\s*宽度\s*(?:调整为|设为|设置为|改为)\s*(\d{1,5}(?:\.\d{1,5})?)\s*(?:厘米|cm)\s*[,，]\s*高度\s*(?:按原比例调整|等比变化|等比缩放|等比调整)\s*(?=$|[。；;\n！？!?])/giu)]
    .map(m=>({name:m[1]??m[2]??m[3],widthEmu:Math.round(Number(m[4])*360000)}))
  if (!requests.length) return []
  const [first]=requests
  const unique=first.widthEmu>0 && first.widthEmu<=2147483647 && requests.every(r=>r.name===first.name&&r.widthEmu===first.widthEmu)
  let heightEmu
  if(unique) {
    const document=xml(unpack(await startBytes())['word/document.xml'])
    const matches=inspectLayoutRisks(document).floatingObjects.filter(object=>object.pictureName===first.name)
    const placement=matches.length===1 && matches[0].placement
    if(placement?.widthEmu)heightEmu=scaledPictureHeight(placement,first.widthEmu)
  }
  return [{id:'structure-picture-size',label:'核验图片等比尺寸',kind:'pictureResize',
    ...(unique&&first),heightEmu}]
}

// A bounded request form for the named-picture preset, not an arbitrary-language parser.
export function pictureLayoutTargets(request) {
  const masked=request.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'“”')
  const noWrap=/(?:不要|不得|禁止|不允许|无需)[^。；;\n]{0,36}环绕/u.test(masked)
  if(noWrap)return []
  const names=new Set([...request.matchAll(/(?:^|[。；;\n])\s*(?:请\s*)?(?:只\s*)?(?:将|把)\s*(?:浮动)?图片\s*(?:“([^”\r\n]{1,160})”|「([^」\r\n]{1,160})」|"([^"\r\n]{1,160})")\s*(?:移到|放到|放在|移动到|对齐到)\s*(?:正文|版心)右侧\s*[,，]\s*(?:并\s*)?(?:设为|设置为|改为|使用)\s*四周(?:型)?环绕(?=$|[。；;\n！？!?])/gu)]
    .map(match=>match[1]??match[2]??match[3]))
  const topNames=new Set([...request.matchAll(/(?:^|[。；;\n])\s*(?:请\s*)?(?:只\s*)?(?:将|把)\s*(?:浮动)?图片\s*(?:“([^”\r\n]{1,160})”|「([^」\r\n]{1,160})」|"([^"\r\n]{1,160})")\s*(?:的\s*(?:文字)?环绕\s*)?(?:设为|设置为|改为|改成|使用)\s*上下(?:型)?环绕(?=\s*(?:$|[。；;\n！？!?，,]))/gu)]
    .map(match=>match[1]??match[2]??match[3]))
  const noMove=/(?:不要|不得|禁止|不允许|无需)[^。；;\n]{0,36}(?:图片位置|移动图片)/u.test(masked)
  const name=names.size===1&&!topNames.size?[...names][0]:undefined
  const properties=names.size&&!noMove?[['right','正文右侧'],['square','四周型环绕']]:[]
  const targets=properties.map(([property,label])=>({
    id:`structure-picture-${property}`,label:`核验图片${label}`,kind:'pictureLayout',name,property,
  }))
  if(topNames.size)targets.push({id:'structure-picture-topBottom',label:'核验图片上下型环绕',kind:'pictureLayout',
    name:topNames.size===1&&!names.size?[...topNames][0]:undefined,property:'topBottom'})
  return targets
}

export function sectionSplitTargets(request) {
  const text=requestedSectionSplitText(request)
  const targets=text ? [{id:'structure-split-section',label:'核验指定段落前的下一页分节',kind:'sectionSplit',text}] : []
  const unquoted=request.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'')
  const clauses=unquoted.split(/[，,。；;\n！？!?]/u).map(clause=>clause.trim())
  const indices=new Set(clauses.flatMap(clause=>{
    const match=/^第\s*([1-9]\d{0,3})\s*节\s*(?:是|为)\s*正文$/u.exec(clause)
    return match ? [Number(match[1])-1] : []
  }))
  // Do not equate the whole document (or a paragraph styled as body) with a body section.
  const counts=new Set(clauses.flatMap(clause=>{
    const match=/^(?:请\s*)?(?:只\s*)?(?:把|将)?\s*正文\s*(?:设为|设成|设置为|改为|改成|采用|使用)\s*(?:等宽\s*)?(单|双|两|二|三|[1-9]\d?)\s*栏\s*$/u.exec(clause.trim())
    return match ? [{单:1,双:2,两:2,二:2,三:3}[match[1]] ?? Number(match[1])] : []
  }))
  const unequal=unquoted.split(/[。；;\n！？!?]/u).flatMap(sentence=>{
    const match=/(?:^|[，,])\s*(?:请\s*)?(?:只\s*)?(?:把|将)?\s*正文\s*(?:设为|设成|设置为|改为|改成|采用|使用)\s*不等宽(分栏|双栏|两栏|三栏|[1-9]\d?\s*栏)(.*)$/u.exec(sentence)
    if(!match)return []
    const declaredCount={双栏:2,两栏:2,三栏:3}[match[1]] ?? parseInt(match[1],10)
    const dimensions=/^\s*[:：]\s*栏宽\s*(\d{1,5}(?:\s*、\s*\d{1,5})+)\s*twips\s*[,，]\s*栏距\s*(\d{1,5}(?:\s*、\s*\d{1,5})*)\s*twips\s*$/iu.exec(match[2])
    if(!dimensions)return [{declaredCount}]
    const widths=dimensions[1].split('、').map(Number), gaps=dimensions[2].split('、').map(Number)
    const items=widths.length<=columnLimits.count && widths.every(n=>n>=1&&n<=columnLimits.spacingTwips) &&
      (gaps.length===1 || gaps.length===widths.length-1) && gaps.every(n=>n<=columnLimits.spacingTwips)
      ? widths.map((widthTwips,index)=>index===widths.length-1?{widthTwips}:{widthTwips,spacingTwips:gaps.length===1?gaps[0]:gaps[index]}) : undefined
    return [{declaredCount,items}]
  })
  const specified=unequal.flatMap(entry=>entry.items?[entry.items]:[])
  const items=!counts.size && specified.length && unequal.every(({declaredCount})=>!declaredCount || declaredCount===specified[0].length) &&
    specified.every(value=>JSON.stringify(value)===JSON.stringify(specified[0])) ? specified[0] : undefined
  if(counts.size||unequal.length)targets.push({id:'structure-body-columns',label:'核验正文分栏',kind:'bodyColumns',text,
    sectionIndex:indices.size===1?[...indices][0]:undefined,count:counts.size===1 ? [...counts][0] : undefined,
    unequal:unequal.length>0,items,
    prohibited:prohibitsSectionSplit(request)})
  return targets
}

// These obligations do not authorize a write. They only prevent omitted, explicit table requirements from passing.
export async function tableAppearanceTargets(bytes,request) {
  if (/^(?:请\s*)?(?:只|仅)(?:检查|分析|复核)/u.test(request.trim())) return []
  const clauses=request.split(/[，,。；;\n！？!?]/u)
    .filter(text=>!/(?:不要|无需|不用|不必|保留).*(?:网格|外框|表头)/u.test(text))
  const scope=clauses.filter(text=>!/(?:表格?|表头).*(?:保持不变|原样保留|不改|不动)|(?:保留|不改|不动)\s*第\s*\d+\s*张/u.test(text)).join('\n')
  const grid=clauses.find(text=>/改成全网格|设为全网格|全网格(?:线|边框)?(?:[。\s]*$)/u.test(text))
  const outer=clauses.find(text=>/外框.{0,8}(?:加粗|粗于)|加粗.{0,6}外框/u.test(text))
  const fill=clauses.find(text=>/表头.{0,16}(?:蓝底|蓝色底纹|蓝色背景|底纹.{0,4}蓝色|#[\da-f]{6}\b)/iu.test(text))
  const wanted=[['grid','全网格',grid],['outer','粗外框',outer],['fill','表头底纹',fill]].filter(([, ,text])=>text)
  if (!wanted.length) return []
  const source=typeof bytes==='function' ? await bytes() : bytes
  const doc=xml(unpack(source)['word/document.xml']), body=doc.getElementsByTagNameNS(W,'body')[0]
  const tables=documentTables(doc).flatMap((node,index)=>node.parentNode===body?[{index,text:node.textContent}]:[])
  const ordinals=[...new Set([...scope.matchAll(/第\s*([1-9]\d*)\s*张(?:正文)?表(?:格)?/gu)].map(match=>Number(match[1])))]
  const all=/(?:所有|全部)(?:正文)?表格/u.test(scope)
  const selected=all && !ordinals.length ? tables : ordinals.length===1 && !all ? tables.slice(ordinals[0]-1,ordinals[0]) :
    tables.length===1 && !ordinals.length ? tables : []
  return wanted.map(([property,label,text])=>({id:`structure-appearance-${property}`,label:`核验${label}`,
    kind:'tableAppearance',property,tables:selected,color:text.match(/#[\da-f]{6}\b/iu)?.[0].toUpperCase(),
    ...(property==='fill' && requestsMergedHeaderFill(request) && {includeMergedHeaderCells:true}),
    width:property==='outer' ? Number(text.match(/(\d+(?:\.\d+)?)\s*(?:pt|磅)/iu)?.[1])||undefined : undefined}))
}

function matchesAppearance(table,{property,color,width,includeMergedHeaderCells}) {
  if(!table?.appearance)return false
  const {borders,headerFills}=table.appearance
  if(property==='grid')return tableEdges.filter(edge=>edge!=='insideH'||table.rows>=2).filter(edge=>edge!=='insideV'||table.columns>=2).every(edge=>borders[edge]?.widthPt>0)
  if(property==='outer'){
    const edges=['top','left','bottom','right']
    if (width!==undefined) {
      const expected=Object.fromEntries(edges.map(edge=>[edge,{widthPt:width}]))
      return Object.values(auditTableAppearance(table.appearance,{borders:expected})).every(Boolean)
    }
    const outer=edges.map(edge=>borders[edge]?.widthPt??0)
    return Math.min(...outer)>Math.max(0.5,borders.insideH?.widthPt??0,borders.insideV?.widthPt??0)
  }
  const fill=includeMergedHeaderCells ? table.appearance.mergedHeaderFills?.[0] : headerFills[0]
  if(typeof fill!=='string')return false
  if(color)return auditTableAppearance(table.appearance,{headerFill:color,includeMergedHeaderCells}).headerFill
  const [red,green,blue]=fill.slice(1).match(/../gu).map(x=>parseInt(x,16))
  return blue>green && blue>red
}

export const explicitTabularConversion = /(?:转(?:成|为)|转换(?:成|为)?|做成)\s*(?:真正的|原生)?表格/u
export const requestsThreeLineTables = request => {
  const denied = /(?:不(?:要|用|必|需要|得|允许)?|无需|无须|禁止).{0,8}(?:转(?:成|为)|转换|转表|(?:改|改变|调整)(?:文档)?结构)/u
  return !denied.test(request) && requestAllows(request,
    /(?:表格|数据表).{0,12}(?:是|用|为|成)\s*三线表|(?:使用|改用|采用|设为|做成)\s*三线表/u)
}

// These obligations come from actual structures in this document, not fixed document categories.
export async function structuralTargets(bytes, request) {
  if (/只.*(?:检查|分析)|不(?:要|需要).*修改/.test(request)) return []
  const keepToc = /目录[^。；;\n]{0,32}(?:原样|不变|保留)|(?:不要|无需|不必|不)\s*(?:插入|生成|更新|刷新)(?:或(?:插入|生成|更新|刷新))*\s*(?:现有)?目录/u.test(normalizeDocumentTerms(request))
  const keepTables = /表格[^。；;\n]{0,45}(?:原样|不动|不变|保持不变)|(?:保留|不动)\s*(?:现有)?表格/u.test(request)
  const refreshToc = requestsTocRefresh(request)
  const toc = !keepToc && (refreshToc || requestAllows(request,/(?:生成|更新|正式|规范|新增|插入|创建|刷新).*目录|目录.*(?:生成|更新|刷新)/u))
  const threeLine = requestsThreeLineTables(request)
  const table = !keepTables && (requestAllows(request,explicitTabularConversion) || threeLine)
  if (!toc && !table) return []
  const source = typeof bytes === 'function' ? await bytes() : bytes
  const data = await inspect(source), targets = []
  if (toc && (refreshToc || data.tocs.length || data.paragraphs.some(p=>/^(目\s*录|contents)$/i.test(p.text.trim())) || requestAllows(request,/(?:生成|新增|插入|创建).*目录/u))) {
    const preserveEntries = refreshToc
    targets.push({id:'structure-native-toc',label:preserveEntries?'刷新并核验现有目录':'生成并核验文档中的真实目录',kind:'toc',...(preserveEntries&&{preserveEntries:true})})
  }
  if (table) {
    const ordinal = tabularGroupOrdinal(request)
    const candidates = tabularTargets(data.paragraphs, threeLine, {includeUnclassified:ordinal!==undefined})
    if (ordinal === undefined) targets.push(...candidates)
    else if (candidates.every(candidate=>candidate.recognized) && candidates[ordinal - 1]) targets.push(candidates[ordinal - 1])
    else targets.push({id:'structure-table-scope', label:'定位指定数据组', kind:'tabularScope'})
  }
  return targets
}

export async function auditStructures(bytes, targets) {
  if (!targets.length) return []
  const native = targets.some(t=>t.kind==='toc') && hasNativeToc(bytes)
  let linked = false
  if (!native && targets.some(t=>t.kind==='toc'&&t.preserveEntries)) {
    try { linked = (await refreshLinkedTocPages(bytes)).bytes === bytes }
    catch(error) { if(error.status!==422)throw error }
  }
  const checkToc = target => ({id:target.id,passed:native||Boolean(target.preserveEntries&&linked),
    reason:target.preserveEntries&&linked?'现有目录的全部跳转和页码域已回读；实际页码未核验。':'检查真实TOC域；普通文字目录不满足此项'})
  if (targets.every(target => target.kind === 'toc')) return targets.map(checkToc)
  const data=await inspect(bytes)
  const document=xml(unpack(bytes)['word/document.xml'])
  const tables=documentTables(document)
  const children=(node,name)=>[...node.childNodes].filter(n=>n.namespaceURI===W&&n.localName===name)
  return targets.map(target=>{
    if(target.kind==='toc')return checkToc(target)
    if(target.kind==='noteFormat') {
      const op={kind:target.noteKind,noteId:target.noteId,noteText:target.noteText,font:target.font,paragraph:target.paragraph}
      const checks=noteChecks(data.notes,op), entries=selectNotes(data.notes,op)
      const sameTextTarget=op.noteText===undefined||target.resolvedId!==undefined&&entries.length===1&&entries[0].id===target.resolvedId
      const passed=!target.invalid&&sameTextTarget&&checks.length>0&&checks.every(check=>check.passed)
      const needsDecision=target.invalid||!sameTextTarget||!entries.length||entries.some(entry=>!entry.supported || hasNoteSelector(op)&&entry.referenceCount!==1)
      const textReason=op.noteText===undefined?'':target.baselineMatches>1||entries.length>1?'注释原文匹配多条，请提供更具体的片段。':
        !target.baselineMatches||!entries.length?'未找到包含该原文的注释，请核对原文和注释类型。':
        target.resolvedId!==undefined&&!sameTextTarget?'当前稿匹配的注释已改变，请重新确认。':''
      return {id:target.id,passed,needsDecision,reason:passed?'已回读全部目标注释的指定字体与段落属性。':
        target.invalid?'注释格式或范围有冲突或不受支持，请确认注释类型和完整格式。':textReason||
        (needsDecision?'没有可安全处理的目标注释，或含不支持的结构；原注释保留。':'当前保存稿仍有指定注释格式未通过回读。')}
    }
    if(target.kind==='pictureLayout') {
      const matches=target.name ? data.floatingObjects.filter(object=>object.pictureName===target.name) : []
      const placement=matches.length===1 && matches[0].placement
      const passed=Boolean(placement && placement[target.property])
      return {id:target.id,passed,needsDecision:!placement,reason:passed?'已回读当前保存稿的目标图片属性。':
        placement?'目标图片的该属性尚未通过保存稿回读。':'请确认正文中可唯一定位的浮动图片原名。'}
    }
    if(target.kind==='pictureResize') {
      const matches=data.floatingObjects.filter(object=>target.name&&object.pictureName===target.name)
      const shape=matches.length===1&&matches[0].placement
      const ready=Boolean(target.heightEmu&&shape)
      const passed=Boolean(ready&&shape.right&&shape.square&&shape.widthEmu===target.widthEmu&&shape.heightEmu===target.heightEmu)
      return {id:target.id,passed,needsDecision:!ready,reason:passed?'已回读两处图片尺寸、原宽高比与右侧四周环绕。':
        ready?'当前稿的尺寸、原比例或右侧四周环绕尚未通过回读。':'请确认唯一图片原名、目标宽度和可读取的原宽高比。'}
    }
    if(target.kind==='sectionSplit') {
      const matches=data.paragraphs.filter(p=>p.text===target.text)
      const passed=matches.length===1 && Boolean(findSectionSplit(data,matches[0].index,target.text))
      return {id:target.id,passed,reason:passed?'已回读指定段落前的下一页分节。':'当前稿未核验到指定段落前的下一页分节。'}
    }
    if(target.kind==='bodyColumns') {
      const {count,text,prohibited,sectionIndex,unequal,items}=target
      const check=(passed,reason,needsDecision=false)=>({id:target.id,passed,reason,needsDecision})
      if (unequal && !items) return check(false,'请明确正文每栏宽度和栏间距（twips），避免猜测或混用等宽要求。',true)
      if (!unequal && (!count || count>columnLimits.count)) return check(false,'请确认唯一的正文等宽栏数（1–45 栏）。',true)
      const matches=text ? data.paragraphs.filter(p=>p.text===text) : []
      const section=text ? matches.length===1 && findSectionSplit(data,matches[0].index,text) : data.sections[sectionIndex]
      if (!text && !section?.paragraphRange) return check(false,prohibited?'已禁止新增分节；请指定要调整的现有正文节（如“第2节是正文”）。':'请指定现有正文节（如“第2节是正文”），或明确在“完整段落原文”前插入下一页分节符。',true)
      const columns=section?.columns
      const passed=Boolean(section?.paragraphRange && (unequal?columnPropertyMatches(columns,'items',items):columnPropertyMatches(columns,'count',count)))
      const expected=unequal?`不等宽 ${items.length} 栏的逐栏尺寸`:`等宽 ${count} 栏`
      return check(passed,passed?`已回读目标正文节的${expected}。`:`当前稿未核验到指定正文节的${expected}。`)
    }
    if(target.kind==='tableAppearance'){
      const passed=target.tables.length>0 && target.tables.every(({index,text})=>tables[index]?.textContent===text && matchesAppearance(data.tables[index],target))
      return {id:target.id,passed,needsDecision:!target.tables.length,reason:passed?'当前保存稿的目标表格属性符合。':target.tables.length?'当前稿未能核验此表格属性。':'请明确要核验哪张表，或是否适用于全部正文表格。'}
    }
    if (target.kind === 'tabularScope') return {id:target.id,passed:false,needsDecision:true,reason:'无法唯一定位指定的数据组，请给出该组表头或原文范围。'}
    const source = findTabularSources(data.paragraphs, target.rows)
    if (source.length > 1) return {id:target.id,passed:false,needsDecision:true,reason:'找到多组相同的原始数据，请指定需要转换的范围。'}
    const table=source.length ? undefined : data.tables.find(table=>{
      const rows=children(tables[table.index],'tr').map(row=>children(row,'tc').map(cell=>
        [...cell.getElementsByTagNameNS(W,'t')].map(n=>n.textContent).join('')).join('\t'))
      return JSON.stringify(rows)===JSON.stringify(target.rows)
    })
    const ratios=table?.layoutRecommendation?.widthOperation?.columnRatios
    const fitted=ratios && table.widthsMatchGrid && table.declaredWidth.twips<=table.availableWidthTwips &&
      matchesColumnRatios(table.gridWidthsTwips,ratios)
    const passed=Boolean(table&&fitted&&(!target.threeLine||table.appearance?.threeLine===true))
    return {id:target.id,passed,reason:target.threeLine?'检查真实表格、完整单元格内容、分类列宽及三线边框。':'检查真实表格、完整单元格内容及分类列宽'}
  })
}
