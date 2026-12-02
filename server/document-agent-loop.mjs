import { createHash } from 'node:crypto'
import {readIdentity} from './document/tasks/task-reads.mjs'

// Keep no tool output or document text. IDs change on retries; the meaning of a call does not.
const canonicalArgs = value => JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
const fingerprint = value => createHash('sha256').update(value).digest('hex')
const readTools = new Set(['inspect_document','analyze_formatting','audit_numbering','audit_reference_front_matter',
  'validate_document','verify_formatting','read_task_request','read_task_report','load_document_skill'])
const staticReads = new Set(['read_task_report','load_document_skill'])
const closed = new Set(['addressed','notApplicable','blocked','needsDecision'])

export function createDocumentLoopGuard({ maxTurns = 160, maxStalled = 4 } = {}) {
  const seen = new Set()
  let turns = 0, stalled = 0, reason
  return {
    get reason() { return reason },
    get turns() { return turns },
    finish({ message, toolResults }, task) {
      turns++
      if (['error','aborted'].includes(message.stopReason)) return
      if (turns >= maxTurns) {
        reason = 'agent-turn-limit'
        return {action:'end'}
      }
      if (!toolResults.length) return
      let progressed = false
      const record = key => {
        if (seen.has(key)) return
        seen.add(key)
        progressed = true
      }
      const revision = task.currentRevision
      for (const item of task.checklist.items) {
        if (item.host && closed.has(item.state) && item.revision === revision) record(`settled:${item.id}:${item.state}`)
      }
      for (const key of task.verifiedProgress?.(revision) ?? []) record(`format:${key}`)
      const recordRead = (name,args,details) => {
        if (!readTools.has(name) || details?.identicalReadAvailableAt) return
        if (name==='verify_formatting') {
          // The proof is keyed to real coverage, not a new ordering/subset of IDs.
          record(`format-read:${task.currentHash??revision}`)
          return
        }
        const staticRead = staticReads.has(name) || name==='read_task_request' && args?.index!==undefined
        const identity=name==='inspect_document'?readIdentity(name,args,details):fingerprint(canonicalArgs(args??{}))
        if(identity)record(`${staticRead?'task':task.currentHash??revision}:${name}:${identity}`)
      }
      const calls = new Map(message.content.filter(part => part.type === 'toolCall').map(call => [call.id,call]))
      for (const result of toolResults) {
        const call = calls.get(result.toolCallId)
        if (!call || result.isError) continue
        if (call.name==='codemode') {
          for (const nested of result.details?.calls??[]) {
            if (nested.status!=='ok' || !readTools.has(nested.name)) continue
            let args
            try { args=JSON.parse(nested.args) } catch { continue }
            recordRead(nested.name,args)
          }
        } else if (readTools.has(call.name)) {
          recordRead(call.name,call.arguments,result.details)

        }
      }
      stalled = progressed ? 0 : stalled + 1
      reason = stalled >= maxStalled ? 'agent-no-progress' : undefined
      if (reason) return {action:'end'}
    },
  }
}
