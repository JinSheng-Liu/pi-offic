import {runDocumentJob} from '../document-jobs.mjs'
import {validateOperations} from '../rules.mjs'
import {problem} from '../package.mjs'

// Structural changes invalidate following paragraph/object indices. They remain
// separate tools: inspect the resulting document before planning the next phase.
const structural=new Set(['floatingObjects','tocTitle','coverLayout','convertCaptions','tabularText','numberEquations','nativeNumbering'])

// Explicit targets share a final value across batches. Keep structurally
// unrelated operations and preserve the order of real dependencies.
export function assertBatchValues(steps) {
  const values=new Map()
  for(const step of steps)for(const op of step.operations) {
    const targets=op.indices?.map(i=>`p:${i}:${op.text??''}:${op.occurrence??0}`)??op.sectionIndices?.map(i=>`s:${i}`)??(op.tableIndex!==undefined?[`t:${op.tableIndex}`]:[])
    for(const target of targets)for(const group of ['font','paragraph','page','margins','columns'])for(const [property,value] of Object.entries(op[group]??{})) {
      const key=`${target}:${group}:${property}`, serialized=JSON.stringify(property==='size'?Math.round(value*2)/2:value)
      if(values.has(key)&&values.get(key)!==serialized)throw problem('分批计划对同一目标和属性给出了不同值，请先确认；未修改。',422)
      values.set(key,serialized)
    }
  }
}
export async function executeFormatPlan(store,id,revision,steps,signal,onProgress=()=>{},{audit=true,onTiming,groupTemplateFormatting=false}={}){
  if(!Array.isArray(steps)||!steps.length||steps.length>100)throw problem('计划需要1–100个步骤')
  for(const step of steps){
    if(typeof step.label!=='string'||!step.label.trim()||step.label.length>160)throw problem('计划步骤需要简短名称')
    validateOperations(step.operations)
    if(step.operations.some(op=>structural.has(op.scope)))throw problem('结构转换必须独立执行并重读索引后再创建格式计划')
  }
  const executionSteps=steps
  const auditSteps = executionSteps.slice()
  const report={inputRevision:revision,currentRevision:revision,state:'running',requirementsVerified:false,visualVerified:false,
    steps:executionSteps.map(({label,itemId},index)=>({index,label,state:'pending',...(itemId!==undefined&&{itemId})}))}
  const publish=async()=>{
    try{await onProgress(report, auditSteps.slice())}catch{report.progressDeliveryFailures=(report.progressDeliveryFailures||0)+1}
  }
  const completed=new Set()
  let fallbackUntil = 0
  for(let i=0;i<executionSteps.length;i++){
    const step=executionSteps[i]
    const scope = step.operations.length === 1 ? step.operations[0].scope : undefined
    let end=i+1
    if(groupTemplateFormatting && i >= fallbackUntil && ['namedStyle','text'].includes(scope)) {
      const selected=new Set(step.operations[0].indices)
      while(end<executionSteps.length&&end-i<30){
        const next=executionSteps[end].operations
        if(next.length!==1||next[0].scope!==scope||scope==='namedStyle'&&next[0].indices.some(index=>selected.has(index)))break
        for(const index of next[0].indices)selected.add(index)
        end++
      }
    }
    const grouped=end-i>1
    const batchKind = scope === 'text' ? 'template-text' : 'template-styles'
    const reports=report.steps.slice(i,end)
    try{
      signal?.throwIfAborted()
      const operations=grouped?executionSteps.slice(i,end).flatMap(s=>s.operations):step.operations
      const key=step.operations.every(op=>op.scope==='indices'&&!op.style)?JSON.stringify(step.operations):null
      if(key&&completed.has(key)) {
        Object.assign(report.steps[i],{state:'unchanged',revision:report.currentRevision,affected:0})
        await publish();continue
      }
      for(const item of reports)item.state='running'
      await publish()
      const apply=()=>grouped?store.workflow.execute(id,report.currentRevision,{kind:batchKind,operations},signal):store.apply(id,report.currentRevision,operations,signal)
      const label = grouped ? (scope === 'text' ? '应用模板字符格式' : '应用模板命名样式') : step.label
      const result=await (store.withStep?store.withStep(label,apply):apply())
      if(result.timings)onTiming?.(result.timings)
      if (result.auditOperations && !grouped && scope !== 'namedStyle') {
        auditSteps[i] = {...executionSteps[i],operations:result.auditOperations}
      }
      report.currentRevision=result.document.revision
      if(result.hasChanges!==false)completed.clear()
      if(key)completed.add(key)
      for(const [index,item] of reports.entries())Object.assign(item,{state:result.hasChanges===false?'unchanged':'committed',revision:report.currentRevision,
        affected:grouped?(result.hasChanges===false?0:new Set(operations[index].indices).size):result.affected})
      i=end-1
      await publish()
    }catch(error){
      if (grouped && scope === 'text' && error.status === 422 && !signal?.aborted) {
        for (const item of reports) item.state = 'pending'
        fallbackUntil = end
        i--
        continue
      }
      for(const item of reports)Object.assign(item,{state:signal?.aborted?'cancelled':'failed',reason:error.message})
      report.state=signal?.aborted?'cancelled':'partial';await publish()
      return report
    }
  }
  report.state='executed'
  if(!audit){await publish();return report}
  try{
    signal?.throwIfAborted()
    report.audit=await runDocumentJob('audit',{bytes:await store.bytes(id,report.currentRevision),steps:auditSteps},signal)
    if (!report.audit.planTargetsVerified) report.state='partial'
    if(report.audit.planTargetsVerified)for(const step of report.steps)if(step.state==='unchanged')step.state='alreadySatisfied'
    signal?.throwIfAborted()
  }catch(error){
    report.state=signal?.aborted?'cancelled':'partial'
    report.audit={planTargetsVerified:false,requirementsVerified:false,visualVerified:false,reason:error.message,
      note:'步骤已提交，最终验收未完成；请重新验收当前版本，不要重复执行已提交步骤。'}
  }
  await publish()
  return report
}

// 一份格式清单可有多个核对项，但只发布最终工作稿。
export async function commitFormatPlan(store, id, revision, steps, signal, onProgress, options) {
  let operations
  const saved = await store.stageDocument(id, revision, '应用格式清单', signal, candidate =>
    executeFormatPlan(candidate, id, revision, steps, signal, (_report, auditSteps) => {
      operations = auditSteps
    }, options))
  const report = saved.result
  report.currentRevision = saved.revision
  for (const step of report.steps) if (step.revision > revision) step.revision = saved.revision
  await onProgress(report, operations)
  return report
}
