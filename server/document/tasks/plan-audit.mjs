import {createHash} from 'node:crypto'
import {inspect} from '../structure.mjs'
import {lineSpacingKeys} from '../../../shared/ooxml-format-properties.mjs'
import {auditTableAppearance} from '../tables/native-table-borders.mjs'
import {matchesColumnRatios} from '../tables/table-width.mjs'
import {findSectionSplit} from '../sections/section-split.mjs'
import {columnPropertyMatches} from '../sections/section-columns.mjs'
import {noteChecks,selectNotes} from '../objects/note-format.mjs'

export const dynamicAuditScopes = new Set(['all','body','tableText','inlinePictures','headings','ensurePageNumbers'])

// Checks only explicit plan targets. A model-authored plan is not evidence that
// every requirement in natural language was captured, nor that pages look right.
export async function auditPlan(bytes,steps){
  return auditPlanInspection(await inspect(bytes),steps)
}

export function auditPlanInspection(data,steps){
  const expected=new Map(),sectionExpected=new Map(),footerExpected=new Map(),checks=[],unsupported=[]
  const targets=createHash('sha256')
  for(const step of steps)for(const op of step.operations){
    targets.update(JSON.stringify([op.scope,op.indices,op.sectionIndices,op.tableIndex]))
    if (op.scope === 'text') {
      auditOperationText(data, step, op, checks, unsupported)
      continue
    }
    if(op.scope==='ensurePageNumbers'){
      auditOperationEnsurePageNumbers(data, step, checks, targets)
      continue
    }
    if(op.scope==='notes') {
      auditOperationNotes(data, step, op, checks, targets)
      continue
    }
    if(op.scope==='floatingObjects'&&['rightSquare','topBottom'].includes(op.objectLayout)) {
      auditOperationFloatingObjects(data, step, op, checks, targets)
      continue
    }
    if(op.scope==='floatingObjects'&&op.objectLayout==='resizeToWidth') {
      auditOperationFloatingObjectsSize(data, step, op, checks, targets)
      continue
    }
    if(op.scope==='tableAppearance'){
      auditOperationTableAppearance(data, step, op, checks)
      continue
    }
    if(op.scope==='fitTableWidth'){
      auditOperationFitTableWidth(data, step, op, checks)
      continue
    }
    if(op.scope==='footerPageNumber'){
      auditOperationFooterPageNumber(step, op, footerExpected)
      continue
    }
    if(op.scope==='splitSection'){
      auditOperationSplitSection(data, step, op, checks, targets)
      continue
    }
    if(op.scope==='sections'){
      auditOperationSections(step, op, sectionExpected)
      continue
    }
    const supported=['namedStyle','all','body','tableText','inlinePictures','headings','indices']
    if(!supported.includes(op.scope)){unsupported.push({label:step.label,scope:op.scope,reason:'此类型尚未纳入跨批次最终属性验收；单批校验不等于全文完成'});continue}
    const explicit = ['indices','namedStyle'].includes(op.scope) ? new Set(op.indices) : null
    const ps=data.paragraphs.filter(p=>op.scope==='all'||op.scope==='body'&&p.role==='unclassified-text'||op.scope==='tableText'&&p.tableNestingLevel>0||op.scope==='inlinePictures'&&p.inlinePictureCount>0&&!p.text.trim()||op.scope==='headings'&&p.heading>0&&(!op.heading||p.heading===op.heading)||explicit?.has(p.index))
    if(explicit&&explicit.size!==ps.length)checks.push({label:step.label,target:op.scope,passed:false,reason:'原段落索引不存在'})
    targets.update(JSON.stringify(ps.map(p=>p.index)))
    if(!ps.length)checks.push({label:step.label,target:op.scope,passed:false,reason:'没有匹配目标'})
    for(const p of ps){
      const e=expected.get(p.index)||{font:{},paragraph:{}}
      if(lineSpacingKeys.some(key=>op.paragraph?.[key]!==undefined))for(const key of lineSpacingKeys)delete e.paragraph[key]
      if (op.paragraph?.firstLineIndent !== undefined) delete e.paragraph.firstLineIndentChars
      if (op.paragraph?.firstLineIndentChars !== undefined) delete e.paragraph.firstLineIndent
      Object.assign(e.font,op.font);Object.assign(e.paragraph,op.paragraph)
      for(const key of ['bold','italic'])if(op.font?.[key]!==undefined)(e.styleEmphasis??={})[key]=op.preserveInlineEmphasis===true
      if(op.font?.name&&!op.font.latinName)e.font.latinName=op.font.name
      if(op.style){e.style=op.style;delete e.styleName}
      if(op.scope==='namedStyle'){e.styleName=op.styleName.trim();delete e.style}
      e.label=step.label;expected.set(p.index,e)
    }
  }
  for(const [index,e]of footerExpected){
    const footers=data.pageNumbers[index]?.footers||[],fields=footers.flatMap(f=>f.pageFields)
    checks.push({label:e.label,target:`section:${index}.footerPageNumber`,passed:footers.every(f=>f.valid)&&fields.length>0&&fields.every(f=>(!e.alignment||f.alignment===e.alignment)&&(!Object.keys(e.font).length||f.fonts.length>0&&f.fonts.every(font=>(!e.font.name||['ascii','hAnsi','eastAsia'].every(key=>font[key]===e.font.name))&&(e.font.size===undefined||font.size===Math.round(e.font.size*2)/2))))})
  }
  for(const [target,e]of sectionExpected){
    const actual=data.sections[e.index]?.[e.kind]
    checks.push({label:e.label,target:`section:${target}`,property:`${e.kind}.${e.key}`,expected:e.value,actual:actual?.[e.key]??null,passed:e.kind==='columns'?columnPropertyMatches(actual,e.key,e.value):actual?.[e.key]===e.value})
  }
  auditParagraphTargets(data, expected, checks, unsupported)
  const failures=checks.filter(c=>!c.passed)
  return {checks,checked:checks.length,passed:checks.length-failures.length,failures,unsupported,
    targetHash:targets.digest('hex'),
    verifiedTargets:checks.filter(c=>c.passed).map(c=>c.target),
    failedTargets:failures.map(c=>c.target),
    planTargetsVerified:checks.length>0&&checks.every(c=>c.passed)&&unsupported.length===0,requirementsVerified:false,visualVerified:false,
    note:'只验证已声明的计划目标，不代表自然语言需求无遗漏，也不代表页面效果通过。'}
}

