import { zipSync } from 'fflate'
import { canonical, problem, unpack, W, xml } from '../package.mjs'
import { attr, child, children, textOf } from '../ooxml-reader.mjs'
import { applyFontProperties, applyParagraphProperties, ensureChild } from '../ooxml-format.mjs'
import { docRels, encodeXml, internalStoryPath, R } from '../word-parts.mjs'

export const noteKinds = ['footnote', 'endnote']
export const noteFontKeys = ['name', 'latinName', 'size', 'bold', 'italic', 'color']
export const noteParagraphKeys = ['alignment', 'spaceBefore', 'spaceAfter', 'lineSpacing', 'lineSpacingMultiple', 'lineSpacingAtLeast']
export const noteIdPattern = '^(?:0|[1-9][0-9]{0,9})$'
export const noteTextLimit = 240
export const hasNoteSelector = op => op.noteId!==undefined || op.noteText!==undefined
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships'
const label = kind => kind === 'footnote' ? '脚注' : '尾注'
const fail = message => { throw problem(message, 422) }
const word = (node, name) => node.namespaceURI === W && node.localName === name
const elements = (node, name) => [...node.getElementsByTagNameNS(W, name)]

function story(parts, kind, main) {
  const rels = parts[docRels] && xml(parts[docRels])
  const rows = rels ? [...rels.getElementsByTagNameNS(PR, 'Relationship')] : []
  const references=elements(main, `${kind}Reference`)
  if(references.some(node=>attr(node,'customMarkFollows')!==undefined && !['0','false','off'].includes(attr(node,'customMarkFollows')))) fail(`${label(kind)}含自定义编号，未修改`)
  const refs=references.map(node=>attr(node,'id')), referenceCounts=new Map()
  for(const id of refs)referenceCounts.set(id,(referenceCounts.get(id)||0)+1)
  const selected = rows.filter(node => node.getAttribute('Type') === `${R}/${kind}s`)
  if (!selected.length && !refs.length) return { entries: [] }
  const id = selected[0]?.getAttribute('Id')
  if (selected.length !== 1 || !id || rows.filter(node => node.getAttribute('Id') === id).length !== 1) fail(`${label(kind)}内部关系缺失或不唯一`)
  const path = internalStoryPath(rels, id, `${kind}s`)
  if (!parts[path]) fail(`${label(kind)}部件不存在`)
  const doc = xml(parts[path]), root = doc.documentElement
  if (!word(root, `${kind}s`) || children(root).some(node => !word(node, kind))) fail(`${label(kind)}部件结构不支持`)
  const ids = new Set(), entries = []
  for (const node of children(root)) {
    const id = attr(node, 'id'), type = attr(node, 'type') ?? 'normal'
    if (!/^-?(?:0|[1-9]\d*)$/u.test(id ?? '') || id === '-0' || ids.has(id)) fail(`${label(kind)}编号无效或重复`)
    ids.add(id)
    if (['separator', 'continuationSeparator', 'continuationNotice'].includes(type)) continue
    if (type !== 'normal') fail(`${label(kind)}类型不支持`)
    const paragraphs = children(node).map(p => {
      const kids = children(p), pr = kids.filter(n => word(n, 'pPr'))
      const runs = kids.filter(n => word(n, 'r'))
      const simple = word(p, 'p') && kids.length === runs.length + pr.length && pr.length <= 1 &&
        !child(pr[0], 'pPrChange') && !child(pr[0], 'sectPr') && runs.every(run => {
          const content = children(run), mark = content.some(n => word(n, `${kind}Ref`))
          const props = content.filter(n => word(n, 'rPr'))
          return props.length <= 1 && !child(props[0], 'rPrChange') && content.every(n => n.namespaceURI === W &&
            (mark ? ['rPr', `${kind}Ref`] : ['rPr', 't', 'tab', 'br', 'cr']).includes(n.localName))
        })
      return { p, simple, runs: runs.filter(run => children(run).some(n => word(n, 't') && n.textContent.length)) }
    })
    entries.push({ id, referenceCount:referenceCounts.get(id)||0, paragraphs,
      supported: paragraphs.length > 0 && paragraphs.every(p => p.simple) && paragraphs.some(p => p.runs.length) })
  }
  const ordinary = new Set(entries.map(entry => entry.id))
  if (refs.some(id => !ordinary.has(id))) fail(`${label(kind)}正文引用没有对应的普通注释`)
  return { path, doc, entries }
}

