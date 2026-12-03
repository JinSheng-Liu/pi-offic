export interface StudioUser {
  id: string
  email: string
  role: 'member' | 'admin'
  balance: number
  used_tokens: number
  usage_pending?: boolean
  created_at: string
  last_used_at: string | null
}

export type AccountSession = { user: StudioUser; tokensPerPoint: number }

export async function accountRequest<T>(path: string, method = 'GET', body?: object, workspaceId?: string): Promise<T> {
  const headers = new Headers()
  if (body) headers.set('content-type', 'application/json')
  if (workspaceId) headers.set('x-studio-workspace', workspaceId)
  const response = await fetch('/api/account/' + path, {
    method,
    headers,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
    ...(body && { body: JSON.stringify(body) }),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw Object.assign(new Error(payload?.error || '账户服务暂不可用'), { status: response.status })
  if (!payload) throw new Error('账户服务返回了无效响应。')
  return payload as T
}

const points = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const tokenCount = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })
export const formatPoints = (tokens: number, rate: number) => points.format(tokens / rate)
export const formatTokens = (tokens: number) => tokenCount.format(tokens)