function auditOperationText(data, step, op, checks, unsupported) {
  const index = op.indices[0]
  const paragraph = data.paragraphs[index]
  const range = [...(paragraph?.keywordRanges??[]), ...(paragraph?.titleRanges??[])].find(candidate => candidate.text === op.text)
  const expected = { ...op.font }
  if (expected.name && !expected.latinName) expected.latinName = expected.name
  if (!range?.fonts.length) unsupported.push({ label: step.label, scope: op.scope, reason: '仅支持回读已定位的字符范围' })
  else for(const [property,value] of Object.entries(expected)) {
    const key=property==='name'?'eastAsia':property==='latinName'?'latin':property
    const normalize=c=>String(c).replace(/^#/, '').toLowerCase()
    const wanted=property==='color'?normalize(value):property==='size'?Math.round(value*2)/2:value
    const actual=range.fonts.map(font=>property==='name'?(font.slots.eastAsiaTheme?null:font.slots.eastAsia):property==='latinName'?
      (!font.slots.asciiTheme&&!font.slots.hAnsiTheme&&font.slots.ascii===font.slots.hAnsi?font.slots.ascii:null):property==='color'?normalize(font.color):font[property]??null)
    checks.push({label:step.label,target:`paragraph:${index}.${range.id}.${key}`,property:`font.${property}`,expected:wanted,actual,passed:actual.every(item=>item===wanted)})
  }
}

function auditOperationEnsurePageNumbers(data, step, checks, targets) {
  targets.update(JSON.stringify(data.pageNumbers.map(section=>section.index)))
  for(const section of data.pageNumbers)checks.push({label:step.label,target:`section:${section.index}.pageNumber`,passed:section.format==='decimal'&&section.footers.some(f=>f.type==='default')&&section.footers.every(f=>f.valid&&f.pageFields.length===1&&f.pageFields[0].alignment==='center')})
}

function auditOperationNotes(data, step, op, checks, targets) {
  targets.update(JSON.stringify([op.kind,selectNotes(data.notes,op).map(entry=>entry.id),...(op.noteId===undefined?[]:[op.noteId]),
    ...(op.noteText===undefined?[]:[op.noteText])]))
  checks.push(...noteChecks(data.notes,op).map(check=>({...check,label:step.label})))
}

function auditOperationFloatingObjects(data, step, op, checks, targets) {
  const index=op.objectIndices[0], objects=data.floatingObjects||[], placement=objects[index]?.placement
  const selected=placement?.name===op.expectedName && objects.filter(object=>object.pictureName===op.expectedName).length===1
  targets.update(JSON.stringify(op.objectLayout==='topBottom'?[index,op.expectedName,'topBottom']:[index,op.expectedName]))
  if(op.objectLayout==='rightSquare')checks.push({label:step.label,target:`object:${index}.positionH`,passed:Boolean(selected&&placement.right)})
  checks.push({label:step.label,target:`object:${index}.wrap`,passed:Boolean(selected&&(op.objectLayout==='topBottom'?placement.topBottom:placement.square))})
}

function auditOperationFloatingObjectsSize(data, step, op, checks, targets) {
  const index=op.objectIndices[0], objects=data.floatingObjects||[], placement=objects[index]?.placement
  const selected=placement?.name===op.expectedName && objects.filter(object=>object.pictureName===op.expectedName).length===1
  targets.update(JSON.stringify([index,op.expectedName,op.widthEmu,op.expectedHeightEmu]))
  const positioned=selected&&placement.right&&placement.square
  checks.push({label:step.label,target:`object:${index}.width`,passed:Boolean(positioned&&placement.widthEmu===op.widthEmu)},
    {label:step.label,target:`object:${index}.height`,passed:Boolean(positioned&&op.expectedHeightEmu>0&&placement.heightEmu===op.expectedHeightEmu)})
}

function auditOperationTableAppearance(data, step, op, checks) {
  for(const [key,passed] of Object.entries(auditTableAppearance(data.tables[op.tableIndex]?.appearance,op.appearance))) {
    checks.push({label:step.label,target:`table:${op.tableIndex}.${key}`,passed})
  }
}

function auditOperationFitTableWidth(data, step, op, checks) {
  const table=data.tables[op.tableIndex]
  checks.push({label:step.label,target:`table:${op.tableIndex}.width`,passed:Boolean(table?.widthsMatchGrid&&table.declaredWidth.twips<=table.availableWidthTwips)})
  if (op.columnRatios) {
    checks.push({ label: step.label, target: `table:${op.tableIndex}.columnRatios`,
      passed: matchesColumnRatios(table?.gridWidthsTwips, op.columnRatios) })
  }
}

function auditOperationFooterPageNumber(step, op, footerExpected) {
  for(const index of op.sectionIndices){
    const e=footerExpected.get(index)||{font:{}}
    if(op.alignment)e.alignment=op.alignment==='Centered'?'center':op.alignment.toLowerCase()
    Object.assign(e.font,op.font);e.label=step.label;footerExpected.set(index,e)
  }
}

function auditOperationSplitSection(data, step, op, checks, targets) {
  const index=op.paragraphIndex, rear=findSectionSplit(data,index,op.expectedText)
  const target=rear ? `section:${rear.index}` : `paragraph:${index}.section`
  targets.update(JSON.stringify([index,op.expectedText,rear?.index]))
  checks.push({label:step.label,target:`${target}.start`,passed:Boolean(rear)})
  for(const [key,value] of Object.entries(op.columns||{}))checks.push({label:step.label,target:`${target}.columns.${key}`,passed:columnPropertyMatches(rear?.columns,key,value)})
}

function auditOperationSections(step, op, sectionExpected) {
  for(const index of op.sectionIndices)for(const kind of ['page','margins','columns'])for(const [key,value]of Object.entries(op[kind]||{}))
    sectionExpected.set(`${index}.${kind}.${key}`,{index,kind,key,value,label:step.label})
}

function auditParagraphTargets(data, expected, checks, unsupported) {
  for(const [index,e]of expected){
    const p=data.paragraphs[index]
    const check=(key,passed,expected,actual)=>checks.push({label:e.label,target:`paragraph:${index}.${key}`,property:key,expected,actual:actual??null,passed})
    if(e.style)check('style',p.style===e.style,e.style,p.style)
    if(e.styleName)check('styleName',[e.styleName,`${e.styleName} · ${p.style.slice(-6)}`].includes(p.styleName),e.styleName,p.styleName)
    for(const [key,value]of Object.entries(e.font)){
      if(e.styleEmphasis?.[key])check('style.'+key,p.styleEmphasis?.[key]===value,value,p.styleEmphasis?.[key])
      else if(key==='name'||key==='latinName'){
        const actual=p.font.effectiveFonts.map(f=>key==='name'?(f.eastAsiaTheme?null:f.eastAsia??null):(!f.asciiTheme&&!f.hAnsiTheme&&f.ascii===f.hAnsi?f.ascii??null:null))
        check(key==='name'?'eastAsia':'latin',actual.length>0&&actual.every(font=>font===value),value,actual)
      }
      else if(Object.hasOwn(p.font,key)) {
        const actual=key==='color'?String(p.font[key]).replace(/^#/, '').toLowerCase():p.font[key]
        const expected=key==='color'?String(value).replace(/^#/, '').toLowerCase():key==='size'?Math.round(value*2)/2:value
        check('font.'+key,actual===expected,expected,actual)
      }
      else unsupported.push({label:e.label,target:index,property:key,reason:'尚无对应最终属性读数'})
    }
    for(const [key,value]of Object.entries(e.paragraph)){
      if(key==='outlineLevel') { check(key,(p.heading||10)===value); continue }
      if(key==='leadingTabPosition'||key==='tocPageTabPosition'){
        const tabs=p.tabStops.direct
        check(key,tabs.length===1&&tabs[0].positionTwips===Math.round(value*20)&&tabs[0].alignment===(key==='leadingTabPosition'?'left':'right'))
      }
      else if(lineSpacingKeys.includes(key)) {
        const rule = { lineSpacingMultiple:'auto', lineSpacingAtLeast:'atLeast', lineSpacing:'exact' }[key]
        const expected={rule,rawValue:Math.round(value*(rule==='auto'?240:20))}
        const actual={rule:p.lineSpacing.rule,rawValue:p.lineSpacing.rawValue}
        check(key,actual.rule===expected.rule&&actual.rawValue===expected.rawValue,expected,actual)
      }
      else if(Object.hasOwn(p.pagination,key))check(key,p.pagination[key]===value,value,p.pagination[key])
      else if(key==='firstLineIndentChars')check(key,p.paragraph.firstLineIndentChars===value,value,p.paragraph.firstLineIndentChars)
      else if(Object.hasOwn(p.paragraph,key)) {
        const expected = ['leftIndent','rightIndent','firstLineIndent','spaceBefore','spaceAfter'].includes(key)
          ? Math.round(value * 20) / 20 : (({Center:'Centered',Justify:'Justified'})[value] || value)
        const usesRequestedUnit=key!=='firstLineIndent'||p.paragraph.firstLineIndentChars===undefined
        check(key,usesRequestedUnit&&p.paragraph[key]===expected,expected,p.paragraph[key])
      }
      else unsupported.push({label:e.label,target:index,property:key,reason:'尚无对应最终属性读数'})
    }
  }
}
