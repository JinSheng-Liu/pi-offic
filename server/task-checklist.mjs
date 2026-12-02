import { currentChecklistItem, tocPageNumbersId, tocPageNumbersReason } from './task-lifecycle.mjs'

// A task ledger records coverage, not independent proof of visual correctness.
const tocPageNumbersLabel = '重算并核对目录页码'

function requestsTocPageNumbers(request) {
  const clauses=request.split(/[。；;\n！？!?]/u)
  const allowUnverified=clauses.some(clause=>/(?:如果|若)[^。]{0,45}(?:不能|无法)[^。]{0,35}(?:重算|计算|核验)[^。]{0,16}页码[^。]{0,35}目录(?:的)?页码未核验/u.test(clause))
  return clauses.some(clause => {
    if(allowUnverified && (/(?:如果|若).*(?:不能|无法).*目录(?:的)?页码未核验/u.test(clause)
      || /(?:分别|单独|一并)?(?:说明|报告|列出).*页码是否(?:已)?(?:核验|验证)/u.test(clause)))return false
    if(allowUnverified && /(?:未|没)(?:检查|核验|验证).*目录(?:的)?页码.*(?:不得|不要|不应).*通过/u.test(clause))return false
    for (const match of clause.matchAll(/目录(?:的)?页码|目录[^，,]{0,16}?(?:重算|更新|校准|核对|准确|正确|实际)(?:[^，,]{0,6})?页码/gu)) {
      const before = clause.slice(0, match.index).split(/[，,]/u).at(-1)
      const after = clause.slice(match.index + match[0].length).split(/[，,]/u)[0]
      if (/(?:不(?:要|用|必|需要)|无需|无须|保留)\s*(?:重算|更新|核对|校准|修改|检查)?\s*(?:原有|已有|现有|准确的)?\s*$/u.test(before)
        || /^\s*(?:不(?:变|用|必|需要|要)|无需|无须|保持|保留|(?:的)?(?:字体|字号|颜色|格式|样式|对齐|缩进|位置|制表位|引导线))/u.test(after)) continue
      const matchesBodyPages = /^\s*(?:(?:应当|需要|要求|要|应|需|须|必须)\s*)?(?:跟|和|与)\s*(?:正文|实际分页)(?:的?(?:实际)?页码)?\s*(?:一致|对应|对得上|相符)/u.test(after)
      if (matchesBodyPages || /(?:重算|重新计算|计算|生成|更新|校准|核对|准确|正确|实际)/u.test(before + match[0] + after)) return true
    }
    return false
  })
}

function addHostItems(checklist, request) {
  if (requestsTocPageNumbers(request) && !checklist.items.some(item => item.id === tocPageNumbersId)) {
    checklist.items.push({ id: tocPageNumbersId, label: tocPageNumbersLabel, state: 'pending' })
  }
  return checklist
}

export function createChecklist(request){
  const requiresPlan=!/不(?:要|需要).*修改|只.*(?:分析|检查|解释)/.test(request)&&/(?:排版|整理|统一|修改|设置|规范)/.test(request)
  return addHostItems({schemaVersion:2,requiresPlan,items:[],continuations:0,stopReason:null}, request)
}

export function resumeChecklist(previous,request){
  if(previous?.schemaVersion===2){
    const next=structuredClone(previous)
    next.items = next.items.map(currentChecklistItem).filter(Boolean)
    next.continuations=0;next.stopReason=null
    for(const item of next.items) {
      if (item.requirement || item.proof || item.host) continue
      if (['blocked','needsDecision'].includes(item.state) || ['addressed','notApplicable'].includes(item.state)) {
        item.state='pending';delete item.evidenceId;delete item.question;delete item.failure;delete item.evidence
      }
    }
    return addHostItems(next, request)
  }
  // Legacy fixed scopes are history, not a new task plan. Re-read committed work.
  return createChecklist(request)
}

