import {problem} from './document/package.mjs'
import {tocPageNumbersId} from './task-lifecycle.mjs'
import {assertLocalOperations, assertOrdinaryOperations, locksOrdinaryScope, normalizeDocumentTerms, requestAllows, requestsMergedHeaderFill, requestsSectionPageNumbers, requestsTocRefresh, singleDocumentOperation} from './document/tasks/task-intent.mjs'
import {assertParagraphScope} from './document/tasks/paragraph-scope.mjs'
import {authorizesSectionSplit} from './document/sections/section-split.mjs'
import {authorizesNoteFormat, explicitTabularConversion, requestsThreeLineTables} from './document/tasks/structural-audit.mjs'
import {selectNotes} from './document/objects/note-format.mjs'
import {requireExplicitStyleCreation} from './document/tasks/style-intent.mjs'
import {hasNativeToc} from './document/directory/toc-layout.mjs'
import {findTabularSources, tabularGroupOrdinal} from './document/tables/tabular-targets.mjs'

export const documentReadTools = ['inspect_document','read_task_request','read_task_report']
export const templateTools = ['inspect_document','analyze_formatting','apply_layout_template','verify_formatting','read_task_report','read_task_request']
export const fullFormatTools = ['inspect_document','read_task_request','read_task_report','apply_full_format','verify_formatting']
export const localTools = ['inspect_document','read_task_request','read_task_report']

export function ordinaryToolNames(text, reference) {
  const single = singleDocumentOperation(text)
  if (single) return [...documentReadTools,'update_task_checklist',single,'verify_formatting']
  const names = ['inspect_document','apply_formatting','verify_formatting','read_task_request','read_task_report','update_task_checklist']
  const groups = [
    [/页眉|页脚|首页不同|奇偶页/u,'set_header_footer'], [/页码|续编/u,'set_section_page_numbers'],
    [/编号|列表|条款/u,'audit_numbering','apply_native_numbering'], [/目录|\bTOC\b|Table of Contents/iu,'update_native_toc','normalize_toc_layout'],
    [/题注|图题|表题|caption/iu,'add_captions','normalize_caption_layout'], [/(?:转成|转为|转换成|转换为|做成).*表格/u,'convert_tabular_text'],
    [/一致性|格式分布/u,'analyze_formatting'],
  ]
  for (const [pattern,...tools] of groups) if (requestAllows(text,pattern)) names.push(...tools)
  if (requestsSectionPageNumbers(text) && !names.includes('set_section_page_numbers')) names.push('set_section_page_numbers')
  if (requestsThreeLineTables(text) && !names.includes('convert_tabular_text')) names.push('convert_tabular_text')
  if (reference) names.push('audit_reference_front_matter',...reference.regions.map(region=>`restore_reference_${region}`))
  return names
}

async function checkPreservedStructures(task, name, args, ops, inspectCurrent) {
  const protectedText = task?.intent.restrictions.join('\n') ?? ''
  const keepTables = /^(?:(?:所有|全部|现有|原有)?表格(?:和原文)?[^。\n]*(?:保持|保留|不变|不动)|(?:不改|不动|禁止修改|不要修改|保留)(?:所有|全部|现有|原有)?表格)/mu.test(protectedText)
  const protectedTables = new Set([...protectedText.matchAll(/第\s*(\d+)\s*张表/gmu)].map(match=>Number(match[1])-1))
  if (protectedTables.size && (ops?.some(op=>protectedTables.has(op.tableIndex)||['all','tableText'].includes(op.scope)) || args.structure?.tables?.some(table=>protectedTables.has(table.tableIndex)))) {
    throw problem('本次指定保留的表格不允许修改。',422)
  }
  const keepToc = /目录[^。\n]*(?:保持|保留|不变|不动)|(?:不改|不动|禁止修改|不要修改|不要更新|保留).*目录/u.test(normalizeDocumentTerms(protectedText))
  if (keepTables && (args.structure?.tables || args.rules?.some(rule=>rule.role==='tableText') || ops?.some(op=>['all','tableText','tableRows','tableCells','tableAppearance','fitTableWidth','tabularText'].includes(op.scope)) || name==='convert_tabular_text')) {
    throw problem('本次要求保留表格，未修改。',422)
  }
  if (keepToc && (args.structure?.tocLevels || ops?.some(op=>['all','tocTitle','tocEntries'].includes(op.scope)) || ['update_native_toc','normalize_toc_layout'].includes(name))) {
    throw problem('本次要求保留目录，未修改。',422)
  }
  const indices=keepToc ? ops?.flatMap(op=>op.indices ?? []) : undefined
  if (indices?.length) {
    const {paragraphs}=await inspectCurrent()
    if (indices.some(index=>paragraphs[index]?.role==='toc' || /^(?:目\s*录|contents|table of contents)$/iu.test(paragraphs[index]?.text.trim()??''))) {
      throw problem('本次要求保留目录，未修改目录段落。',422)
    }
  }
}

