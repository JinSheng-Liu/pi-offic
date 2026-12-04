import type { IncomingMessage, ServerResponse } from 'node:http'
import { auth, credentials, matchesPassword, passwordHash } from './auth.ts'
import { createModelGateway, modelBodyLimit, modelPath } from './model-gateway.ts'
import { accountError } from './store-shared.ts'

export async function readAccountBody(req: IncomingMessage, limit = 16_384): Promise<Buffer> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) {
      req.resume()
      throw accountError('请求内容过大', 413)
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage, limit?: number): Promise<any> {
  if (!/^application\/json(?:;|$)/iu.test(req.headers['content-type'] ?? '')) throw accountError('需要 JSON 请求', 415)
  const raw = await readAccountBody(req, limit)
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw accountError('无效的 JSON 请求')
  }
}

function noteText(value: unknown): string {
  if (typeof value !== 'string' || value.length > 300) throw accountError('备注最多 300 字')
  return value.trim()
}

function pageOffset(url: URL): number {
  const page = Number(url.searchParams.get('page') ?? 1)
  if (!Number.isSafeInteger(page) || page < 1 || page > 1_000_000) throw accountError('页号无效')
  return (page - 1) * 30
}

function rateLimit() {
  const attempts = new Map<string, { minute: number; count: number }>()
  return (key: string, limit: number) => {
    const minute = Math.floor(Date.now() / 60_000)
    for (const [id, entry] of attempts) if (entry.minute !== minute) attempts.delete(id)
    const entry = attempts.get(key) ?? { minute, count: 0 }
    if (entry.count >= limit) throw accountError('操作过于频繁，请稍后再试', 429)
    entry.count++
    attempts.set(key, entry)
  }
}

export type AccountServiceOptions = {
  store?: any
  mysqlUrl?: string
  mysqlCaFile?: string
  adminEmail?: string
  adminPassword?: string
  publicOrigin?: string
  tokensPerPoint?: number
  trialTokens?: number
  allowShortAdminPassword?: boolean
  apiKey?: string
  baseUrl?: string
  model?: string
  fetcher?: typeof fetch
}

