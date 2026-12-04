import {layoutTemplateRoles, layoutRuleLabel, keywordLabel} from '../templates/layout-template-roles.ts'
import {auditPlanInspection} from './plan-audit.ts'
import {validateOperations} from '../rules.ts'
import {paragraphNodes, child} from '../ooxml-reader.ts'
import {canonical, digest, problem, unpack, xml, W} from '../package.ts'
import {rangeSnapshot} from '../styles/text-range-format.ts'
import {abstractLabel,abstractSplitTargets} from '../front-matter/inline-abstracts.ts'
import {signatureParagraphs} from '../front-matter/front-matter-roles.ts'

export const fullFormatRoles = ['body','heading1','heading2','heading3','heading4','abstractTitle','abstract','chineseAbstract','englishAbstract','foreignAbstract',
  'caption','figureCaption','tableCaption','tableText','references','chineseKeywordLabel','englishKeywordLabel','foreignKeywordLabel','coverTitle']
const fontKeys = new Set(['name','latinName','size','bold','italic','color','underline'])
const paragraphKeys = new Set(['alignment','firstLineIndent','firstLineIndentChars','leftIndent','rightIndent','spaceBefore','spaceAfter',
  'lineSpacing','lineSpacingMultiple','lineSpacingAtLeast','keepNext','keepLines','widowControl','pageBreakBefore'])

function validateRules(rules, allowEmpty) {
  if (!Array.isArray(rules) || (!allowEmpty&&!rules.length) || rules.length > fullFormatRoles.length) throw problem('全文排版需要明确的角色及格式规则')
  const seen = new Set()
  for (const rule of rules) {
    if (!rule || !fullFormatRoles.includes(rule.role) || seen.has(rule.role)
      || Object.keys(rule).some(k => !['role','font','paragraph'].includes(k) && !(k==='targetText' && rule.role==='coverTitle'))) throw problem('全文规则类别无效或重复')
    if (rule.role==='coverTitle' && (typeof rule.targetText!=='string' || !rule.targetText.trim() || rule.targetText.length>250)) {
      throw problem('封面题名规则需要提供完整段落文字')
    }
    seen.add(rule.role)
    for (const [key, allowed] of [['font',fontKeys],['paragraph',paragraphKeys]]) {
      if (rule[key] !== undefined && (!rule[key] || typeof rule[key] !== 'object' || Array.isArray(rule[key])
        || Object.keys(rule[key]).some(k => !allowed.has(k)))) throw problem(`全文排版不支持该${key}属性`)
    }
    if (rule.role.endsWith('KeywordLabel') && (rule.paragraph || Object.keys(rule.font || {}).some(k=>k!=='bold'))) {
      throw problem('全文关键词标签规则只支持单独修改粗体')
    }
    validateOperations([{scope:'indices', indices:[0], font:rule.font, paragraph:rule.paragraph}])
  }
  const english = rules.find(rule => rule.role === 'englishKeywordLabel')
  const foreign = rules.find(rule => rule.role === 'foreignKeywordLabel')
  const duplicateKeyword = english && foreign && typeof english.font?.bold === 'boolean' && english.font.bold === foreign.font?.bold
  if (seen.has('abstract') && ['chineseAbstract','englishAbstract','foreignAbstract'].some(r=>seen.has(r))
    || seen.has('foreignAbstract') && seen.has('englishAbstract')
    || english && foreign && !duplicateKeyword
    || seen.has('caption') && (seen.has('figureCaption') || seen.has('tableCaption'))) throw problem('全文规则覆盖重叠，请使用通用规则或分角色规则，不能同时使用')
  return duplicateKeyword ? rules.filter(rule => rule !== english) : rules
}
export const fullFormatPackageHash = bytes => digest(Buffer.from(JSON.stringify(Object.entries(unpack(bytes)).filter(([name])=>!name.endsWith('/')).sort(([a],[b])=>a.localeCompare(b)).map(([name,part])=>[name,digest(part)]))))