function checkStructurePermission(request, name, args, ops) {
  const permissions = [
    [ops?.some(op=>op.scope==='tabularText'),explicitTabularConversion,'文字转成表格'],
    [name==='update_native_toc'&&args.mode!=='refresh',/(?:生成|创建|插入|新增|替换|转换|建立).*(?:目录)|(?:手工目录|目录条目).*(?:转为|换成)/u,'新增或替换目录'],
    [name==='add_captions',/(?:添加|新增|插入|补充?|生成).*(?:题注|图题|表题)/u,'添加题注'],
    [ops?.some(op=>op.scope==='floatingObjects'&&['inlinePicture','captionInFlow'].includes(op.objectLayout)),/(?:转为|转成|转换为|移入|改为|改成).*(?:嵌入|正文流|文档流)/u,'转换浮动对象'],
    [ops?.some(op=>op.scope==='coverLayout'),/(?:重排|重新排版|重新布局|两列).*(?:封面)|封面.*(?:重排|两列)/u,'重排封面结构'],
    [ops?.some(op=>op.scope==='tocTitle'),/(?:拆分|分离).*目录标题|目录标题.*(?:拆分|分离)/u,'拆分目录标题'],
    [ops?.some(op=>op.scope==='convertCaptions'||op.scope==='numberEquations')||name==='apply_native_numbering',/(?:编号|SEQ|域)/iu,'编号转换'],
  ]
  for (const [enabled,pattern,label] of permissions) if (enabled && !requestAllows(request,pattern)) throw problem(`需明确授权${label}，未修改。`,422)
}

const referenceRegions = {restore_reference_cover:'cover',restore_reference_declaration:'declaration',restore_reference_authorization:'authorization'}

// 清单可以由宿主直接提供，普通任务也可以按用户原文登记。
export function assertTaskPlanned(task, name, args) {
  if (task?.intent.mode !== 'ordinary' || !task.checklist.requiresPlan || task.readOnly || task.resumeReadOnly) return
  if (task.checklist.items.some(item => item.id !== tocPageNumbersId) ||
      ['set_section_page_numbers','update_native_toc'].includes(name) && task.checklist.items.some(item => item.host)) return
  if (documentReadTools.includes(name) || ['update_task_checklist','analyze_formatting','audit_numbering','audit_reference_front_matter','verify_formatting'].includes(name)) return
  if (name === 'apply_formatting' && args.requirements?.length && args.batches?.length) return
  throw problem('执行修改前需要本次排版清单。', 422)
}

