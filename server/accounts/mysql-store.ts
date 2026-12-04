import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import mysql from 'mysql2/promise'
import type { Pool, PoolConnection } from 'mysql2/promise'
import type { UsageRecord } from './model-gateway.ts'
import { accountError, overviewSql } from './store-shared.ts'

const userFields = 'id, email, role, note, created_at, last_used_at, balance, used_tokens'
const ledgerFields = 'id, kind, status, delta, input_tokens, output_tokens, cached_tokens, model, note, created_at'
const now = () => new Date().toISOString()

type Queryable = Pick<Pool, 'execute'> | Pick<PoolConnection, 'execute'>

export async function accountMySqlPool(address: string, caFile?: string): Promise<Pool> {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new Error('MYSQL_URL 无效')
  }
  if (
    url.protocol !== 'mysql:' ||
    !url.username ||
    !url.hostname ||
    !/^\/[a-z0-9_]+$/iu.test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new Error('MYSQL_URL 需要包含用户名、主机及数据库名')
  }
  const hostname = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase()
  const ca = caFile ? await readFile(caFile, 'utf8') : undefined
  // 在允许未认证公钥拉取前显式解析本机别名
  const host = !ca && hostname === 'localhost' ? '127.0.0.1' : hostname
  const local = ['localhost', '127.0.0.1', '::1'].includes(host)
  const secure = !local || Boolean(ca)
  if (secure && isIP(host)) throw new Error('MySQL TLS 连接须使用证书对应的主机名')
  return mysql.createPool({
    host,
    port: Number(url.port || 3306),
    database: url.pathname.slice(1),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    allowPublicKeyRetrieval: !secure,
    ssl: secure ? ({ ca, rejectUnauthorized: true, verifyIdentity: true } as any) : undefined,
    charset: 'utf8mb4',
    connectionLimit: 8,
    connectTimeout: 5000,
    queueLimit: 32,
    supportBigNumbers: true,
    bigNumberStrings: false,
  })
}

export async function prepareAccountSchema(pool: Pool): Promise<void> {
  const schema = await readFile(new URL('./mysql-schema.sql', import.meta.url), 'utf8')
  for (const sql of schema
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)) {
    await pool.query(sql)
  }
}

async function execute(db: Queryable, sql: string, args: unknown[] = []): Promise<any> {
  const [result] = await db.execute(sql, args)
  return result
}

async function first(db: Queryable, sql: string, args: unknown[] = []): Promise<any> {
  return (await execute(db, sql, args))[0]
}

export async function accountTransaction<T>(pool: Pool, action: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await pool.getConnection()
  try {
    await connection.beginTransaction()
    try {
      const result = await action(connection)
      await connection.commit()
      return result
    } catch (error) {
      try {
        await connection.rollback()
      } catch {
        connection.destroy()
      }
      throw error
    }
  } finally {
    connection.release()
  }
}

const getUser = (db: Queryable, id: string, lock = false) =>
  first(db, 'SELECT ' + userFields + ' FROM users WHERE id = ?' + (lock ? ' FOR UPDATE' : ''), [id])
const getUnconfirmed = (db: Queryable, id: string) =>
  first(db, "SELECT 1 FROM ledger WHERE user_id = ? AND status = 'unconfirmed' LIMIT 1", [id])

async function change(db: Queryable, id: string, kind: string, delta: number, note: string, actor: string | null) {
  await execute(db, 'UPDATE users SET balance = balance + ? WHERE id = ?', [delta, id])
  await execute(
    db,
    "INSERT INTO ledger (id,user_id,kind,status,delta,note,actor,created_at) VALUES (?,?,?,'settled',?,?,?,?)",
    [randomUUID(), id, kind, delta, note, actor, now()],
  )
}