const math = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const explicitBodyStyle = /^(?:BodyText\d*|FirstParagraph|正文(?:文本)?\d*)$/iu
const coordinate = String.raw`\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)`
const coordinateStream = new RegExp(`^(?:${coordinate}\\s*){3}`, 'u')
const isMarkupDebris = text => /^(?:\$\$|\\(?:begin|end)\{|__\w+)/u.test(text) || coordinateStream.test(text)
const sameStyles = (p, pattern) => pattern.test(p.style || '') || pattern.test(p.styleName || '')
const headingMarker = /^(?:第[一二三四五六七八九十百零〇\d]+[章节篇]|\d+(?:[.．]\d+){0,4}[\t .、．])/u

function standaloneReferenceFields(node) {
  const tokens=[...node.getElementsByTagNameNS(W,'*')].filter(n=>['fldChar','instrText','fldSimple','t'].includes(n.localName))
  let state='outside', code='', count=0
  for(const token of tokens) {
    if(token.localName==='fldSimple')return false
    if(token.localName==='instrText') {
      if(state!=='instruction')return false
      code+=token.textContent
    } else if(token.localName==='fldChar') {
      const kind=token.getAttributeNS(W,'fldCharType')
      if(kind==='begin'&&state==='outside'){state='instruction';code=''}
      else if(kind==='separate'&&state==='instruction'&&/^\s*REF\s+[\w\p{L}]+(?:\s+\\[hr]|\s+\\\*\s+MERGEFORMAT)*\s*$/iu.test(code))state='result'
      else if(kind==='end'&&state==='result'){state='outside';count++}
      else return false
    } else if(state==='instruction')return false
  }
  return state==='outside'&&count>0
}

function classify(data, paragraphs) {
  const template = layoutTemplateRoles(data,true)
  const signatures = signatureParagraphs(data.paragraphs)
  let seenMain = false, frontAbstract = false, frontToc = false
  let region, separateKeywordContent = false
  return data.paragraphs.map(p => {
    const {index, text, role, heading} = p
    const t = text.trim(), tpl = template.get(index)
    const node = paragraphs[index]
    const match = (name) => node.getElementsByTagNameNS(W,name).length > 0
    const formulaOnly = node.getElementsByTagNameNS(math,'oMathPara').length > 0 && !t
    const hasField = match('fldChar') || match('instrText') || match('fldSimple')
    const complex = ['ins','del','moveFrom','moveTo','txbxContent','object'].some(match)
    const result = (role,basis,blocked) => ({index,role,basis,blocked})
    if (signatures.has(index)) return result('preserve','签署区')
    if(p.tableNestingLevel && t) return result('tableText','表内非空段落',p.inlinePictureCount || complex || hasField ? '表内文字与对象或域同段，未修改。' : undefined)
    if (p.tableNestingLevel || p.inlinePictureCount || !t || formulaOnly) return result('preserve','表格、图片、空白或独立公式')
    const followsLabel = separateKeywordContent
    separateKeywordContent = false
    if (/^(?:目录|Table of Contents|Contents)$/iu.test(t) || role==='toc') { region=undefined; frontToc=true; return result('preserve','目录及缓存') }
    const abstract = abstractLabel.exec(t)
    if (abstract && (!seenMain || heading>0)) {
      region = /^(?:中文)?摘\s*要$/u.test(abstract[1])?'chineseAbstract':/^Résumé$/iu.test(abstract[1])?'foreignAbstract':'englishAbstract'
      frontAbstract=true
      if(abstract[2]?.trim()) return result(region,'摘要标签和正文同段','摘要标题与正文同段，不能只应用正文格式。')
      return result('abstractTitle','独立摘要标题',complex || hasField ? '标题包含暂不支持的域或嵌入结构。' : undefined)
    }
    if (/^(?:参考文献|References|Bibliography)\s*[:：]?$/iu.test(t) && !complex && !hasField) { region='references'; return result('preserve','参考文献标题') }
    const label=keywordLabel(text)
    if (label && (!seenMain || region?.endsWith('Abstract'))) {
      separateKeywordContent=!label.content
      region=undefined
      const keywordRole=`${label.language}KeywordLabel`
      const range=p.keywordRanges?.find(r=>r.id===keywordRole)
      let blocked
      if (!range || complex || hasField) blocked='关键词标签可识别，但不能唯一、安全地定位到字符范围。'
      else try {rangeSnapshot(node)} catch {blocked='关键词标签包含不支持的内联结构，未修改。'}
      return result(keywordRole,'现有关键词标签（同段或独立段）',blocked)
    }
    if (heading>0 || /^(?:致\s*谢|Acknowledg(?:e)?ments?|附录(?:\s*[A-Z0-9一二三四五六七八九十]+)?|Appendix(?:\s+[A-Z0-9]+)?)$/iu.test(t)) {
      seenMain=true; region=undefined
      if (heading>0) return result(`heading${heading}`,'已有大纲层级',complex || hasField ? '标题包含暂不支持的域或嵌入结构。' : undefined)
      return result('preserve','章节边界，缺少安全的标题定位')
    }
    if (role==='title' || ['title','subtitle'].includes(tpl) || sameStyles(p,/^(?:Title|Subtitle|Author|Date|封面|题名|作者)$/iu)) return result('preserve','文档标题或封面样式')
    if (/^\$\$/u.test(t)) return result('preserve','独立公式源码')
    if (sameStyles(p,/^(?:Bibliography|ReferenceList|参考文献)$/iu) || region==='references' && ['list','unclassified-text'].includes(role)) {
      const instructions=Array.from(node.getElementsByTagNameNS(W,'instrText'),field=>field.textContent.trim())
      const linksOnly=instructions.length>0 && instructions.every(text=>/^HYPERLINK\b/iu.test(text))
        && !match('fldSimple') && node.getElementsByTagNameNS(W,'fldChar').length===3*instructions.length
      return result('references','参考文献样式或区域（含编号条目）',complex || hasField && !linksOnly ? '条目包含暂不支持的域或嵌入结构。' : undefined)
    }
    if (role==='list') return result('preserve','参考文献区以外的列表')
    if (followsLabel) return result('preserve','独立关键词标签后的内容')
    const blocked = complex || hasField ? '目标包含暂不支持的域或嵌入结构。' : undefined
    if (sameStyles(p,/^(?:ImageCaption|FigureCaption|图题)$/iu) || tpl==='figureCaption') return result('figureCaption','独立图题样式或题注结构',blocked)
    if (sameStyles(p,/^(?:TableCaption|表题)$/iu) || tpl==='tableCaption') return result('tableCaption','独立表题样式或题注结构',blocked)
    if (role==='caption') return result('caption','独立题注样式',blocked)
    if (isMarkupDebris(t) || (t.includes('\u000b') && (t.match(/&/g)?.length || 0)>1)) return result('uncertain','转换残留或复杂内联结构')
    if (sameStyles(p,/^(?:Abstract|AbstractText|摘要正文)$/iu)) {
      frontAbstract=true
      return result(/\p{Script=Han}/u.test(t)?'chineseAbstract':'englishAbstract','摘要样式与文字语言', !complex&&hasField&&standaloneReferenceFields(node)?undefined:blocked)
    }
    if (region?.endsWith('Abstract') || ['chineseAbstract','englishAbstract'].includes(tpl)) return result(region?.endsWith('Abstract') ? region : tpl,'摘要区域', !complex&&hasField&&standaloneReferenceFields(node)?undefined:blocked)
    if (!seenMain && (frontAbstract || frontToc) && explicitBodyStyle.test(p.style || '') && /^[A-Za-zÀ-ÿ]/u.test(t) && t.length>=80) {
      return result(/^french\s/iu.test(t)?'foreignAbstract':'englishAbstract','前置区域内有明确正文样式的外文长段',blocked)
    }
    if(blocked) return result('uncertain',blocked)
    if (role==='unclassified-text' && tpl!=='unknown' && !headingMarker.test(t) && seenMain && (sameStyles(p,explicitBodyStyle) || tpl==='body')) {
      return result('body',sameStyles(p,explicitBodyStyle)?'正文样式与正文区域':'已识别章节内的普通段落')
    }
    return result('uncertain','缺少足以区分前置内容、正文或标题的依据')
  })
}

function validateFullStructure(structure,data) {
  if(!structure || typeof structure!=='object' || Array.isArray(structure) || !Object.keys(structure).length
    || Object.keys(structure).some(key=>!['tocLevels','page','pageNumbers','singleSectionFallback','tables','splitSection','keepSignaturesTogether'].includes(key))
    || Object.hasOwn(structure,'keepSignaturesTogether') && structure.keepSignaturesTogether!==true) throw problem('全文结构规则无效')
  if(Object.hasOwn(structure,'splitSection')) {
    if(!structure.splitSection || Object.hasOwn(structure.splitSection,'scope') || structure.page || structure.pageNumbers || structure.singleSectionFallback) throw problem('新增分节不能与已有分节的页面、页码或保留规则同批提交')
    validateOperations([{...structure.splitSection,scope:'splitSection'}])
  }
  if(structure.singleSectionFallback!==undefined) {
    const items=structure.singleSectionFallback
    if(data.sections.length!==1 || !Array.isArray(items) || !items.length || new Set(items).size!==items.length
      || items.some(key=>!['page','page-numbers'].includes(key)|| (key==='page'?structure.page:structure.pageNumbers))) {
      throw problem('单分节保留条件未满足，或与实际写入规则冲突',422)
    }
  }
  if(structure.tocLevels!==undefined && ![1,2,3,4].includes(structure.tocLevels)) throw problem('目录显示级数须为 1–4')
  if(structure.page!==undefined) {
    const page=structure.page
    if(!page || Object.keys(page).some(key=>!['sectionIndices','page','margins','columns'].includes(key))) throw problem('全文页面设置需提供现有分节与属性')
    validateOperations([{...page,scope:'sections'}])
    if(page.sectionIndices.some(index=>!data.sections[index] || data.sections[index].page?.orientation==='landscape' && page.page?.orientation==='portrait')) {
      throw problem('页面设置包含不存在的节或受保护的横向节，请重新核对',422)
    }
  }
  if(structure.pageNumbers!==undefined) {
    validateOperations([{scope:'sectionPageNumbers',sections:structure.pageNumbers}])
    if(structure.pageNumbers.some(({index})=>!data.sections[index]))throw problem('页码设置包含不存在的节，请重新核对',422)
  }
  if(structure.tables!==undefined){
    const tables=structure.tables
    if(!Array.isArray(tables)||!tables.length||tables.length>32||tables.some(op=>!op||!data.tables[op.tableIndex])||new Set(tables.map(op=>op.tableIndex)).size!==tables.length) throw problem('全文表格规则需指定 1–32 张不同的现有表格',422)
    for(const op of tables) validateOperations([{...op,scope:'tableAppearance'}])
  }
}
const parentRules = {chineseAbstract:'abstract',englishAbstract:'abstract',foreignAbstract:'abstract',figureCaption:'caption',tableCaption:'caption'}
const foreignRoles = {englishAbstract:'foreignAbstract',englishKeywordLabel:'foreignKeywordLabel',frenchKeywordLabel:'foreignKeywordLabel'}
function bindCoverTitle(data, nodes, targetText) {
  const front = []
  for (const p of data.paragraphs.slice(0, 40)) {
    if (p.heading > 0 || /\f/u.test(p.text) || (p.index > 0 && p.pagination?.pageBreakBefore)) break
    front.push(p)
    if (child(child(nodes[p.index], 'pPr'), 'sectPr')) break
  }
  const coverLabel = front.findIndex(p => /^(?:本科毕业(?:论文|设计)|硕士学位论文|博士学位论文)$/u.test(p.text.replace(/\s/gu, '')))
  const followingTitle = coverLabel < 0 ? undefined : front.slice(coverLabel + 1).find(p => p.text.trim())
  const matches = front.filter(p => p.text.trim() === targetText.trim())
  const target = matches[0]
  if (matches.length !== 1 || (target !== followingTitle && !sameStyles(target, /^(?:Title|题名|封面题名)$/iu)) ||
      signatureParagraphs(data.paragraphs).has(target.index) || target.tableNestingLevel || target.inlinePictureCount ||
      ['drawing','pict','object','fldChar','fldSimple','instrText','ins','del','moveFrom','moveTo'].some(name => nodes[target.index].getElementsByTagNameNS(W,name).length)) {
    throw problem('无法在文档开头唯一、安全地绑定封面题名，请核对完整段落文字。',422)
  }
  return target.index
}
export function freezeFullFormat(bytes, data, rules, revision, {skipUncertain=false, unresolved=[], structure, atomic=false,splitInlineAbstracts=false}={}) {
  const specified=validateRules(rules ?? (structure ? [] : undefined), Boolean(structure))
  if(structure) validateFullStructure(structure,data)
  if(structure?.splitSection && splitInlineAbstracts) throw problem('新增分节不可与摘要拆分同批执行')
  if (!Array.isArray(unresolved) || unresolved.length>12 || unresolved.some(x=>typeof x!=='string'||!x.trim()||x.length>250)) throw problem('未决要求无效')
  const nodes = readParagraphs(bytes)
  if (nodes.length !== data.paragraphs.length) throw problem('全文目标定位不一致，未写入',422)
  const roles = classify(data,nodes)
  const coverRule = specified.find(rule => rule.role==='coverTitle')
  if (coverRule) {
    const index = bindCoverTitle(data,nodes,coverRule.targetText)
    roles[index] = {index,role:'coverTitle',basis:'封面题名完整段落匹配'}
  }
  const known = new Set(specified.map(r=>r.role))
  const groups = specified.map(rule=>({...rule, targets:[]}))
  const protectedIndices=[], uncertain=[]
  for (const {index,role,basis,blocked} of roles) {
    const p = data.paragraphs[index]
    const selected=known.has(role)?role:known.has(foreignRoles[role])?foreignRoles[role]:parentRules[role]
    const group = groups.find(r=>r.role===selected)
    if (group) {
      const text = role.endsWith('KeywordLabel') ? p.keywordRanges?.find(r=>r.id===role)?.text : undefined
      group.targets.push({index, basis, anchor:canonical(nodes[index],true), ...(text && {text}), ...(blocked && {blocked})})
    } else if (role==='uncertain') {
      uncertain.push({index,reason:basis,text:p.text.slice(0,120)})
    } else protectedIndices.push(index)
  }
  const splits=atomic&&splitInlineAbstracts&&known.has('abstractTitle') ? abstractSplitTargets(bytes,groups
    .filter(g=>g.role.toLowerCase().endsWith('abstract')).flatMap(g=>g.targets.filter(t=>t.basis==='摘要标签和正文同段').map(t=>t.index))) : []
  return {schema:atomic ? 2:1,startRevision:revision,startHash:fullFormatPackageHash(bytes),groups,protectedIndices,uncertain,skipUncertain,unresolved,...(structure&&{structure}),...(splits.length&&{splits})}
}

const main = 'word/document.xml'
function readParagraphs(bytes) {
  return paragraphNodes(xml(unpack(bytes)[main]).getElementsByTagNameNS(W,'body')[0])
}
const buildOperation = ({font,paragraph},indices) => ({scope:'indices',indices,...(font&&{font}),...(paragraph&&{paragraph})})
export function auditFullFormat(data, manifest) {
  return manifest.groups.map(group=>{
    const label=layoutRuleLabel(group.role)||({coverTitle:'封面题名',abstractTitle:'独立摘要标题',tableText:'表格文字',foreignAbstract:'外文摘要正文',foreignKeywordLabel:'外文关键词标签'})[group.role]||group.role
    const indices=group.targets.map(t=>t.index)
    const writable=group.targets.filter(t=>!t.blocked)
    const operations=group.role.endsWith('KeywordLabel')
      ? writable.map(t=>({scope:'text',indices:[t.index],text:t.text,font:group.font}))
      : writable.length?[buildOperation(group,writable.map(t=>t.index))]:[]
    const audit=operations.length?auditPlanInspection(data,[{label,operations}]):null
    const missed = new Set([...(audit?.failedTargets||[]),...(audit?.unsupported||[]).flatMap(x=>Number.isInteger(x.target)?[`paragraph:${x.target}`]:[])].map(t=>Number(t.split(/[.:]/u)[1])))
    for(const {index,blocked} of group.targets) if(blocked || !data.paragraphs[index]) missed.add(index)
    if(audit && !audit.planTargetsVerified && !writable.some(t=>missed.has(t.index))) writable.forEach(t=>missed.add(t.index))
    const remaining=indices.filter(i=>missed.has(i))
    const writeIndices=writable.filter(t=>missed.has(t.index)).map(t=>t.index)
    return {role:group.role,label,total:indices.length,passed:indices.length-remaining.length,remaining,
      blocked:group.targets.filter(t=>t.blocked).map(({index,blocked:reason})=>({index,reason})),
      steps:!writeIndices.length?[]:group.role.endsWith('KeywordLabel') ? operations.filter(op=>missed.has(op.indices[0])) : [buildOperation(group,writeIndices)]}
  })
}

const runProperties = {size:['sz','szCs'],bold:['b','bCs'],italic:['i','iCs'],color:['color'],underline:['u']}
const paragraphProperties = {alignment:'jc',keepNext:'keepNext',keepLines:'keepLines',widowControl:'widowControl',pageBreakBefore:'pageBreakBefore'}
// 与完整原始段落结构进行比对，仅剔除当前匹配规则要求改动的属性。
function maskedParagraph(source,{font={},paragraph={}}) {
  const p=source.cloneNode(true), pr=child(p,'pPr')
  const remove = (holder,name,attrs) => {
    const n=child(holder,name)
    if (!n) return
    if (!attrs) {holder.removeChild(n);return}
    for(const a of attrs)n.removeAttributeNS(W,a)
    if(!n.attributes.length&&!n.childNodes.length)holder.removeChild(n)
  }
  for(const [key,name] of Object.entries(paragraphProperties))if(Object.hasOwn(paragraph,key))remove(pr,name,['val'])
  const indent = []
  if ('firstLineIndent' in paragraph || 'firstLineIndentChars' in paragraph) indent.push('firstLine','hanging','firstLineChars','hangingChars')
  if ('leftIndent' in paragraph) indent.push('left','leftChars','start')
  if ('rightIndent' in paragraph) indent.push('right','rightChars','end')
  if(indent.length)remove(pr,'ind',indent)
  const spacing=[]
  if ('spaceBefore' in paragraph) spacing.push('before','beforeLines','beforeAutospacing')
  if ('spaceAfter' in paragraph) spacing.push('after','afterLines','afterAutospacing')
  if (['lineSpacing','lineSpacingMultiple','lineSpacingAtLeast'].some(k=>k in paragraph))spacing.push('line','lineRule')
  if(spacing.length)remove(pr,'spacing',spacing)
  const fontMask = holder=>{
    const rp=child(holder,'rPr');if(!rp)return
    for(const [k,names] of Object.entries(runProperties)) if(k in font)for(const name of names)remove(rp,name,k==='color'?['val','themeColor','themeTint','themeShade']:['val'])
    if(font.name||font.latinName)remove(rp,'rFonts',['ascii','hAnsi','asciiTheme','hAnsiTheme',...(font.name?['eastAsia','eastAsiaTheme','cs','cstheme']:[])])
    if(!rp.attributes.length&&!rp.childNodes.length)holder.removeChild(rp)
  }
  if(pr){fontMask(pr);if(!pr.attributes.length&&!pr.childNodes.length)p.removeChild(pr)}
  for(const r of Array.from(p.getElementsByTagNameNS(W,'r'))) {
    let parent=r.parentNode
    while(parent!==p && !['drawing','pict','txbxContent','del','moveFrom'].includes(parent.localName))parent=parent.parentNode
    if(parent===p)fontMask(r)
  }
  return canonical(p)
}

function keywordUnchanged(original, current, target) {
  const text=rangeSnapshot(original).map(c=>c.char).join(''), start=text.indexOf(target.text)
  if(start<0 || text.indexOf(target.text,start+1)>=0) return false
  const snapshot=p=>{
    const bookmarks=[]
    const chars=rangeSnapshot(p,(props,offset)=>{
    if(offset<start || offset>=start+target.text.length)return canonical(props)
    const copy=props.cloneNode(true)
    for(const name of ['b','bCs']) {
      const node=child(copy,name)
      if(node)copy.removeChild(node)
    }
    return copy.attributes.length || Array.from(copy.childNodes).some(n=>n.nodeType===1) ? canonical(copy) : ''
    },bookmarks).map(({protected:_,...c})=>c)
    return {chars,bookmarks}
  }
  const pPr=p=>child(p,'pPr') ? canonical(child(p,'pPr')) : ''
  return canonical(original.cloneNode(false))===canonical(current.cloneNode(false))
    && pPr(original)===pPr(current) && JSON.stringify(snapshot(original))===JSON.stringify(snapshot(current))
}

export function compareFullFormat(start,current,manifest) {
  if (fullFormatPackageHash(start)!==manifest.startHash) return {passed:false,reason:'任务起点部件哈希不一致'}
  try {
    const a=unpack(start),b=unpack(current)
    const changedParts=[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>!k.endsWith('/')&&k!==main&&(!a[k]||!b[k]||digest(a[k])!==digest(b[k])))
    if(changedParts.length) return {passed:false,reason:`非授权包部件发生变化：${changedParts.slice(0,8).join('、')}`}
    const docs=[a,b].map(parts=>xml(parts[main]))
    const [original,after]=docs.map(doc=>paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0]))
    if(original.length!==after.length)return {passed:false,reason:'段落数量变化，必须重新定位'}
    const targets=new Map(manifest.groups.flatMap(group=>group.targets.map(target=>[target.index,{group,target}])))
    const changed=[]
    for(const [i,p] of original.entries()) {
      const entry=targets.get(i)
      if(canonical(p)===canonical(after[i]))continue
      if(!entry || entry.target.blocked || entry.target.anchor!==canonical(p,true) || (entry.target.text
        ? !keywordUnchanged(p,after[i],entry.target)
        : maskedParagraph(p,entry.group)!==maskedParagraph(after[i],entry.group))) changed.push(i)
      else after[i].parentNode.replaceChild(docs[1].importNode(p,true),after[i])
    }
    if(changed.length)return {passed:false,reason:`存在超出目标或授权属性的修改（${changed.length} 段）`,indices:changed.slice(0,30)}
    if(canonical(docs[0].documentElement)!==canonical(docs[1].documentElement))return {passed:false,reason:'段落以外的受保护内容发生变化'}
    return {passed:true,checks:['DOCX 包可读','原有部件保留','正文与复杂结构保真','仅修改授权属性']}
  }catch(error){return {passed:false,reason:error.message}}
}