export async function authorizeDocumentTool({store,id,task,readInspection}, name, args) {
  if (task?.allowedTools && !task.allowedTools.has(name)) throw problem('本阶段没有开放该文档工具。',422)
  const ops = name==='apply_formatting' ? args.operations : undefined
  const tableOperations = name === 'apply_full_format' ? args.structure?.tables : ops?.filter(op => op.scope === 'tableAppearance')
  if (tableOperations?.some(op => op.appearance?.includeMergedHeaderCells) && !requestsMergedHeaderFill(task?.authorizationText ?? '')) {
    throw problem('请明确是否将整个跨行合并单元格一起着色，未修改。',422)
  }
  const pageRules = task?.pageRules
  const footerOperation = task?.footerOperation
  if (pageRules?.some(rule=>rule.startOnly) && ops?.some(op=>op.scope==='ensurePageNumbers'||op.scope==='footerPageNumber'&&!footerOperation)) {
    throw problem('本次只授权修改已定位分节的起始页码。',422)
  }
  const sectionNumbers = name==='set_section_page_numbers' ? args.sections : ops?.filter(op=>op.scope==='sectionPageNumbers').flatMap(op=>op.sections)
  if (footerOperation && !pageRules?.length &&
      (sectionNumbers?.length || ops?.some(op => op.scope === 'ensurePageNumbers'))) {
    throw problem('本次只授权调整现有页脚页码的对齐。', 422)
  }
  if (footerOperation && ops?.some(op => op.scope === 'footerPageNumber' &&
      (op.alignment !== footerOperation.alignment || op.font ||
        op.sectionIndices?.some(index => !footerOperation.sectionIndices.includes(index))))) {
    throw problem('页脚页码操作超出已授权的对齐或分节。', 422)
  }
  if (pageRules?.length && sectionNumbers?.some(rule=>!pageRules.some(wanted=>wanted.index===rule.index&&wanted.expected.format===rule.format&&wanted.expected.start===(rule.start??null)&&rule.alignment===undefined))) {
    throw problem('分节页码操作超出已确认的节、格式或起点。',422)
  }
  if ((sectionNumbers?.length||ops?.some(op=>op.scope==='ensurePageNumbers'||op.scope==='footerPageNumber')) && task?.checklist.items.some(item=>item.id==='section-page-numbers-unverified')) {
    throw problem('请先明确页码格式、起点和要调整的现有分节，未修改。',422)
  }
  const inspectCurrent = () => store.bytes(id,args.revision).then(readInspection)
  const conversion = name === 'convert_tabular_text' ? args : ops?.find(op=>op.scope==='tabularText')
  const ordinal = conversion && tabularGroupOrdinal(task?.requests?.join('\n') ?? task?.authorizationText ?? '')
  if (conversion && (ordinal !== undefined || (name==='convert_tabular_text' && !requestAllows(task?.authorizationText??'',explicitTabularConversion)))) {
    const targets=task?.targets?.filter(target=>target.kind==='table'&&(ordinal!==undefined||target.threeLine)) ?? []
    if (!targets.length) throw problem('当前要求未绑定可转换的数据表。',422)
    const {paragraphs}=await inspectCurrent()
    const matches=targets.some(target=>{
      const sources=findTabularSources(paragraphs,target.rows)
      return sources.length===1 && sources[0].length===conversion.indices.length &&
        sources[0].every((index,offset)=>index===conversion.indices[offset])
    })
    if (!matches) throw problem('请使用当前稿中完整、连续的已识别数据表。',422)
  }
  if (task?.intent.mode==='local' && ops) assertLocalOperations(task.local?.operation,ops)
  if (task?.requirements.length && ops) assertOrdinaryOperations(task.requirements,ops,await inspectCurrent(),locksOrdinaryScope(task.authorizationText,task.requirements))
  await checkPreservedStructures(task,name,args,ops,inspectCurrent)
  checkStructurePermission(task?.authorizationText??'',name,args,ops)
  const refreshOnly = requestsTocRefresh(task?.authorizationText??'')
  if (refreshOnly && (name==='normalize_toc_layout'||name==='update_native_toc'&&args.mode!=='refresh')) {
    throw problem('本次只授权刷新现有目录。',422)
  }
  const linkedLevels = name==='update_native_toc'&&args.mode==='refresh'?args.levels:name==='apply_full_format'?args.structure?.tocLevels:undefined
  if(linkedLevels!==undefined && (refreshOnly || !hasNativeToc(await store.bytes(id,args.revision)))) {
    const level=`(?:${linkedLevels}|${'一二三四'[linkedLevels-1]})`
    const explicit=new RegExp(`目录[^。；，\\n]{0,16}(?:只列到|仅列到|保留|显示|到|设为|改为|更新至|缩至)\\s*${level}\\s*级`,'u')
    if(!requestAllows(task?.authorizationText??'',explicit))throw problem('请明确现有链接目录要保留到第几级；单纯刷新不改变级数。',422)
  }
  if (/^restore_reference_|^audit_reference_front_matter$/u.test(name)) {
    const reference=task?.reference, region=referenceRegions[name]
    if (!reference || region&&!reference.regions.includes(region)) throw problem('本次任务未绑定该参考稿或区域。',422)
    const current=await store.metadata(reference.id)
    if (current.revision!==reference.revision||current.current.hash!==reference.hash) throw problem('参考稿已变化，请重新发起任务确认参考稿。',409)
    args={...args,referenceId:reference.id,referenceRevision:reference.revision}
  }
  const boundary=ops?.find(op=>op.scope==='splitSection') ?? (name==='apply_full_format' ? args.structure?.splitSection : undefined)
  if (boundary && !authorizesSectionSplit(task?.requests.join('\n')??'',boundary.expectedText)) throw problem('新增分节需用户明确指定：在“完整段落原文”前插入下一页分节符',422)
  if ((task?.readOnly || task?.resumeReadOnly) && !documentReadTools.includes(name) && name!=='verify_formatting') throw problem('本阶段仅复核，不允许修改文档',409)
  if (task?.template && !templateTools.includes(name)) throw problem('模板任务只能通过应用模板工具写入文档',409)
  if (task?.full && !fullFormatTools.includes(name)) throw problem('全文格式任务只允许通过宿主清单修改文档',409)
  assertParagraphScope(task?.paragraphScope,name,args)
  if (ops) requireExplicitStyleCreation(ops,task?.requests)
  const targets=task?.targets??[]
  if (ops?.some(op=>op.objectLayout==='rightSquare' && !targets.some(t=>t.kind==='pictureLayout'&&t.property==='square'&&t.name===op.expectedName))) {
    throw problem('请明确指定要移到正文右侧并设为四周型环绕的图片原名',422)
  }
  if (ops?.some(op=>op.objectLayout==='resizeToWidth' && !targets.some(t=>t.kind==='pictureResize'&&t.heightEmu&&t.name===op.expectedName&&t.widthEmu===op.widthEmu))) {
    throw problem('等比缩放需明确图片原名和目标宽度，且与本任务要求一致',422)
  }
  for (const op of ops??[]) if (op?.scope==='notes') {
    const target=authorizesNoteFormat(targets,op)
    if (!target) throw problem('请明确注释范围和格式；按原文定位时须唯一匹配并使用用户给出的片段',422)
    if (op.noteText!==undefined) {
      const entries=selectNotes((await inspectCurrent()).notes,op)
      if (entries.length!==1||entries[0].id!==target.resolvedId||!entries[0].supported||entries[0].referenceCount!==1) throw problem('当前稿的注释原文不再唯一匹配任务起点的目标，未修改',422)
    }
  }
  if (ops?.some(op=>op.objectLayout==='topBottom' && !targets.some(t=>t.kind==='pictureLayout'&&t.property==='topBottom'&&t.name===op.expectedName))) {
    throw problem('请明确指定要改为上下型环绕的图片原名',422)
  }
  return args
}