export function updateChecklist(checklist,items,currentRevision,evidence=[],hostVerified=new Set()){
  if(!Array.isArray(items)||!items.length||items.length>60)throw Error('任务清单需要 1–60 项')
  const next=structuredClone(checklist.items),seen=new Set()
  for(const item of items){
    if(!item.id||seen.has(item.id)||!item.label?.trim()||!['pending','awaitingVerification','addressed','blocked','needsDecision','notApplicable'].includes(item.state))throw Error('任务项 ID、名称或状态无效')
    seen.add(item.id)
    if (item.id === tocPageNumbersId || item.id === 'template-cover-pagination') {
      throw Error('目录页码和封面的实际页位不能由聊天提交作为证据')
    }
    const old=next.find(i=>i.id===item.id)
    if(old&&old.label!==item.label)throw Error('已有任务项不能改名；请新增补充项')
    if(item.state!=='pending'&&(!item.reason?.trim()||item.revision!==currentRevision))throw Error('关闭任务项必须提供当前版本和具体检查依据或阻塞原因')
    let proof
    if (['addressed','notApplicable'].includes(item.state) && !hostVerified.has(item.id)) {
      proof = evidence.find(entry => entry.toolCallId === item.evidenceId && entry.revision === currentRevision
        && (item.state === 'notApplicable' ? entry.kind === 'inspection' : ['commit', 'verification'].includes(entry.kind)))
      if (!proof?.targets?.includes(item.target?.trim())) throw Error('已处理或不适用必须引用当前版本相关工具证据 evidenceId，并使用该证据返回的 target')
    }
    if(item.state==='blocked'){
      const failure=evidence.find(e=>e.toolCallId===item.evidenceId&&e.isError&&e.revision===currentRevision&&e.toolName!=='update_task_checklist')
      if(!failure||!item.target?.trim())throw Error('受阻必须关联当前版本真实失败的工具调用 evidenceId，并限定具体 target；未检查应保持 pending 或 awaitingVerification')
    }
    if(item.state==='needsDecision'&&!item.question?.trim())throw Error('需要确认必须给出具体 question，不能用未检查替代')
    const entry={id:item.id,label:item.label,state:item.state,...(item.state!=='pending'?{reason:item.reason,revision:item.revision}:{})}
    if (proof) Object.assign(entry, { evidenceId: proof.toolCallId, target: item.target.trim(), evidence: proof })
    if(item.state==='blocked')Object.assign(entry,{evidenceId:item.evidenceId,target:item.target,failure:structuredClone(evidence.find(e=>e.toolCallId===item.evidenceId))})
    if(item.state==='needsDecision')entry.question=item.question
    if(old)next[next.indexOf(old)]=entry;else next.push(entry)
  }
  if(next.length>60)throw Error('任务清单最多 60 项')
  checklist.items=next
  return checklist
}

export async function runToTaskBoundary({prompt,request,checklist,revision,revalidate,hasCommits,signal,persist,maxContinuations=12,stopReason,canContinue,verifiedProgress}){
  let message=request,stagnant=0
  const seen=new Set(verifiedProgress?.() ?? [])
  for(;;){
    signal?.throwIfAborted()
    await prompt(message)
    signal?.throwIfAborted()
    const currentRevision=await revision()
    await refreshChecklistEvidence(checklist,currentRevision,revalidate)
    signal?.throwIfAborted()
    checklist.items = checklist.items.map(currentChecklistItem).filter(Boolean)
    const pageNumbers = checklist.items.find(item => item.id === tocPageNumbersId)
    if (pageNumbers) Object.assign(pageNumbers, { state: 'awaitingVerification', revision: currentRevision, reason: tocPageNumbersReason })
    const waiting=new Set(checklist.items.filter(i=>i.state==='needsDecision').map(i=>i.id))
    const pending=checklist.items.filter(i=>['pending','awaitingVerification'].includes(i.state) &&
      i.id !== tocPageNumbersId && !(i.dependsOn??[]).some(id=>waiting.has(id)))
    const missing=(checklist.requiresPlan||hasCommits())&&!checklist.items.length
    const stopped=stopReason?.()
    if (!pending.length && !missing) {
      if (checklist.items.some(item=>item.state==='blocked')) checklist.stopReason='blocked'
      else if (waiting.size) checklist.stopReason='needs-decision'
      else if (pageNumbers) checklist.stopReason='awaiting-download'
      else checklist.stopReason='scope-addressed'
      await persist()
      return
    }
    if(stopped){checklist.stopReason=stopped;await persist();return}
    if(canContinue?.()===false){checklist.stopReason='locked-scope-pending';await persist();return}
    // Count new verified coverage, not new IDs, revisions or repeated writes.
    const keys=[...checklist.items.filter(i=>i.host).map(i=>`host:${JSON.stringify([i.id,i.state,i.proof?.passed??null])}`),
      ...(verifiedProgress?.(currentRevision) ?? [])]
    const advanced=keys.some(key=>!seen.has(key))
    for(const key of keys)seen.add(key)
    stagnant=checklist.continuations===0||advanced?0:stagnant+1
    if(stagnant>=1||checklist.continuations>=maxContinuations){
      checklist.stopReason=stagnant>=1?'no-progress':'continuation-limit';await persist();return
    }
    checklist.continuations++
    await persist()
    const remaining = pending.map(({id,label,reason})=>({id,label,reason:reason?.slice(0,120)})).slice(0,12)
    message=`[宿主任务检查：原需求尚未处理完，继续同一任务。当前版本 ${currentRevision}。${missing?'普通校排请用 update_task_checklist 登记原需求的独立项目。':`待处理 ${pending.length} 项：${JSON.stringify(remaining)}。`}调用 read_task_request 读取原要求或分页查询清单。只处理剩余要求，不重复已提交操作。关闭任务项需当前版本、实际目标和证据。未检查不能标受阻。]`
  }
}

export async function refreshChecklistEvidence(checklist, revision, revalidate) {
  for (const item of checklist.items) {
    if (!['addressed','notApplicable'].includes(item.state) || item.revision === revision) continue
    if (item.state === 'addressed' && item.evidence && await revalidate?.(item,revision)) {
      item.revision = revision
      continue
    }
    item.state = 'awaitingVerification'
    item.reason = '工作稿已变化，请重新定位或回读此项；不要重复已提交操作。'
  }
}