// Read the authored attributes independently from the write helpers. Missing or
// duplicate properties do not constitute proof, even if a style looks similar.
const property = (pr, name) => {
  const found = children(pr).filter(n => word(n, name))
  return found.length === 1 ? found[0] : undefined
}
function fontMatches(pr, key, value, font) {
  if (key === 'name' || key === 'latinName') {
    const slots = key === 'name' ? ['eastAsia', 'cs', ...(!font.latinName ? ['ascii', 'hAnsi'] : [])] : ['ascii', 'hAnsi']
    return slots.every(slot => pr.rFonts?.[slot] === value && pr.rFonts?.[slot === 'cs' ? 'cstheme' : `${slot}Theme`] === undefined)
  }
  if (key === 'size') return ['sz','szCs'].every(tag => pr[tag]?.val === String(Math.round(value*2)))
  if (key === 'bold' || key === 'italic') return (key === 'bold' ? ['b','bCs'] : ['i','iCs']).every(tag => pr[tag]?.val === String(Number(value)))
  return pr.color?.val?.toUpperCase() === value.replace(/^#/, '').toUpperCase() && ['themeColor','themeTint','themeShade'].every(k => pr.color?.[k] === undefined)
}
function paragraphMatches(pr, key, value) {
  if (key === 'alignment') return pr.jc?.val === ({Left:'left',Right:'right',Centered:'center',Center:'center',Justified:'both',Justify:'both'})[value]
  const spacing = pr.spacing
  if (key === 'spaceBefore' || key === 'spaceAfter') {
    const name = key === 'spaceBefore' ? 'before' : 'after'
    return spacing?.[name] === String(Math.round(value*20)) && spacing?.[`${name}Lines`] === undefined && spacing?.[`${name}Autospacing`] === undefined
  }
  const mode = {lineSpacing:'exact',lineSpacingMultiple:'auto',lineSpacingAtLeast:'atLeast'}[key]
  return spacing?.lineRule === mode && spacing?.line === String(Math.round(value*(mode === 'auto' ? 240 : 20)))
}
function paragraphReadback({ p, runs }) {
  // Compact, serializable direct property snapshot used by the task verifier.
  const snapshot = (pr, keys) => Object.fromEntries(keys.flatMap(key => {
    const node = property(pr,key)
    return node ? [[key,Object.fromEntries([...Array.from(node.attributes)].filter(a=>a.namespaceURI===W).map(a=>[a.localName,a.value]))]] : []
  }))
  return { paragraph: snapshot(child(p,'pPr'),['jc','spacing']), fonts: runs.map(run=>snapshot(child(run,'rPr'),['rFonts','sz','szCs','b','bCs','i','iCs','color'])) }
}

export function inspectNotes(parts, main) {
  return noteKinds.flatMap(kind => {
    try {
      return story(parts,kind,main).entries.map(entry=>{
        const fullText=noteText(entry), excerpt=fullText.slice(0,noteTextLimit)
        const item={kind,id:entry.id,supported:entry.supported,referenceCount:entry.referenceCount,
          text:excerpt,textTruncated:excerpt.length<fullText.length,
          ...(entry.supported && {formats:entry.paragraphs.map(paragraphReadback)})}
        // Keep complete text in-process, not in inspection JSON or model context.
        return Object.defineProperty(item,'fullText',{value:fullText})
      })
    } catch (error) {
      if (error.status!==422) throw error
      return [{kind,supported:false,reason:error.message}]
    }
  })
}

function matches(entry, op, property, key, value) {
  return entry.formats.every(row=>property==='font' ? row.fonts.every(font=>fontMatches(font,key,value,op.font)) :
    paragraphMatches(row.paragraph,key,value))
}

const noteText = entry => entry.paragraphs.map(({p})=>textOf(p)).join('\n')

export function selectNotes(entries, {kind,noteId,noteText:fragment}) {
  return (entries||[]).filter(entry=>(entry.kind===undefined||entry.kind===kind) && (noteId===undefined||entry.id===noteId) &&
    (fragment===undefined || (entry.fullText ?? (entry.paragraphs && noteText(entry)))?.includes(fragment)))
}

export function noteChecks(notes, op) {
  const entries = selectNotes(notes,op)
  const scope=op.noteText!==undefined?`${op.kind}:${entries.length===1?entries[0].id:'text'}`:op.noteId===undefined?op.kind:`${op.kind}:${op.noteId}`
  return ['font','paragraph'].flatMap(property=>Object.entries(op[property]||{}).map(([key,value])=>({
    target:`notes:${scope}.${property}.${key}`,
    passed:(hasNoteSelector(op)?entries.length===1&&entries[0].referenceCount===1:entries.length>0) &&
      entries.every(entry=>entry.supported && matches(entry,op,property,key,value)),
  })))
}

export function formatNotes(bytes, op, signal) {
  const parts=unpack(bytes), main=xml(parts['word/document.xml'])
  const {path,doc,entries:ordinary}=story(parts,op.kind,main)
  const entries=selectNotes(ordinary,op)
  if(op.noteText!==undefined && entries.length!==1)fail(entries.length?'注释原文匹配多条，请提供更具体的片段':'未找到包含该原文的注释')
  if(hasNoteSelector(op) && (entries.length!==1 || entries[0].referenceCount!==1))fail('指定注释不存在，或没有唯一的正文引用')
  if (!entries.length) fail(`没有可格式化的普通${label(op.kind)}`)
  if (entries.some(entry=>!entry.supported)) fail(`${label(op.kind)}含复杂或不支持的结构，整批未修改`)
  const before=canonical(doc.documentElement), changes=[]
  const saveOriginal=(owner,key)=>{
    const old=child(owner,key)
    changes.push({key,old:old?.cloneNode(true)})
    return ensureChild(owner,key)
  }
  for(const {paragraphs} of entries) for(const {p,runs} of paragraphs) {
    signal?.throwIfAborted()
    if(op.paragraph)applyParagraphProperties(saveOriginal(p,'pPr'),op.paragraph)
    if(op.font)for(const run of runs)applyFontProperties(saveOriginal(run,'rPr'),op.font)
  }
  const output=encodeXml(doc), checks=noteChecks(inspectNotes({...parts,[path]:output},main),op)
  if(!checks.length||checks.some(check=>!check.passed))fail(`${label(op.kind)}格式回读失败，未提交`)
  const hasChanges=canonical(doc.documentElement)!==before
  const saved=story({...parts,[path]:output},op.kind,main)
  const owners=selectNotes(saved.entries,op).flatMap(({paragraphs})=>paragraphs.flatMap(({p,runs})=>[...(op.paragraph?[p]:[]),...(op.font?runs:[])]))
  if(owners.length!==changes.length)fail('注释段落或文字范围已改变，未提交')
  owners.forEach((owner,index)=>{
    const {key,old}=changes[index], current=child(owner,key)
    if(old)owner.replaceChild(old,current);else owner.removeChild(current)
  })
  if(canonical(saved.doc.documentElement)!==before)fail('注释编号或非目标内容已改变，未提交')
  signal?.throwIfAborted()
  return {bytes:hasChanges?zipSync({...parts,[path]:output}):bytes,hasChanges,affected:hasChanges?owners.length:0,
    validation:{status:'passed',verifiedTargets:checks.map(check=>check.target),checks:['目标格式重读验证','保留注释引用、编号、分隔线和非目标部件'],
      limitations:['仅验证保存稿直接属性；脚注尾注的实际分页和显示需另查。']}}
}
