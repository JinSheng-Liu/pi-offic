import type { AgentSession, AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { toolInputPreview, toolOutputPreview } from './tool-preview.ts'

export interface SseBridgeCallbacks {
  onTextDelta: (delta: string) => void
  onToolStart: (payload: { id: string; name: string; input?: string }) => void
  onToolEnd: (payload: { id: string; name: string; state: 'done' | 'error'; output?: string }) => void
  onSettled?: () => void
  onRawEvent?: (event: AgentSessionEvent) => void
}

export function bindSessionSseBridge(
  session: AgentSession,
  callbacks: SseBridgeCallbacks,
): () => void {
  return session.subscribe((event) => {
    callbacks.onRawEvent?.(event)

    switch (event.type) {
      case 'message_update': {
        const assistantEvent = event.assistantMessageEvent
        if (assistantEvent?.type === 'text_delta' && assistantEvent.delta) {
          callbacks.onTextDelta(assistantEvent.delta)
        }
        break
      }

      case 'tool_execution_start': {
        callbacks.onToolStart({
          id: event.toolCallId,
          name: event.toolName,
          input: toolInputPreview(event.args),
        })
        break
      }

      case 'tool_execution_end': {
        callbacks.onToolEnd({
          id: event.toolCallId,
          name: event.toolName,
          state: event.isError ? 'error' : 'done',
          output: toolOutputPreview(event),
        })
        break
      }

      case 'agent_settled': {
        callbacks.onSettled?.()
        break
      }
    }
  })
}