export async function createAccountService({
  store: suppliedStore,
  mysqlUrl,
  mysqlCaFile,
  adminEmail,
  adminPassword,
  publicOrigin,
  tokensPerPoint = 10_000,
  trialTokens = 0,
  allowShortAdminPassword = false,
  apiKey = '',
  baseUrl = 'https://api.openai.com/v1',
  model = 'gpt-4.1-mini',
  fetcher,
}: AccountServiceOptions) {
  if (
    !Number.isSafeInteger(tokensPerPoint) ||
    tokensPerPoint < 1 ||
    tokensPerPoint > 1_000_000 ||
    !Number.isSafeInteger(trialTokens) ||
    trialTokens < 0 ||
    trialTokens > 1_000_000
  ) {
    throw new Error('积分配置无效')
  }
  const store = suppliedStore ?? (await (await import('./mysql-store.ts')).openMySqlAccounts(mysqlUrl!, mysqlCaFile))
  try {
    if (!adminEmail) throw new Error('请配置管理员邮箱')
    adminEmail = adminEmail.trim().toLowerCase()
    const saved = await store.byEmail(adminEmail)
    if (saved?.role !== 'admin' && saved) throw new Error('管理员邮箱已被普通用户注册')
    if (adminPassword !== undefined || !saved) {
      const shortAllowed = allowShortAdminPassword && /^http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+$/u.test(publicOrigin ?? '')
      credentials({ email: adminEmail, password: adminPassword }, !shortAllowed)
      if (!saved) await store.createUser(adminEmail, await passwordHash(adminPassword!), 'admin')
      else if (!(await matchesPassword(adminPassword!, saved.password))) {
        await store.updateAdminPassword(saved.id, await passwordHash(adminPassword!))
      }
    }
  } catch (error) {
    await store.close()
    throw error
  }

  const secure = publicOrigin?.startsWith('https:')
  const sessions = auth(store, secure)
  const adminSessions = auth(store, secure, true)
  const gateway = createModelGateway({ store, apiKey, baseUrl, model, fetcher })
  const throttle = rateLimit()
  const account = async (user: Record<string, any>) => {
    const { note: _note, ...visible } = user
    return { ...visible, usage_pending: await store.hasUnconfirmedUsage(user.id) }
  }
  const adminAccount = async (user: Record<string, any>) => ({ ...(await account(user)), username: 'admin' })

  async function handle(req: IncomingMessage, res: ServerResponse) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const { pathname } = url
      const expectedOrigin = publicOrigin ?? `http://${req.headers.host}`
      if (req.headers.origin && req.headers.origin !== expectedOrigin) {
        throw accountError('请求来源不受信任', 403)
      }
      if (req.method === 'POST' && pathname === modelPath) {
        const user = await sessions.user(req)
        await gateway(res, user, await readJson(req, modelBodyLimit))
        return
      }
      const key = `${req.method} ${pathname}`
      if (key === 'GET /api/account/model') return send(res, 200, { model, configured: Boolean(apiKey) })
      if (key === 'GET /api/account/me') {
        return send(res, 200, { user: await account(await sessions.user(req)), tokensPerPoint, model })
      }
      if (key === 'GET /api/admin/me') {
        return send(res, 200, { user: await adminAccount(await adminSessions.user(req)), tokensPerPoint })
      }
      if (key === 'POST /api/account/feedback') {
        const user = await sessions.user(req)
        throttle('feedback:' + user.id, 5)
        const body = await readJson(req)
        const message = typeof body?.message === 'string' ? body.message.trim() : ''
        if (!message || message.length > 2000) throw accountError('请输入反馈内容，最多 2,000 字。')
        await store.addFeedback(user.id, message)
        return send(res, 201, { ok: true })
      }
      if (key === 'GET /api/admin/feedback') {
        await adminSessions.user(req)
        const entries = await store.listFeedback(pageOffset(url))
        return send(res, 200, { entries: entries.slice(0, 30), hasNext: entries.length > 30 })
      }
      if (key === 'POST /api/account/logout' || key === 'POST /api/admin/logout') {
        const logoutSessions = pathname.startsWith('/api/admin/') ? adminSessions : sessions
        await logoutSessions.logout(req, res)
        return send(res, 200, { ok: true })
      }
      if (key === 'POST /api/admin/login') {
        throttle('admin-login', 10)
        const { username, password } = (await readJson(req)) ?? {}
        const saved = username === 'admin' ? await store.byEmail(adminEmail) : undefined
        if (
          typeof password !== 'string' ||
          !password.length ||
          password.length > 128 ||
          !(await matchesPassword(password, saved?.password)) ||
          saved?.role !== 'admin'
        ) {
          throw accountError('账号或密码有误', 401)
        }
        await adminSessions.login(req, res, saved.id)
        return send(res, 200, { user: await adminAccount(await store.user(saved.id)), tokensPerPoint })
      }
      if (['POST /api/account/register', 'POST /api/account/login'].includes(key)) {
        const registering = pathname.endsWith('/register')
        throttle(registering ? 'registration' : 'login', registering ? 30 : 120)
        const { email, password } = credentials(await readJson(req), registering)
        throttle(`${pathname}:${email}`, 10)
        let user: Record<string, any>
        if (registering) {
          if (email === adminEmail) throw accountError('该邮箱不可注册', 409)
          user = await store.createUser(email, await passwordHash(password), 'member', trialTokens)
        } else {
          const saved = await store.byEmail(email)
          if (!(await matchesPassword(password, saved?.password))) throw accountError('邮箱或密码有误', 401)
          user = await store.user(saved.id)
        }
        await sessions.login(req, res, user.id)
        return send(res, registering ? 201 : 200, { user: await account(user), tokensPerPoint })
      }
      if (key === 'GET /api/admin/overview') {
        await adminSessions.user(req)
        return send(res, 200, await store.overview())
      }
      if (key === 'GET /api/admin/users') {
        await adminSessions.user(req)
        const query = (url.searchParams.get('q') ?? '').trim().slice(0, 254)
        return send(res, 200, { ...(await store.list(query, pageOffset(url))), tokensPerPoint })
      }
      const match = /^\/api\/admin\/users\/([a-f0-9-]{36})(?:\/(ledger|grant|note|acknowledge))?\/?$/iu.exec(pathname)
      if (match) {
        const admin = await adminSessions.user(req)
        const [, id, action] = match
        const user = await store.user(id)
        if (!user) throw accountError('用户不存在', 404)
        if (!action && req.method === 'GET') {
          return send(res, 200, { user, entries: await store.ledger(id), tokensPerPoint })
        }
        if (action === 'ledger' && req.method === 'GET') return send(res, 200, { entries: await store.ledger(id) })
        if (action === 'acknowledge' && req.method === 'POST') {
          const body = await readJson(req)
          if (typeof body?.requestId !== 'string' || !/^[a-f0-9-]{36}$/u.test(body.requestId)) {
            throw accountError('用量记录 ID 无效')
          }
          await gateway.acknowledge(id, body.requestId, admin.id)
          return send(res, 200, { entries: await store.ledger(id) })
        }
        if (action === 'note' && req.method === 'PUT') {
          const body = await readJson(req)
          await store.annotate(id, noteText(body?.note))
          return send(res, 200, { user: await store.user(id) })
        }
        if (action === 'grant' && req.method === 'POST') {
          const body = await readJson(req)
          const exact = typeof body?.points === 'number' ? body.points * tokensPerPoint : 0
          const tokens = Math.round(exact)
          if (tokens < 1 || tokens > 1_000_000_000 || !Number.isFinite(exact) || Math.abs(exact - tokens) > 0.000_1) {
            throw accountError('积分必须为正数，并能换算为整数 Token')
          }
          return send(res, 200, { user: await store.grant(id, tokens, noteText(body.note ?? ''), admin.id) })
        }
      }
      send(res, 404, { error: '接口不存在' })
    } catch (error: any) {
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      send(res, error?.status ?? 500, { error: error?.status ? error.message : '账户服务暂不可用' })
      if (!error?.status) console.error('Account service error:', error?.name, error?.code ?? '')
    }
  }

  return { handle, close: store.close }
}
