import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { digest } from '../../document/package.ts'
import { assertTaskPlanned, authorizeDocumentOperation } from '../guards/scope.guard.ts'
import type { DocumentStoreLike, DocumentTaskState } from '../pi.types.ts'
import { resolvePolicyOperationName } from '../tools/operation-resolver.ts'
import { recordToolEvidence } from '../tools/tool-result.ts'

export interface DocxGuardExtensionOptions {
  documentId: string
  store: DocumentStoreLike
  readInspection: (bytes: Uint8Array) => Promise<Record<string, any>>
  getTask: () => DocumentTaskState | undefined
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)))
      : item,
  )
}

export function createDocxGuardExtension(options: DocxGuardExtensionOptions): ExtensionFactory {
  const { documentId, store, readInspection, getTask } = options
  const callArgsById = new Map<string, { operationName: string; args: Record<string, any> }>()

  return (pi: ExtensionAPI) => {
    pi.on('tool_call', async (event) => {
      const task = getTask()
      const input = (event.input ?? {}) as Record<string, any>
      const operationName = resolvePolicyOperationName(event.toolName, input)

      if (task?.loop?.reason) {
        return {
          block: true,
          reason: `任务已触发停滞保护（${task.loop.reason}），停止继续调用工具。`,
          terminate: true,
        }
      }

      try {
        assertTaskPlanned(task, operationName, input)
      } catch (error: any) {
        return { block: true, reason: error.message }
      }

      const failureKey = task ? digest(stableJson([task.currentRevision, operationName, input])) : undefined
      const cachedFailure = failureKey ? task?.failedCalls.get(failureKey) : undefined
      if (cachedFailure && task) {
        task.metrics.repeatedFailures++
        return { block: true, reason: cachedFailure.message }
      }

      try {
        if (operationName !== 'read_skill') {
          const authorizedArgs = await authorizeDocumentOperation({
            store,
            documentId,
            task,
            readInspection,
            operationName,
            args: input,
          })
          Object.assign(input, authorizedArgs)
        }
        callArgsById.set(event.toolCallId, { operationName, args: { ...input } })
        return undefined
      } catch (error: any) {
        if (failureKey && task && [400, 409, 422].includes(error?.status) && task.failedCalls.size < 120) {
          task.failedCalls.set(failureKey, { message: error.message, status: error.status })
        }
        return { block: true, reason: error?.message || '该文档操作未通过安全校验。' }
      }
    })

    pi.on('tool_result', (event) => {
      const task = getTask()
      const callRecord = callArgsById.get(event.toolCallId)
      callArgsById.delete(event.toolCallId)

      if (!task) return undefined

      const details = (event.details ?? undefined) as Record<string, any> | undefined
      const actionName = callRecord?.operationName ?? event.toolName
      let nextValue = details

      if (!task.template && !event.isError && details) {
        const revision = details.revision ?? details.currentRevision
        if (Number.isInteger(revision)) {
          nextValue = recordToolEvidence(
            task,
            actionName,
            callRecord?.args ?? {},
            event.toolCallId,
            revision,
            details,
            details.auditSteps,
          )
        }
      }

      const currentOutput = {
        content: (event.content as Array<{ type: 'text'; text: string }>) || [],
        details: nextValue ?? {},
        isError: event.isError,
      }
      if (nextValue && nextValue !== details) {
        currentOutput.content = [{ type: 'text', text: JSON.stringify(nextValue) }]
      }

      const projected = task.pages.project(currentOutput, actionName)
      return {
        content: projected.content,
        details: projected.details,
        isError: projected.isError,
      }
    })
  }
}
