import { ordinalNumber, paragraphScopeRequest, verifyParagraphScope } from './paragraph-scope.ts'
import {digest,problem} from '../package.ts'
import {findTextRanges,readOoxmlDocument} from '../ooxml-reader.ts'

const quoted = /“[^”\r\n]*”|‘[^’\r\n]*’|「[^」\r\n]*」|"[^"\r\n]*"/gu
const clean = text => text.replace(/^\[当前编辑器选区提示：[^\n]*\]\r?\n/u,'').trim()
const visible = text => clean(text).replace(quoted,'“”')
const explicitlyDenied = /(?:不要|不得|禁止|不允许|无需|无须|不必|不用|不需要|不修改|不改动|不改变|不变动|不动|不变|不改|保持原样|原样保留)/u
const negative = new RegExp(`${explicitlyDenied.source}|不能|保留.*原样`, 'u')
export const normalizeDocumentTerms = text => text
  .replace(/页号|页数编号/gu,'页码')
  .replace(/(?:文章|章节)索引|\bchapter index\b/giu,'目录')
const clauses = text => normalizeDocumentTerms(visible(text)).split(/[，,。；;！!？?\n]/u).map(s=>s.trim()).filter(Boolean)
const positive = text => clauses(text).filter(clause=>!negative.test(clause))
const signatureTogether = /^(?:请\s*)?(?:把|将|让|使|保留)?(?:各组|每组|每处|双方)?(?:签署栏|签署区|签字盖章栏|签字栏)(?:分别|各自)?(?:保持|放在|置于|安排在)?(?:同一页|同页)(?:内)?$/u
export function requestsSignatureTogether(request) {
  return clauses(request).some(clause => signatureTogether.test(clause))
    && !clauses(request).some(clause => negative.test(clause) && /签署栏|签署区|签字盖章栏|签字栏/u.test(clause))
}
const preservedProperty = '(?:(?:原有|原来的)?(?:文字|内容|换行|断行|字体)|其他格式)'
const preserveLocalProperties = new RegExp(`^保留(?:该段|该标题|标题|本段)?${preservedProperty}(?:(?:、|和|及)${preservedProperty})*$`, 'u')
const verifyAfterApplying = /^(?:请\s*)?(?:执行|应用|处理)(?:并|后)(?:回读(?:核验|检查|验证)?|核验|检查|验证)$/u

export function taskIntent(text,{template=false,lockedFull=false}={}) {
  const source=visible(text)
  const actionable=positive(text).join('\n')
  if (template) return {mode:'template',restrictions:[]}
  const restrictions=clauses(text).filter(clause=>negative.test(clause))
  const inspection=/^(?:请\s*)?(?:(?:只|仅)\s*(?:做\s*)?(?:逐页)?(?:视觉|版面)?\s*(?:检查|复核|看|查看|读取|读|分析|核对)|(?:检查|复核|查看|读取|分析|核对).*(?:不改|不修改))/u
  const noWrites=/^(?:请\s*)?(?:只读(?:检查|复核)?|只看不改|(?:不要|不必|不用|无需|无须|禁止|不得|不需要|不)(?:再)?(?:修改|改动|写入|动手|改)(?:这份文档|文档|原稿|工作稿)?)\s*$/u
  if (inspection.test(source) || clauses(text).some(c=>noWrites.test(c))) return {mode:'read',restrictions}
  const paragraph=paragraphScopeRequest(text)
  if(paragraph) return {mode:'local',paragraph,restrictions}
  if (/^(?:请\s*)?(?:只|仅)\s*(?:改|修改|调整|设置|把|将|排版)/u.test(source) &&
      !/(?:表格?|图片|题注|目录|页码|页眉|页脚|脚注|尾注|公式|编号|封面|声明|授权书|分栏|双栏|单栏|纸张|边距|分节)/u.test(actionable) && !requestsSectionPageNumbers(text)) {
    return {mode:'local',paragraph:{kind:'unresolved'},restrictions}
  }
  const full=/(?:全文(?:格式)?(?:校排|排版|格式化)|(?:校排|排版|格式化)\s*(?:整篇|全篇|全文)|(?:做|进行)(?:一次)?完整排版)/u
  return {mode:lockedFull||full.test(actionable)&&/正文|标题|摘要|参考文献|题注|表格|表头|张表|纸张|页边距|页面设置|分节|分栏|目录|页码/u.test(actionable)?'full':'ordinary',restrictions}
}

