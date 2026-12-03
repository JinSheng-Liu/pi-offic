import type { ChatLine } from '../types'

export function applyReplyTextEvent(reply: ChatLine, event: string, payload: { delta?: string }) {
  // 工具调用前的公开说明独立展示，后续答复另起一段。
  if (event === 'reply_checkpoint' && reply.text.trim()) {
    (reply.updates ??= []).push(reply.text.trim())
    reply.text = ''
  }
  if (event === 'text' && payload.delta) {
    reply.text += payload.delta
    reply.status = '正在生成回复'
  }
}

type ActivityPayload = {
  id?: string
  index?: number
  name?: string
  label?: string
  skill?: string
  section?: string
  state?: string
  summary?: string
  input?: string
  output?: string
}

export function applyAgentActivity(
  reply: ChatLine, event: string, payload: ActivityPayload,
) {
  const activities = (reply.activities ??= [])
  if (event === 'reasoning_status') {
    const activity = activities.find(item => item.kind === 'reasoning' && item.contentIndex === payload.index && item.state === 'running')
    if (payload.state === 'running' && !activity) {
      activities.push({ id: 'reasoning-' + activities.length, kind: 'reasoning', contentIndex: payload.index, label: '模型推理', state: 'running' })
    }
    if (payload.state === 'complete' && activity) activity.state = 'complete'
    return
  }

  if (event !== 'tool' || !payload.id || !payload.name) return
  const id = 'tool-' + payload.id
  const activity = activities.find(item => item.id === id)
  const state = payload.state
  if (state !== 'running' && state !== 'complete' && state !== 'error') return

  if (activity) {
    activity.state = state
    if (payload.summary) activity.detail = payload.summary
    if (payload.output) activity.output = payload.output
  } else {
    const kind = payload.name === 'load_document_skill' ? 'skill' : 'tool'
    const tag = kind === 'skill' ? payload.skill || payload.name : payload.name
    activities.push({ id, kind, label: payload.label || payload.name, tag, detail: payload.section ?? payload.summary, state,
      input: payload.input, output: payload.output })
  }
}
