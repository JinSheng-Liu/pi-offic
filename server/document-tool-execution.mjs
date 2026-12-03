import {digest, problem} from './document/package.mjs'
import {assertTaskPlanned,authorizeDocumentTool} from './document-tool-policy.mjs'

export const textToolResult = value => ({content:[{type:'text',text:JSON.stringify(value)}],details:value})

const inspectionTools = new Set(['inspect_document','analyze_formatting','audit_numbering','audit_reference_front_matter'])
const stableJson = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))) : item)

function operationTargets(op) {
  return [
    ...(op.indices || []).map(index=>`paragraph:${index}`),
    ...(op.sectionIndices || []).map(index=>`section:${index}`),
    ...(op.sections || []).map(({index})=>`section:${index}.pageNumber`),
    ...(op.groups || []).flatMap(group=>group.items.map(item=>`paragraph:${item.index}`)),
    ...(op.tableIndex===undefined?[]:[`table:${op.tableIndex}`]),
    ...(op.scope?[`scope:${op.scope}`]:[]),
  ]
}

function recordEvidence(task, name, args, call, revision, value, planAuditSteps) {
  const inspection=inspectionTools.has(name)
  const verifiedPlan=name==='apply_formatting'&&value.audit?.planTargetsVerified===true
  const committed=args?.revision<revision&&Boolean(value.validation?.checks?.length)
  const kind=verifiedPlan?'verification':inspection?'inspection':committed?'commit':null
  if (!kind) return value

  const receipt=value.validation?.operationReceipt
  const targets=[...new Set([
    ...(inspection?[`${name}:${args?.view || args?.scope || 'summary'}`]:[]),
    ...(value.audit?.verifiedTargets || []),
    ...(value.validation?.verifiedTargets || []),
    ...(committed?receipt?.operations || []:[]).flatMap(operationTargets),
  ])]
  if (!targets.length) targets.push(`tool:${name}`)
  const auditSteps=verifiedPlan?(planAuditSteps || [{label:'指定格式回读',operations:args.operations}])
    : committed&&receipt?.kind==='format'&&receipt.operations?[{label:'已提交格式',operations:receipt.operations}]:undefined
  task.evidence.push({toolCallId:call,toolName:name,revision,kind,targets,
    ...(auditSteps?.length?{auditSteps,auditTargetHash:verifiedPlan?value.audit.targetHash:undefined}:{})})
  return {...value,evidenceId:call,evidenceTargets:targets.slice(0,30)}
}

export function wrapDocumentTool(tool, {store,id,getTask,readInspection}) {
  const {name}=tool
  return {
    ...tool,
    async execute(call, input, signal, ...rest) {
      const task=getTask()
      assertTaskPlanned(task,name,input)
      const key=task&&digest(stableJson([task.currentRevision,name,input]))
      const failure=task?.failedCalls.get(key)
      if (failure) {
        task.metrics.repeatedFailures++
        throw problem(failure.message,failure.status)
      }
      try {
        const args=await authorizeDocumentTool({store,id,task,readInspection},name,input)
        const execute=()=>tool.execute(call,args,signal,...rest)
        const read=name==='inspect_document'&&task?await task.reads.run(task.currentRevision,args,call,execute):null
        if (read?.reused) {
          task.metrics.repeatedReads++
          return task.pages.project(textToolResult(read.result),name)
        }
        if (read&&!read.result.isError) task.metrics.effectiveReads++
        const {auditSteps,...result}=read?.result??await execute()
        const original=result.details
        let value=original
        const revision=value?.revision??value?.currentRevision
        if (task&&!task.template&&!result.isError&&Number.isInteger(revision)) value=recordEvidence(task,name,args,call,revision,value,auditSteps)
        if (value!==original) Object.assign(result,textToolResult(value))
        return task?.pages.project(result,name)??result
      } catch (error) {
        if (key&&[400,409,422].includes(error.status)&&task.failedCalls.size<120) task.failedCalls.set(key,{message:error.message,status:error.status})
        throw error
      }
    },
  }
}