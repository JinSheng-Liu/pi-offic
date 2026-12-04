import type { ServerResponse } from 'node:http'
import { accountError } from './store-shared.ts'

export const modelPath = '/v1/chat/completions'
export const modelBodyLimit = 1024 * 1024
const maxResponseBytes = 4 * 1024 * 1024

export type UsageRecord = {
  input: number
  output: number
  cached: number | null
}

function readUsage(raw: any): UsageRecord | undefined {
  if (!raw) return undefined
  const { prompt_tokens: input, completion_tokens: output } = raw
  if (![input, output].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000)) {
    return undefined
  }
  const cached = raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens
  return { input, output, cached: Number.isSafeInteger(cached) && cached >= 0 && cached <= input ? cached : null }
}

async function forwardStream(
  response: Response,
  res: ServerResponse,
  consume: (payload: any) => Promise<void>,
): Promise<void> {
  if (!response.body) return
  const decoder = new TextDecoder()
  let pending = ''
  let size = 0
  for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > maxResponseBytes) throw new Error('模型响应过大')
    pending += decoder.decode(chunk, { stream: true })
    for (let end; (end = pending.indexOf('\n')) >= 0; ) {
      const line = pending.slice(0, end)
      pending = pending.slice(end + 1)
      if (line.startsWith('data:') && line.slice(5).trim() !== '[DONE]') {
        let payload: any
        try {
          payload = JSON.parse(line.slice(5))
        } catch {
          continue
        }
        await consume(payload)
      }
    }
    if (!res.destroyed && !res.write(chunk)) {
      await new Promise<void>((resolve) => {
        const done = () => {
          res.off('drain', done)
          res.off('close', done)
          resolve()
        }
        res.once('drain', done)
        res.once('close', done)
        if (res.destroyed) done()
      })
    }
  }
}

export function createModelGateway({
  store,
  apiKey,
  baseUrl,
  model,
  fetcher = fetch,
}: {
  store: any
  apiKey: string
  baseUrl: string
  model: string
  fetcher?: typeof fetch
}) {
  const running = new Set<string>()
  const endpoint = baseUrl.replace(/\/+$/u, '') + '/chat/completions'

  async function gateway(res: ServerResponse, user: { id: string }, body: Record<string, any>): Promise<void> {
    if (!apiKey) throw accountError('管理员尚未配置内置模型', 503)
    if (!Array.isArray(body?.messages) || !body.messages.length || body.stream !== true) {
      throw accountError('仅支持流式对话请求')
    }
    if (running.has(user.id)) throw accountError('该账号已有模型请求在执行', 409)
    if (running.size >= 8) throw accountError('模型服务繁忙，请稍后重试', 503)
    running.add(user.id)
    let request: string | undefined
    let usage: UsageRecord | undefined
    let status = 'unconfirmed'
    let settled = false
    try {
      request = await store.beginUsage(user.id, model)
      // 仅透传本地 Pi Chat Completions 适配器所需的请求参数
      const payload = Object.fromEntries(
        ['messages', 'tools', 'tool_choice', 'parallel_tool_calls', 'temperature', 'reasoning_effort']
          .filter((key) => Object.hasOwn(body, key))
          .map((key) => [key, body[key]]),
      )
      const requested = body.max_completion_tokens ?? body.max_tokens
      const maxTokens = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 4096) : 4096
      const limitField =
        Object.hasOwn(body, 'max_tokens') && !Object.hasOwn(body, 'max_completion_tokens')
          ? 'max_tokens'
          : 'max_completion_tokens'
      const upstream = await fetcher(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          model,
          [limitField]: maxTokens,
          stream: true,
          stream_options: { include_usage: true },
        }),
      })
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel()
        if (upstream.status >= 400 && upstream.status < 500 && ![408, 429].includes(upstream.status)) {
          status = 'rejected'
        }
        throw accountError('模型服务暂不可用，请联系管理员', 502)
      }
      if (!upstream.headers.get('content-type')?.includes('text/event-stream')) {
        await upstream.body.cancel()
        throw accountError('模型未返回预期的流式响应', 502)
      }
      if (!res.destroyed) {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
          'x-accel-buffering': 'no',
        })
      }
      // 即使客户端断开连接，仍继续消费并结算上游请求的真实用量
      await forwardStream(upstream, res, async (chunk) => {
        if (settled) return
        usage = readUsage(chunk?.usage) ?? usage
        if (!usage) return
        await store.settleUsage(request, user.id, 'settled', usage)
        settled = true
      })
    } finally {
      try {
        if (request && !settled) await store.settleUsage(request, user.id, usage ? 'settled' : status, usage)
      } finally {
        running.delete(user.id)
      }
    }
    if (!res.destroyed) res.end()
  }

  gateway.acknowledge = async (id: string, request: string, actor: string) => {
    if (running.has(id)) throw accountError('该账号正在结算，请稍后重试', 409)
    await store.acknowledgeUsage(id, request, actor)
  }

  return gateway
}