// 仅解析受限语法；若存在无法识别的子句，绝不静默
// 授权仅对已识别子集放行而忽略其余要求。
export function localOperation(scope, request) {
  if (!scope || !request?.tail) return null
  const signature = /签署|签字|签名|盖章|签约/u
  const requestedClauses = clauses(request.tail)
  const preserveFontFamily = requestedClauses.some(clause => preserveLocalProperties.test(clause) && clause.includes('字体'))
  const parts=requestedClauses.filter(clause=>{
    if (/^(?:其余|其他|剩余|第[^段]{1,12}段).*(?:保持|不变|不动|原样)/u.test(clause)) return false
    if (preserveLocalProperties.test(clause) || verifyAfterApplying.test(clause)) return false
    const preservesSignature = /^(?:签署内容|签字区|签名区)(?:保持原样|保持不变|原样保留|不改|不动)$/u.test(clause)
    return !preservesSignature || signature.test(scope.paragraph ?? '')
  })
  const font={}, paragraph={}
  const put=(record,key,value)=>{
    if(Object.hasOwn(record,key)&&record[key]!==value) return false
    record[key]=value;return true
  }
  // 保留上方提取的保护条款；合并书写的每项格式仍必须
  // 逐一通过严格属性解析后才可授予操作权限。
  for(const clause of parts.flatMap(part => part.split(/\s*(?:并且|同时|并|且|和|及|、)\s*/u))) {
    if(negative.test(clause)) return null
    let s=clause.normalize('NFKC').replace(/^(?:的\s*)?(?:(?:改成|改为|调整为|调整成|设置为|设为|设成|为|成)\s*)?/u,'').trim()
    const align = /^(?:(?:段落)?对齐(?:方式)?\s*[:=]?\s*(?:为|设为|改为)?\s*)?(居中(?:对齐)?|左对齐|右对齐|两端对齐)$/u.exec(s)
    if(align) {if(!put(paragraph,'alignment',align[1].startsWith('居中')?'Centered':{'左对齐':'Left','右对齐':'Right','两端对齐':'Justified'}[align[1]]))return null;continue}
    const size=/^(?:字号\s*[:=]?\s*(?:为|改为|设为|改成)?\s*)?(\d+(?:\.\d+)?)\s*(?:磅|pt)$/iu.exec(s)
    if(size) {const n=Number(size[1]);if(n<1||n>200||!put(font,'size',Math.round(n*2)/2))return null;continue}
    const named=/^(?:字号\s*[:=]?\s*(?:为|改为|设为)?\s*)?(小二|小三|小四|小五|二号|三号|四号|五号)$/u.exec(s)
    if(named) {if(!put(font,'size',{小二:18,小三:15,小四:12,小五:9,二号:22,三号:16,四号:14,五号:10.5}[named[1]]))return null;continue}
    const color=/^(?:(?:文字|字体)?(?:颜色|字色)\s*[:=]?\s*(?:为|改为|改成|设为|设置为)?\s*)?(#[\da-f]{6}|黑色|红色|蓝色|白色)$/iu.exec(s)?.[1]
    if(color) {if(!put(font,'color',({黑色:'#000000',红色:'#FF0000',蓝色:'#0000FF',白色:'#FFFFFF'})[color]??color.toUpperCase()))return null;continue}
    const knownFont=/^(?:(?:中文|西文|英文)?字体\s*[:=]?\s*(?:为|改为|设为)?\s*)?(宋体|仿宋|楷体|黑体|微软雅黑|Times New Roman|Arial|Calibri)$/iu.exec(s)
    if(knownFont) {if(!put(font,/^(?:西文|英文)/u.test(s)?'latinName':'name',knownFont[1]))return null;continue}
    if (s==='加粗'||s==='斜体') {font[s==='加粗'?'bold':'italic']=true;continue}
    const spacing=/^(?:行距\s*[:=]?\s*(?:为|改为|设为)?\s*)?(单倍行距|双倍行距|\d+(?:\.\d+)?\s*倍(?:行距)?)$/u.exec(s)
    if(spacing) {const n=spacing[1].startsWith('单')?1:spacing[1].startsWith('双')?2:Number.parseFloat(spacing[1]);if(n<1||n>10||!put(paragraph,'lineSpacingMultiple',n))return null;continue}
    const indent=/^(首行缩进|段前|段后)\s*[:=]?\s*(?:为|改为|设为)?\s*(\d+(?:\.\d+)?)\s*(磅|pt|字符)$/iu.exec(s)
    if(indent) {const chars=indent[3]==='字符';if(chars&&indent[1]!=='首行缩进'||!put(paragraph,{首行缩进:chars?'firstLineIndentChars':'firstLineIndent',段前:'spaceBefore',段后:'spaceAfter'}[indent[1]],Number(indent[2])))return null;continue}
    return null
  }
  if (preserveFontFamily && (font.name !== undefined || font.latinName !== undefined)) return null
  if (!Object.keys(font).length&&!Object.keys(paragraph).length||scope.text!==undefined&&Object.keys(paragraph).length) return null
  return {scope:scope.text===undefined?'indices':'text',indices:[scope.index],...(scope.text!==undefined&&{text:scope.text}),
    ...(Object.keys(font).length&&{font}),...(Object.keys(paragraph).length&&{paragraph})}
}

export function assertLocalOperations(operation, operations) {
  if (!operation || !operations?.length) throw problem('未能确定局部修改的目标与格式，请明确所需属性和值；未修改。',422)
  for(const op of operations) {
    if(op.scope!==operation.scope || op.indices?.length!==1 || op.indices[0]!==operation.indices[0] || op.text!==operation.text ||
       Object.keys(op).some(key=>!['scope','indices','text','font','paragraph'].includes(key))) throw problem('操作超出本次限定的局部范围；未修改。',422)
    let count=0
    for(const group of ['font','paragraph'])for(const [key,value] of Object.entries(op[group]||{})) {
      if(!Object.hasOwn(operation[group]||{},key) || (key==='size'?Math.round(value*2)/2:value)!==operation[group][key]) throw problem('操作与用户限定的属性或目标值不一致；未修改。',422)
      count++
    }
    if (!count) throw problem('未指定已授权的格式属性；未修改。',422)
  }
}

export function localRequirement(scope,operation) {
  return {id:'local-format',label:'指定范围的格式',scope,operation}
}
export async function verifyLocalRequirement(store,id,revision,requirement,readInspection,audit) {
  const {bytes}=await store.readSnapshot(id,revision)
  verifyParagraphScope(bytes,requirement.scope)
  const {operation}=requirement
  const data=await readInspection(bytes)
  let input=data
  if(operation.scope==='text') {
    const index=operation.indices[0], p=readOoxmlDocument(bytes).paragraphs[index]
    const matches=findTextRanges(p,operation.text), range=matches[0]
    if(matches.length===1 && range.runs.reduce((n,r)=>n+Math.min(r.end,range.end)-Math.max(r.start,range.start),0)===operation.text.length) {
      const paragraphs=data.paragraphs.slice()
      paragraphs[index]={...paragraphs[index],keywordRanges:[{id:'locked-text',text:operation.text,fonts:range.runs.map(run=>({...run.font,slots:run.effectiveFonts}))}]}
      input={...data,paragraphs}
    }
  }
  const result=audit(input,[{label:requirement.label,operations:[operation]}])
  return {requirementId:requirement.id,revision,hash:digest(bytes),targetHash:result.targetHash,checks:result.checks,
    passed:result.planTargetsVerified,unsupported:result.unsupported}
}

// 只有完全解析清晰的子句，才能生成可自动核销的要求项。
export function ordinaryRequirements(text,data) {
  const results=[]
  for(const clause of positive(text)) {
    const margin=/^(?:设置|核对|检查|调整)\s*上边距\s*(?:为|至|改为)?\s*(\d+)\s*twips$/iu.exec(clause)
    if(margin&&Number(margin[1])<=31680&&data.sections.length===1){
      results.push({id:'format-top-margin',label:clause,section:true,operation:{scope:'sections',sectionIndices:[0],margins:{top:Number(margin[1])}}});continue
    }
    const m=/^(?:请\s*)?(?:(?:把|将|设置|修改|调整|统一|核对|检查)\s*)?(?:(?:整篇|全篇|全文)(?:文档)?的?)?(正文|标题|一级标题|二级标题|全文)(.*)$/u.exec(clause)
    if(!m) continue
    const operation=localOperation({index:0},{tail:m[2].replace(/^统一/u,'')})
    if(!operation)continue
    const heading={'一级标题':1,'二级标题':2}[m[1]]
    const targets=data.paragraphs.filter(p=>m[1]==='全文'?p.text.trim():m[1]==='正文'?p.role==='unclassified-text'&&p.text.trim()&&!p.tableNestingLevel&&!p.inlinePictureCount:
      heading?p.heading===heading:(p.heading>0||p.role==='title'))
    const key=digest(Buffer.from(JSON.stringify([m[1],operation.font,operation.paragraph]))).slice(0,16)
    if(!results.some(r=>r.id===`format-${key}`)) results.push({id:`format-${key}`,label:clause,role:m[1],
      targets:targets.map(({index,text})=>({index,textHash:digest(Buffer.from(text))})),operation:{...operation,indices:targets.map(p=>p.index)}})
  }
  return results
}

export function locksOrdinaryScope(text,requirements) {
  return requirements.length>0&&positive(text).every(clause=>requirements.some(r=>r.label===clause))
}

export function ordinaryProof(requirement,data,revision,audit) {
  const valid=requirement.section?data.sections.length===1:requirement.targets.length>0&&requirement.targets.every(({index,textHash})=>{
    const p=data.paragraphs[index];return p&&digest(Buffer.from(p.text))===textHash
  })
  const result=valid?audit(data,[{label:requirement.label,operations:[requirement.operation]}]):null
  return {requirementId:requirement.id,revision,hash:data.hash,targetHash:result?.targetHash,
    passed:result?.planTargetsVerified===true,checks:result?.checks??[],unsupported:result?.unsupported??[]}
}
export function assertOrdinaryOperations(requirements,operations,data,locked=false) {
  for(const op of operations) {
    const applies=p=>op.scope==='all'||op.indices?.includes(p.index)||op.scope==='headings'&&p.heading>0&&(!op.heading||p.heading===op.heading)||
      op.scope==='body'&&p.role==='unclassified-text'||op.scope==='tableText'&&p.tableNestingLevel>0||op.scope==='inlinePictures'&&p.inlinePictureCount>0&&!p.text.trim()
    const selected=data.paragraphs.filter(applies)
    if(locked) {
      if(op.scope==='sections') {
        if(op.page||op.columns||Object.keys(op.margins??{}).some(key=>key!=='top')||op.sectionIndices?.some(index=>!requirements.some(r=>r.section&&r.operation.sectionIndices.includes(index))))throw problem('页面操作超出已授权属性或分节。',422)
      } else {
        if(!['indices','all','body','headings'].includes(op.scope)||!selected.length||op.style||Object.keys(op).some(key=>!['scope','indices','heading','font','paragraph'].includes(key)))throw problem('操作超出已授权的段落格式。',422)
        for(const p of selected)for(const group of ['font','paragraph'])for(const [key,value] of Object.entries(op[group]??{})) {
          const normalized=key==='size'?Math.round(value*2)/2:value
          if(!requirements.some(r=>r.targets?.some(t=>t.index===p.index)&&r.operation[group]?.[key]===normalized))throw problem('操作超出已授权的段落或属性。',422)
        }
      }
    }
    for(const requirement of requirements) {
      if(requirement.section){
        if(op.scope==='sections'&&op.sectionIndices?.includes(0)&&op.margins?.top!==undefined&&op.margins.top!==requirement.operation.margins.top)throw problem('上边距与用户要求不一致；未修改。',422)
        continue
      }
      for(const [group,expected] of Object.entries({font:requirement.operation.font,paragraph:requirement.operation.paragraph})) {
        for(const [key,wanted] of Object.entries(expected||{})) {
          if(!Object.hasOwn(op[group]||{},key))continue
          if(requirement.targets.some(({index,textHash})=>{
            const p=data.paragraphs[index];return !p||digest(Buffer.from(p.text))!==textHash
          })) throw problem('原要求的定位已变化，请重新确定目标；未修改。',409)
          const actual=op[group][key]
          if((key==='size'?Math.round(actual*2)/2:actual)!==wanted&&requirement.targets.some(({index})=>applies(data.paragraphs[index])))
            throw problem('写入值与用户明确要求不一致；未修改。',422)
        }
      }
    }
  }
}

export const requestAllows = (text, pattern) => !clauses(text).some(clause=>explicitlyDenied.test(clause)&&pattern.test(clause)) && positive(text).some(clause=>pattern.test(clause))
export const requestsMergedHeaderFill = text => requestAllows(text,
  /(?:包含|包括|整块覆盖).{0,12}(?:跨行|纵向)合并.{0,8}(?:单元格|表头)|(?:跨行|纵向)合并.{0,8}(?:单元格|表头).{0,8}(?:整体|整块)(?:着色|填色|上色|填充|设置底纹)|(?:整个|整块)(?:跨行|纵向)合并单元格(?:一起)?(?:着色|填色|上色|填充|设置底纹)/u)

export function requestedFooterAlignment(request) {
  const pattern = /^(?:请\s*)?(?:将|把)?(?:现有|已有|原有)?(?:页脚(?:的)?页码|页脚中的页码)\s*(?:设为|设置为|改为|调整为)?\s*(居中|居左|左对齐|居右|右对齐)$/u
  const alignments = {居中:'Centered',居左:'Left',左对齐:'Left',居右:'Right',右对齐:'Right'}
  const values = new Set(positive(request).flatMap(clause => {
    const value = alignments[pattern.exec(clause)?.[1]]
    return value ? [value] : []
  }))
  if (values.size === 1 && !clauses(request).some(clause => explicitlyDenied.test(clause) && /页脚.*页码|页码.*对齐/u.test(clause))) {
    return [...values][0]
  }
}
export function referenceRequest(text) {
  const raw=clean(text)
  const names=[...raw.matchAll(/(?:以|参考)\s*[“‘「"']([^”’」"'\r\n]+\.docx)[”’」"']\s*(?:(?:为|作为)参考)?/giu)]
    .filter(match=>!match[0].startsWith('以')||/(?:为|作为)参考$/u.test(match[0]))
  const regions=[['cover',/封面/u],['authorization',/授权书|(?:著作权|版权)使用声明/u],
    ['declaration',/(?<!著作权使用)(?<!版权使用)声明/u]].filter(([,pattern])=>requestAllows(text,pattern)).map(([key])=>key)
  const [match]=names
  return names.length===1&&regions.length&&!negative.test(raw.slice(Math.max(0,match.index-6),match.index)) ? {name:match[1],regions}:null
}

export function pageNumberRequirements(text,data) {
  const regions={封面:/^封面$/u,摘要:/^(?:中文)?摘要$/u,正文:/^正文$/u,附录:/^附录(?:\s*[A-Z一二三四五1-9])?$/u}
  const rules = positive(text).flatMap(clause=>{
    const ordinal = sectionPageStart.exec(clause)
    if (ordinal && requestsSectionPageNumbers(text)) {
      const index = (/^\d+$/u.test(ordinal[1]) ? Number(ordinal[1]) : '一二三四五六七八九十'.indexOf(ordinal[1])+1)-1
      const start = Number(ordinal.groups.start ?? ordinal.groups.prefixStart)
      const current = data.pageNumbers[index]
      const format = current?.format
      const known = ['decimal','upperRoman','lowerRoman'].includes(format) && current.footers.every(footer => footer.valid) &&
        current.footers.some(footer => footer.pageFields.length)
      return [{id:`page-number-section-${index}`,label:`第${index+1}节页码`,index:known && start>=1 && start<=32767 ? index : null,startOnly:true,
        expected:{format:known ? format : null,start}}]
    }
    if (!requestAllows(text,/分节页码/u)) return []
    const m=/^(?:设置分节页码\s*[:：]\s*)?(封面|摘要|正文|附录)\s*(隐藏|(?:大写罗马|小写罗马|阿拉伯数字)?\s*从\s*(\d+|I|i)\s*开始|续编)$/u.exec(clause)
    if(!m)return []
    const indices=data.sections.filter(section=>section.paragraphRange?.sample.some(p=>regions[m[1]].test(p.text.trim()))).map(s=>s.index)
    return [{id:`page-number-${Object.keys(regions).indexOf(m[1])}`,label:`${m[1]}页码`,index:indices.length===1?indices[0]:null,
      expected:{format:m[2]==='隐藏'?'hidden':m[2].includes('大写罗马')?'upperRoman':m[2].includes('小写罗马')?'lowerRoman':'decimal',start:m[3]?Number(m[3].toLowerCase()==='i'?1:m[3]):null}}]
  })
  const unique = new Map()
  for (const rule of rules) {
    const key = rule.index ?? rule.id
    const existing = unique.get(key)
    if (!existing) unique.set(key,rule)
    else if (existing.expected.format!==rule.expected.format || existing.expected.start!==rule.expected.start) existing.index=null
  }
  return [...unique.values()]
}
const sectionPageStart = /^(?:请\s*)?(?:(?:只|仅)\s*)?(?:(?:将|把|设置|调整)\s*)?第\s*([一二三四五六七八九十]|\d{1,5})\s*节(?:的)?\s*(?:页码\s*(?:(?:改|设|设置)为\s*)?从\s*(?:第\s*)?(?<start>\d{1,6})\s*(?:页)?\s*(?:开始(?:编(?:号|排)?)?|重(?:新)?(?:编(?:号|排)?|排))|从\s*(?:第\s*)?(?<prefixStart>\d{1,6})\s*页\s*(?:开始|重(?:新)?)(?:编(?:排|号)?|编号页码))$/u
export const requestsSectionPageNumbers = text => !clauses(text).some(clause=>negative.test(clause)&&/页码|续编/u.test(clause)) &&
  positive(text).some(clause=>sectionPageStart.test(clause)||/分节页码|第.{1,8}节.{0,12}(?:页码|续编)/u.test(clause))
const tocRefresh = /(?:更新|刷新|refresh|update).*(?:目录|table of contents|\bTOC\b)|目录.*(?:更新|刷新)/iu
export const requestsTocRefresh = text => requestAllows(text,tocRefresh) &&
  !requestAllows(text,/(?:生成|新增|插入|创建|建立|转换|替换|重建).*目录/iu)
export function singleDocumentOperation(text) {
  const [clause,...others] = positive(text)
  if (!clause || others.length) return undefined
  if (sectionPageStart.test(clause) && requestsSectionPageNumbers(text)) return 'set_section_page_numbers'
  if (requestsTocRefresh(text) && /^(?:请\s*)?(?:(?:只|仅)\s*)?(?:更新|刷新|refresh\s+|update\s+)(?:(?:现有|已有|原有)(?:的)?|原生|文档的|the\s+|existing\s+)*(?:目录|table of contents|toc)$/iu.test(clause.replace(/\.$/u,''))) return 'update_native_toc'
}
export function pageNumberProof(rule,data,revision) {
  const section=data.pageNumbers[rule.index], fields=section?.footers.flatMap(f=>f.pageFields)??[]
  const actual=section?{format:fields.length?section.format:'hidden',start:section.start===null?null:Number(section.start)}:null
  const checks=Object.entries(rule.expected).map(([property,expected])=>({property,target:`section:${rule.index}.pageNumber`,expected,actual:actual?.[property]??null,
    passed:!!actual&&section.footers.every(f=>f.valid)&&actual[property]===expected}))
  return {id:rule.id,requirementId:rule.id,revision,hash:data.hash,checks,passed:checks.every(c=>c.passed),needsDecision:rule.index===null}
}

export function assertFullRuleValues(text,rules) {
  const coverSubject = /(?:封面(?:的)?(?:论文|毕业设计)?(?:题名|标题)|(?:论文|毕业设计)题名)/u
  const coverRule = (rules??[]).find(rule=>rule.role==='coverTitle')
  const coverRequests = positive(text).flatMap(clause=>{
    const match=coverSubject.exec(clause)
    if(!match)return []
    const tail=clause.slice(match.index+match[0].length).replace(/^\s*“”\s*/u,'').replace(/居中加粗/u,'居中并加粗')
    const operation=localOperation({index:0},{tail})
    return operation?[operation]:[]
  })
  if (coverRule && (!coverRequests.length || clauses(text).some(clause=>negative.test(clause)&&/封面|题名/u.test(clause)))) {
    throw problem('封面题名排版需要用户明确授权相应格式。',422)
  }
  if (coverRule) {
    const quotedTitle = new RegExp(`${coverSubject.source}\\s*(?:“([^”]+)”|「([^」]+)」|"([^"]+)")`, 'gu')
    for (const match of clean(text).matchAll(quotedTitle)) {
      if ((match[1] ?? match[2] ?? match[3]).trim() !== coverRule.targetText?.trim()) {
        throw problem('封面题名与用户明确指定的文字不一致。',422)
      }
    }
  }
  if (coverRequests.length) {
    for(const group of ['font','paragraph']) {
      const expected = {}
      for (const operation of coverRequests) {
        for (const [key,value] of Object.entries(operation[group] ?? {})) {
          if (Object.hasOwn(expected,key) && expected[key] !== value) throw problem('封面题名要求包含冲突属性。',422)
          expected[key] = value
        }
      }
      const actual = coverRule?.[group]??{}
      if (!coverRule || Object.keys(actual).length!==Object.keys(expected).length ||
          Object.entries(expected).some(([key,value])=>actual[key]!==value)) {
        throw problem('封面题名规则遗漏或超出明确要求，请按原要求提交。',422)
      }
    }
  }
  for(const clause of positive(text)) {
    const match=/^(?:(?:请)?(?:全文(?:格式)?(?:排版|校排|格式化)|格式化全文)\s*[:：]\s*)?(?:所有|全部)?(正文|标题|一级标题|二级标题|三级标题|四级标题)(.*)$/u.exec(clause)
    if(!match)continue
    const expected=localOperation({index:0},{tail:match[2].replace(/^统一/u,'')})
    if(!expected)continue
    const role={正文:'body',一级标题:'heading1',二级标题:'heading2',三级标题:'heading3',四级标题:'heading4'}[match[1]]
    const selected=(rules??[]).filter(rule=>role?rule.role===role:/^heading[1-4]$/u.test(rule.role))
    if(!selected.length||selected.some(rule=>['font','paragraph'].some(group=>Object.entries(expected[group]??{}).some(([key,value])=>{
      const actual=rule[group]?.[key]
      return (key==='size'&&actual!==undefined?Math.round(actual*2)/2:actual)!==value
    }))))throw problem('全文规则遗漏或违背明确的目标属性，请按原要求提交。',422)
  }
}

const scopedTableFitRe = /^(?:请\s*)?(?:只|仅)?\s*(?:把|将)\s*第\s*(\d+|[一二两三四五六七八九]|[二三四五六七八九]?十[一二三四五六七八九]?)\s*张表(?:格)?\s*(?:按(?:原有|原)?列宽比例\s*)?(?:适配(?:到)?|缩(?:小|进|放)?到|调整到)\s*(?:所在(?:的)?节(?:的)?|当前(?:页面)?的?)?\s*版心(?:内|以内)?$/u
const scopedTablePreserveRatioRe = /^保持(?:原有|原)?列宽比例$/u
const scopedTablePreserveOthersRe = /^(?:其余|其他)(?:的)?表(?:格)?(?:保持原样|不改|不变|不动)$/u

export function scopedTableWidthRequest(request) {
  const clauses = request.normalize('NFKC').split(/[，,。；;！!？?\r\n]+/u).map((clause) => clause.trim()).filter(Boolean)
  const [first, ...remaining] = clauses
  const target = first && scopedTableFitRe.exec(first)
  if (!target || remaining.some((clause) => !scopedTablePreserveRatioRe.test(clause) && !scopedTablePreserveOthersRe.test(clause))) return undefined
  const ordinal = ordinalNumber(target[1])
  return Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : undefined
}

export function requireExplicitStyleCreation(operations, requests = []) {
  if (!operations.some((op) => op?.scope === 'namedStyle' || op?.scope === 'characterStyle')) return
  const names = new Set()
  for (const request of requests) {
    const clauses = request.split(/[。；;！？!?\r\n]/u)
    if (clauses.some((clause) => /(?:不要|不得|禁止|无需|不允许).{0,24}(?:创建|新增|新建|另存).{0,12}样式/u.test(clause))) {
      names.clear()
      continue
    }
    for (const clause of clauses) {
      const match = /^(?:请\s*)?(?:将[^，,]{1,80}?\s*)?(?:另存为|新建|创建|新增)(?:一个)?(?:命名|段落|字符|可复用)?样式\s*(?:名为\s*)?(?:“([^”]+)”|「([^」]+)」|"([^"]+)")(?=\s*(?:$|[，,]))/u.exec(clause.trim())
      if (match) names.add((match[1] ?? match[2] ?? match[3]).trim())
    }
  }
  for (const op of operations) {
    if (['namedStyle', 'characterStyle'].includes(op?.scope) && (typeof op.styleName !== 'string' || !names.has(op.styleName.trim()))) {
      throw problem('局部格式请用直接格式；只有用户明确要求「另存为样式“名称”」时才可创建命名样式。', 422)
    }
  }
}