export async function openMySqlAccounts(address: string, caFile?: string) {
  const pool = await accountMySqlPool(address, caFile)
  try {
    await prepareAccountSchema(pool)
  } catch (error: any) {
    await pool.end()
    throw new Error('MySQL 账户库初始化失败（' + (error?.code ?? '连接错误') + '）')
  }
  const transaction = <T>(action: (connection: PoolConnection) => Promise<T>) => accountTransaction(pool, action)
  const user = (id: string) => getUser(pool, id)

  return {
    close: () => pool.end(),
    user,
    byEmail: (email: string) => first(pool, 'SELECT id, email, password, role FROM users WHERE email = ?', [email]),
    async createUser(email: string, password: string, role: string, trialTokens = 0) {
      try {
        return await transaction(async (db) => {
          const id = randomUUID()
          await execute(db, 'INSERT INTO users (id,email,password,role,created_at) VALUES (?,?,?,?,?)', [
            id,
            email,
            password,
            role,
            now(),
          ])
          if (trialTokens) await change(db, id, 'trial', trialTokens, '注册试用', null)
          return getUser(db, id)
        })
      } catch (error: any) {
        if (error?.code === 'ER_DUP_ENTRY') throw accountError('该邮箱已注册', 409)
        throw error
      }
    },
    updateAdminPassword: (id: string, password: string) =>
      transaction(async (db) => {
        await execute(db, "UPDATE users SET password = ? WHERE id = ? AND role = 'admin'", [password, id])
        await execute(db, 'DELETE FROM sessions WHERE user_id = ?', [id])
      }),
    async createSession(digest: string, id: string, expires: number) {
      await execute(pool, 'DELETE FROM sessions WHERE expires <= ?', [Date.now()])
      await execute(pool, 'INSERT INTO sessions (digest,user_id,expires) VALUES (?,?,?)', [digest, id, expires])
    },
    async sessionUser(digest: string) {
      const session = await first(pool, 'SELECT user_id FROM sessions WHERE digest = ? AND expires > ?', [
        digest,
        Date.now(),
      ])
      return session ? user(session.user_id) : undefined
    },
    deleteSession: (digest: string) => execute(pool, 'DELETE FROM sessions WHERE digest = ?', [digest]),
    async overview() {
      const { members, usedTokens, pendingUsage } = await first(pool, overviewSql)
      return { members, usedTokens: Number(usedTokens), pendingUsage }
    },
    async list(query: string, offset: number) {
      const filter = ' FROM users WHERE INSTR(LOWER(email), LOWER(?)) > 0 OR INSTR(LOWER(note), LOWER(?)) > 0'
      const { count: total } = await first(pool, 'SELECT COUNT(*) AS count' + filter, [query, query])
      const users = await execute(
        pool,
        'SELECT ' + userFields + filter + ' ORDER BY created_at DESC,id LIMIT 30 OFFSET ?',
        [query, query, offset],
      )
      return { users, total }
    },
    ledger: (id: string) =>
      execute(pool, 'SELECT ' + ledgerFields + ' FROM ledger WHERE user_id = ? ORDER BY created_at DESC,seq DESC LIMIT 100', [
        id,
      ]),
    addFeedback: (id: string, message: string) =>
      execute(pool, 'INSERT INTO feedback (user_id,message,created_at) VALUES (?,?,?)', [id, message, now()]),
    listFeedback: (offset: number) =>
      execute(
        pool,
        `
      SELECT feedback.id, feedback.user_id, users.email, feedback.message, feedback.created_at
      FROM feedback JOIN users ON users.id = feedback.user_id
      ORDER BY feedback.id DESC LIMIT 31 OFFSET ?
    `,
        [offset],
      ),
    annotate: (id: string, note: string) => execute(pool, 'UPDATE users SET note = ? WHERE id = ?', [note, id]),
    grant: (id: string, tokens: number, note: string, actor: string) =>
      transaction(async (db) => {
        if (!(await getUser(db, id, true))) throw accountError('用户不存在', 404)
        await change(db, id, 'grant', tokens, note, actor)
        return getUser(db, id)
      }),
    hasUnconfirmedUsage: async (id: string) => Boolean(await getUnconfirmed(pool, id)),
    async acknowledgeUsage(id: string, request: string, actor: string) {
      const { affectedRows } = await execute(
        pool,
        "UPDATE ledger SET status = 'acknowledged', note = '管理员核对后解除暂停', actor = ? WHERE id = ? AND user_id = ? AND kind = 'usage' AND status = 'unconfirmed'",
        [actor, request, id],
      )
      if (!affectedRows) throw accountError('该笔用量已处理或不存在', 409)
    },
    beginUsage: (id: string, model: string) =>
      transaction(async (db) => {
        const current = await getUser(db, id, true)
        if (!current || current.balance <= 0) throw accountError('积分不足，请联系管理员加积分', 402)
        if (await getUnconfirmed(db, id)) throw accountError('上次用量待确认，请联系管理员处理', 409)
        const request = randomUUID()
        const time = now()
        await execute(
          db,
          "INSERT INTO ledger (id,user_id,kind,status,model,created_at) VALUES (?,?,'usage','unconfirmed',?,?)",
          [request, id, model, time],
        )
        await execute(db, 'UPDATE users SET last_used_at = ? WHERE id = ?', [time, id])
        return request
      }),
    settleUsage: (request: string, id: string, status: string, usage?: UsageRecord) =>
      transaction(async (db) => {
        await getUser(db, id, true)
        const tokens = usage ? usage.input + usage.output : 0
        const { affectedRows } = await execute(
          db,
          "UPDATE ledger SET status = ?, delta = ?, input_tokens = ?, output_tokens = ?, cached_tokens = ? WHERE id = ? AND user_id = ? AND status = 'unconfirmed'",
          [status, -tokens, usage?.input ?? null, usage?.output ?? null, usage?.cached ?? null, request, id],
        )
        if (affectedRows && usage) {
          await execute(db, 'UPDATE users SET balance = balance - ?, used_tokens = used_tokens + ? WHERE id = ?', [
            tokens,
            tokens,
            id,
          ])
        }
      }),
  }
}
