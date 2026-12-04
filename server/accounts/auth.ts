import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { accountError } from './store-shared.ts'

const derive = promisify(scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>
const cookie = 'studio_account'
const lifetime = 30 * 24 * 60 * 60
const tokenPattern = /^[a-f0-9]{64}$/u
const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const dummy = `${'0'.repeat(32)}:${'0'.repeat(128)}`

export function credentials(body: any, registering = false): { email: string; password: string } {
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  const password = body?.password
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) throw accountError('请输入有效的邮箱')
  if (typeof password !== 'string' || password.length < (registering ? 12 : 1) || password.length > 128) {
    throw accountError(registering ? '密码长度须为 12–128 个字符' : '请输入密码')
  }
  return { email, password }
}

export async function passwordHash(password: string, salt = randomBytes(16).toString('hex')): Promise<string> {
  const key = await derive(password, salt, 64)
  return `${salt}:${key.toString('hex')}`
}

export async function matchesPassword(password: string, stored?: string | null): Promise<boolean> {
  const hash = stored ?? dummy
  const derived = await passwordHash(password, hash.split(':')[0])
  return timingSafeEqual(Buffer.from(derived), Buffer.from(hash)) && Boolean(stored)
}

export function sessionToken(req: IncomingMessage, name = cookie): string | undefined {
  const header = String(req.headers.cookie ?? '')
  const token = header
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1)
  return tokenPattern.test(token ?? '') ? token : undefined
}

export type SessionStoreLike = {
  createSession: (digest: string, userId: string, expires: number) => Promise<unknown>
  sessionUser: (digest: string) => Promise<any>
  deleteSession: (digest: string) => Promise<unknown>
}

export function auth(store: SessionStoreLike, secure: boolean | undefined, admin = false) {
  const name = admin ? 'studio_admin' : cookie
  const path = admin ? '/api/admin' : '/'
  const maxAge = admin ? 12 * 60 * 60 : lifetime
  const sessionDigest = (token: string) => digest(admin ? 'admin:' + token : token)
  const setCookie = (res: ServerResponse, token: string, age: number) =>
    res.setHeader(
      'set-cookie',
      `${name}=${token}; Path=${path}; Max-Age=${age}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`,
    )

  return {
    async login(req: IncomingMessage, res: ServerResponse, id: string) {
      const old = sessionToken(req, name)
      if (old) await store.deleteSession(sessionDigest(old))
      const token = randomBytes(32).toString('hex')
      await store.createSession(sessionDigest(token), id, Date.now() + maxAge * 1000)
      setCookie(res, token, maxAge)
    },
    async logout(req: IncomingMessage, res: ServerResponse) {
      const token = sessionToken(req, name)
      if (token) await store.deleteSession(sessionDigest(token))
      setCookie(res, '', 0)
    },
    async user(req: IncomingMessage) {
      const token = sessionToken(req, name)
      const user = token ? await store.sessionUser(sessionDigest(token)) : undefined
      if (!user) throw accountError('请先登录', 401)
      if (admin && user.role !== 'admin') throw accountError('需要管理员权限', 403)
      return user
    },
  }
}
