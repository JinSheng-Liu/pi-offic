import { createHash } from 'node:crypto'

const documentReads = new Set(['inspect_document','analyze_formatting','audit_numbering','audit_reference_front_matter',
  'validate_document','verify_formatting','read_task_report','read_task_request','update_task_checklist','load_document_skill'])
// Only identical successful reads are elided. Revisions, writes and errors remain intact.
// The persisted messages are not changed; Pi uses this projection for model requests.
export async function deduplicateDocumentReads(messages) {
  const seen = new Map()
  const projected = messages.slice()
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'toolResult' || !['inspect_document','load_document_skill'].includes(message.toolName) || message.isError) continue
    if (message.content?.length !== 1 || message.content[0].type !== 'text') continue
    const value = message.content[0].text
    let data
    try { data = JSON.parse(value) } catch { continue }
    const skill=message.toolName==='load_document_skill'
    if (!data || (skill ? typeof data.name!=='string' || typeof data.content!=='string' : !Number.isInteger(data.revision) || !data.hash)) continue
    const { evidenceId, ...snapshot } = data
    const key = createHash('sha256').update(JSON.stringify([message.toolName,snapshot])).digest('hex')
    if (!seen.has(key)) { seen.set(key, message.toolCallId); continue }
    projected[i] = { ...message, content: [{ type: 'text', text: JSON.stringify({
      revision: data.revision, hash: data.hash, evidenceId, ...(skill && {name:data.name}), identicalReadAvailableAt: seen.get(key),
      note: '完全相同的成功读取结果见后续指定 toolCallId；此处仅去重，不表示文档或任务已完成。',
    }) }] }
  }
  return projected
}

// Bound model-facing read history, never the persisted session or write receipts.
export async function budgetDocumentContext(messages,{budgetBytes=180000}={}) {
  const projected=await deduplicateDocumentReads(messages)
  const size=value=>Buffer.byteLength(JSON.stringify(value),'utf8')
  let remaining=budgetBytes,keptLatest=false
  for(let i=projected.length-1;i>=0;i--){
    const m=projected[i]
    if(m.role!=='toolResult'||!documentReads.has(m.toolName)||m.isError||m.content?.length!==1||m.content[0].type!=='text')continue
    let data;try{data=JSON.parse(m.content[0].text)}catch{continue}
    if(!data||typeof data!=='object'||Array.isArray(data))continue
    // details is SDK metadata, not additional document evidence.
    projected[i]={...m,details:undefined}
    const bytes=size(projected[i])
    if(!keptLatest||bytes<=remaining){keptLatest=true;remaining=Math.max(0,remaining-bytes);continue}
    const {revision,hash,view,tableIndex,pagination,evidenceId,identicalReadAvailableAt,reportId,offset,nextOffset,index,requestCount,audit}=data
    const compact={revision,hash,view,tableIndex,pagination,evidenceId,identicalReadAvailableAt,reportId,offset,nextOffset,index,requestCount,
      audit:audit&&{checked:audit.checked,passed:audit.passed,planTargetsVerified:audit.planTargetsVerified,reason:audit.reason,failedTargets:audit.failedTargets?.slice(0,8)},
      ...(m.toolName==='load_document_skill' && {name:data.name}),
      toolFailures:data.toolFailures?.slice(-3).map(({toolCallId,reason})=>({toolCallId,reason:reason?.slice(0,300)})),
      omittedForContextBudget:true,note:'旧结果正文已从模型上下文移除；原会话保留。可按保留的定位信息重读；修改前先核对当前版本。'}
    projected[i]={...m,details:undefined,content:[{type:'text',text:JSON.stringify(compact)}]}
  }
  return projected
}

export function inspectModelPayload(payload) {
  const requestBytes=Buffer.byteLength(JSON.stringify(payload),'utf8')
  const stats={requestBytes,messageCount:payload.messages?.length||0,toolCount:payload.tools?.length||0}
  // Byte bound is intentionally not presented as an exact token estimate.
  if(requestBytes>600000)throw new Error(`模型请求超过本地上下文预算（${requestBytes} 字节）；已停止发送，已保存修改保留。请开启新对话或缩小本轮范围。`)
  return stats
}
