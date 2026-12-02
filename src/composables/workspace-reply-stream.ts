import type { ChatLine } from '../types'

export function applyReplyTextEvent(reply: ChatLine, event: string, payload: { delta?: string }) {
  if (event === 'reply_reset') {
    reply.text = ''
    reply.status = '正在处理剩余项'
  }
  if (event === 'text' && payload.delta) {
    reply.text += payload.delta
    reply.status = '正在生成回复'
  }
}
