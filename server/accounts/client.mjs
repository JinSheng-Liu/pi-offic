import { sessionToken } from './auth.mjs'
import { modelPath } from './model-gateway.mjs'
import { readAccountBody } from './service.mjs'

const accountCookie = req => {
  const token = sessionToken(req)
  return token ? `studio_account=${token}` : ''
}

export function createAccountClient(address) {
  if (!address) return undefined
  const url = new URL(address)
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('ACCOUNT_SERVICE_URL 须为 HTTPS 账户服务地址，本地调试可用 HTTP')
  }
  const upstreamFetch = (path, options) => fetch(url.origin + path, { ...options, redirect: 'error' })
  const authenticated = new WeakMap()
  function authenticate(req) {
    let pending = authenticated.get(req)
    if (!pending) {
      pending = readSession(req)
      authenticated.set(req, pending)
    }
    return pending
  }

  async function readSession(req) {
    const cookie = accountCookie(req)
    if (!cookie) throw Object.assign(new Error('请先登录'), { status: 401 })
    let response
    try {
      response = await upstreamFetch('/api/account/me', { headers: { cookie }, signal: AbortSignal.timeout(10_000) })
    } catch {
      throw Object.assign(new Error('暂时无法验证账户，请稍后重试'), { status: 503 })
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) throw Object.assign(new Error(data?.error || '账户服务暂不可用'), { status: response.status })
    if (typeof data?.user?.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(data.user.id)) {
      throw Object.assign(new Error('账户服务未返回有效用户身份'), { status: 502 })
    }
    return data
  }
  let pendingModelSettings
  return {
    adminUrl: new URL('/admin/', url).href,
    authenticate,
    async proxy(req, res) {
      const path = new URL(req.url, 'http://localhost')
      const method = req.method
      const headers = { cookie: accountCookie(req) }
      if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
      const body = ['GET', 'HEAD'].includes(method) ? undefined : await readAccountBody(req)
      const response = await upstreamFetch(path.pathname + path.search, { method, headers, body, signal: AbortSignal.timeout(10_000) })
      const cookies = response.headers.getSetCookie()
      if (cookies.length) res.setHeader('set-cookie', cookies.map(cookie => cookie.replace(/;\s*Secure(?=;|$)/iu, '')))
      res.writeHead(response.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(await response.text())
    },
    modelSettings() {
      return pendingModelSettings ??= upstreamFetch('/api/account/model', { signal: AbortSignal.timeout(1500) })
        .then(response => {
          if (!response.ok) throw new Error('无法读取账户服务的模型配置')
          return response.json()
        })
        .finally(() => { pendingModelSettings = undefined })
    },
    async requireUser(req) {
      const data = await authenticate(req)
      if (data.user.usage_pending) throw Object.assign(new Error('上次用量待确认，请联系管理员处理'), { status: 409, code: 'ACCOUNT_USAGE_PENDING' })
      if (data.user.balance <= 0) throw Object.assign(new Error('积分不足，请联系管理员加积分'), { status: 402 })
      if (typeof data.model !== 'string' || !data.model) throw Object.assign(new Error('账户服务未返回模型设置'), { status: 502 })
      return data.model
    },
    modelFetch(req, onAccountError) {
      const cookie = accountCookie(req)
      return async (_input, init) => {
        const response = await upstreamFetch(modelPath, {
          method: 'POST', body: init?.body, signal: init?.signal,
          headers: { cookie, 'content-type': 'application/json' },
        })
        if (onAccountError && [401, 402, 409].includes(response.status)) {
          const payload = await response.clone().json().catch(() => ({}))
          onAccountError(Object.assign(new Error(payload.error || '暂时无法使用模型'), { status: response.status }))
        }
        return response
      }
    },
  }
}
