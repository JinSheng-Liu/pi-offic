import { createHash } from 'node:crypto'
import type { DocumentTaskState } from '../pi.types.ts'
import { readCallIdentity } from '../task-read-cache.ts'

const READ_OPERATIONS = new Set([
  'read_document',
  'read_context',
  'verify_document',
  'inspect_document',
  'analyze_formatting',
  'audit_numbering',
  'audit_reference_front_matter',
  'validate_document',
  'verify_formatting',
  'read_task_request',
  'read_task_report',
])

const CLOSED_STATES = new Set(['addressed', 'notApplicable', 'blocked', 'needsDecision'])

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
      : item,
  )
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function createDocumentLoopGuard(options: { maxTurns?: number; maxStalled?: number } = {}) {
  const maxTurns = options.maxTurns ?? 160
  const maxStalled = options.maxStalled ?? 4
  const seenKeys = new Set<string>()
  let turns = 0
  let stalledCount = 0
  let stopReason: string | undefined

  return {
    get reason(): string | undefined {
      return stopReason
    },
    get turns(): number {
      return turns
    },
    finish(
      turn: { message: Record<string, any>; toolResults: Array<Record<string, any>> },
      task: DocumentTaskState,
    ): { action: 'end' } | undefined {
      const { message, toolResults } = turn
      turns++

      if (['error', 'aborted'].includes(message.stopReason)) return undefined
      if (turns >= maxTurns) {
        stopReason = 'agent-turn-limit'
        return { action: 'end' }
      }
      if (!toolResults.length) return undefined

      let progressed = false
      const recordProgress = (key: string) => {
        if (seenKeys.has(key)) return
        seenKeys.add(key)
        progressed = true
      }

      const revision = task.currentRevision
      for (const item of task.checklist.items) {
        if (item.host && CLOSED_STATES.has(item.state) && item.revision === revision) {
          recordProgress(`settled:${item.id}:${item.state}`)
        }
      }
      for (const key of task.verifiedProgress?.(revision) ?? []) {
        recordProgress(`format:${key}`)
      }

      const recordReadProgress = (
        operationName: string,
        args: Record<string, any> | undefined,
        details: Record<string, any> | undefined,
      ) => {
        if (!READ_OPERATIONS.has(operationName) || details?.identicalReadAvailableAt) return
        if (operationName === 'verify_formatting' || operationName === 'verify_document') {
          recordProgress(`format-read:${task.currentHash ?? revision}`)
          return
        }
        const isStaticRead =
          operationName === 'read_task_report' ||
          operationName === 'read_context' ||
          (operationName === 'read_task_request' && args?.index !== undefined)
        const identity =
          operationName === 'inspect_document' || operationName === 'read_document'
            ? readCallIdentity(operationName, args, details)
            : sha256(canonicalJson(args ?? {}))
        if (identity) {
          recordProgress(`${isStaticRead ? 'task' : task.currentHash ?? revision}:${operationName}:${identity}`)
        }
      }

      const callsById = new Map<string, Record<string, any>>(
        (message.content || [])
          .filter((part: Record<string, any>) => part.type === 'toolCall')
          .map((call: Record<string, any>) => [call.id, call]),
      )

      for (const result of toolResults) {
        const call = callsById.get(result.toolCallId)
        if (!call || result.isError) continue
        const wrappedRequest = call.arguments?.request
        const operationName = wrappedRequest?.operation ?? call.name
        const operationArgs = wrappedRequest?.input ?? call.arguments
        recordReadProgress(operationName, operationArgs, result.details)
      }

      stalledCount = progressed ? 0 : stalledCount + 1
      stopReason = stalledCount >= maxStalled ? 'agent-no-progress' : undefined
      if (stopReason) return { action: 'end' }
      return undefined
    },
  }
}
