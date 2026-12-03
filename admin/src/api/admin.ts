export interface AdminUser {
  id: string
  email: string
  role: 'member' | 'admin'
  note: string
  balance: number
  used_tokens: number
  created_at: string
  last_used_at: string | null
}

export interface LedgerEntry {
  id: string
  kind: 'trial' | 'grant' | 'usage'
  status: 'settled' | 'unconfirmed' | 'rejected' | 'acknowledged'
  delta: number
  input_tokens: number | null
  output_tokens: number | null
  cached_tokens: number | null
  model: string | null
  note: string | null
  created_at: string
}

export type Session = { user: Pick<AdminUser, 'id' | 'role'> & { username: string }; tokensPerPoint: number }
export type Overview = { members: number; usedTokens: number; pendingUsage: number }
export type UserDetails = { user: AdminUser; entries: LedgerEntry[]; tokensPerPoint: number }

export class AdminRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function adminRequest<T>(path: string, method = 'GET', data?: object): Promise<T> {
  const response = await fetch('/api/admin/' + path, {
    method,
    cache: 'no-store',
    ...(data && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new AdminRequestError(response.status, payload?.error || '后台服务暂不可用，请稍后重试。')
  if (payload === null) throw new Error('后台服务返回了无效数据。')
  return payload as T
}
