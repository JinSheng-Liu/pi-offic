import { problem } from '../package.mjs'
import { readOoxmlDocument, findTextRanges } from '../ooxml-reader.mjs'

const quote = '“([^”\\r\\n]+)”|「([^」\\r\\n]+)」|"([^"\\r\\n]+)"'
const ordinal = '[0-9０-９一二两三四五六七八九十百千零〇]+'
const intro = /^(?:请\s*)?(?:(?:只|仅)\s*)?(?:修改|改|调整|设置|格式化|排版|把|将)\s*/u
const singleParagraph = new RegExp(`^(?:第\\s*(${ordinal})\\s*(?:个段落|段落|段)(?![号落])|(?:包含|含有|原文为)?\\s*(?:${quote})(?:所在的?)?(?:的)?(?:那个|那一|这一|这)?(?:个)?段落)`,'u')
const ordinalPrefix = new RegExp(`^\\s*(?:[^\\s的中内里（）()，,。；;：:]{0,12}(?:标题|题名)\\s*)?[（(]\\s*以\\s*(?:${quote})\\s*(?:开头|起首)\\s*[）)]`, 'u')
const exactQuoted = new RegExp(`^(?:${quote})(?=\\s*(?:改为|改成|设为|设置为|调整为|调整成|加粗|斜体|居中|的(?:字体|字号|格式|对齐|行距)))`,'u')
const selectionTarget = /^(?:请\s*)?(?:(?:只|仅)\s*)?(?:(?:把|将|修改|调整|设置|格式化)\s*)?(?:当前)?(?:选中的?)(段落|内容|文字|文本)|^(?:请\s*)?(?:(?:只|仅)\s*)?(?:(?:把|将|修改|调整|设置|格式化)\s*)?当前选区/u

export function ordinalNumber(raw) {
  const value = raw.normalize('NFKC')
  if (/^\d+$/u.test(value)) return Number(value)
  const digit = '零一二三四五六七八九'
  const units = { 十:10, 百:100, 千:1000 }
  if (!/[十百千]/u.test(value)) return Number([...value].map(ch=>digit.indexOf(ch==='〇'?'零':ch==='两'?'二':ch)).join(''))
  let n=0, part=0, last=10000
  for (const ch of value) {
    if (units[ch]) {
      if (units[ch]>=last) return NaN
      last=units[ch]; n+=(part || 1)*last; part=0
    } else part=digit.indexOf(ch==='〇'?'零':ch==='两'?'二':ch)
  }
  return n+part
}

// Only bounded, explicit single-paragraph requests enter this lane. The
// editor's human-readable annotation is never accepted as authorization.
export function paragraphScopeRequest(message) {
  const text=message.replace(/^\[当前编辑器选区提示：[^\n]*\]\r?\n/u,'').trim()
  const selected=selectionTarget.exec(text)
  if (selected) return { kind:'selection', paragraphOnly:selected[1]==='段落',tail:text.slice(selected[0].length) }
  const prefix=intro.exec(text)
  if (!prefix) return null
  const rest=text.slice(prefix[0].length).replace(/^(?:本(?:文(?:档)?|稿)|这份文档|该文档|文档)(?:的)?\s*(?=第)/u, '')
  const match=singleParagraph.exec(rest)
  if (match) {
    let tail=rest.slice(match[0].length)
    const prefixCheck = match[1] === undefined ? null : ordinalPrefix.exec(tail)
    if (prefixCheck) tail = tail.slice(prefixCheck[0].length)
    if (/^\s*(?:至|到|[-—–、]|和|与|及|以及|或)\s*第/u.test(tail) || /^\s*[,，]\s*第[^，。；\r\n]{1,14}段[^，。；\r\n]{0,12}(?:也|同样)/u.test(tail)) return {kind:'unresolved'}
    if (match[1]!==undefined) {
      const expectedPrefix = prefixCheck?.slice(1).find(value => value !== undefined)
      return { kind:'ordinal', index:ordinalNumber(match[1])-1, tail, ...(expectedPrefix && { expectedPrefix }) }
    }
    return {kind:'contains',text:match[2]??match[3]??match[4],tail}
  }
  const quoted=exactQuoted.exec(rest)
  return quoted ? {kind:'exact',text:quoted[1]??quoted[2]??quoted[3],tail:rest.slice(quoted[0].length)} : null
}

export function resolveParagraphScope(bytes, request, selection) {
  const { paragraphs } = readOoxmlDocument(bytes)
  let indices, text
  if (request.kind==='ordinal') {
    const candidate = paragraphs[request.index]
    if (candidate && (!request.expectedPrefix || candidate.text.trimStart().startsWith(request.expectedPrefix))) indices = [request.index]
  }
  if (['exact','contains'].includes(request.kind)) indices=paragraphs.flatMap((p,i)=>
    (request.kind==='exact' ? p.text===request.text : p.text.includes(request.text)) ? [i] : [])
  if (request.kind==='selection' && selection) {
    const paragraph=paragraphs[selection.index]
    if (paragraph?.text===selection.paragraph && findTextRanges(paragraph,selection.text).length===1) {
      indices=[selection.index]
      if (!request.paragraphOnly) text=selection.text
    }
  }
  const index=indices?.[0], target=paragraphs[index]
  return indices?.length===1 && target.text.trim() && !target.generatedToc
    ? {index,paragraph:target.text,...(text!==undefined&&{text})} : null
}

const nonWriting = new Set(['apply_local_format','inspect_document','analyze_formatting','audit_numbering','audit_reference_front_matter',
  'validate_document','verify_formatting','read_task_request','read_task_report','load_document_skill','update_task_checklist'])
const paragraphOps = new Set(['indices','text','namedStyle','characterStyle'])

export function assertParagraphScope(scope, toolName, args) {
  if (scope===undefined || nonWriting.has(toolName)) return
  if (!scope) throw problem('未能唯一定位授权段落或选中文字，未修改；请指定准确段落或重新选择。',422)
  const operations=toolName==='apply_formatting' ? args.operations : toolName==='execute_format_plan'
    ? args.steps?.flatMap(step=>step.operations) : undefined
  if (!operations?.length || operations.some(op=>!paragraphOps.has(op?.scope) || op.indices?.length!==1 || op.indices[0]!==scope.index ||
    (scope.text!==undefined && (!['text','characterStyle'].includes(op.scope) || op.text!==scope.text)))) {
    throw problem('格式操作超出用户明确授权的段落或文字范围，未修改。',422)
  }
}

export function verifyParagraphScope(bytes, scope) {
  const target = readOoxmlDocument(bytes).paragraphs[scope.index]
  if (!target || target.generatedToc || target.text !== scope.paragraph ||
      (scope.text !== undefined && findTextRanges(target, scope.text).length !== 1)) {
    throw problem('已保存稿的授权范围已变化，请重新定位后再修改。',409)
  }
}
