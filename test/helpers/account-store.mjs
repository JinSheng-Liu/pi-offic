import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { accountError, overviewSql } from '../../server/accounts/store-shared.mjs'

export function openTestAccounts(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      role TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL,
      last_used_at TEXT, balance INTEGER NOT NULL DEFAULT 0, used_tokens INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ledger (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL, status TEXT NOT NULL, delta INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER, output_tokens INTEGER, cached_tokens INTEGER,
      model TEXT, note TEXT, actor TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      message TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `)

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const now = () => new Date().toISOString()
  const fields = 'id, email, role, note, created_at, last_used_at, balance, used_tokens'
  const user = id => db.prepare(`SELECT ${fields} FROM users WHERE id = ?`).get(id)
  const byEmail = email => db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  const hasUnconfirmedUsage = id => Boolean(db.prepare(
    "SELECT 1 FROM ledger WHERE user_id = ? AND status = 'unconfirmed' LIMIT 1"
  ).get(id))

  function change(id, kind, delta, note, actor) {
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(delta, id)
    db.prepare(`INSERT INTO ledger (id,user_id,kind,status,delta,note,actor,created_at)
      VALUES (?,?,?,'settled',?,?,?,?)`).run(randomUUID(), id, kind, delta, note, actor, now())
  }

  return {
    close: () => db.close(), user, byEmail,
    createUser(email, password, role, trialTokens = 0) {
      return transaction(() => {
        if (byEmail(email)) throw accountError('该邮箱已注册', 409)
        const id = randomUUID()
        db.prepare('INSERT INTO users (id,email,password,role,created_at) VALUES (?,?,?,?,?)').run(id, email, password, role, now())
        if (trialTokens) change(id, 'trial', trialTokens, '注册试用', null)
        return user(id)
      })
    },
    updateAdminPassword(id, password) {
      transaction(() => {
        db.prepare("UPDATE users SET password = ? WHERE id = ? AND role = 'admin'").run(password, id)
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id)
      })
    },
    createSession(digest, id, expires) {
      db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now())
      db.prepare('INSERT INTO sessions (digest,user_id,expires) VALUES (?,?,?)').run(digest, id, expires)
    },
    sessionUser(digest) {
      const session = db.prepare('SELECT user_id FROM sessions WHERE digest = ? AND expires > ?').get(digest, Date.now())
      return session ? user(session.user_id) : undefined
    },
    deleteSession: digest => db.prepare('DELETE FROM sessions WHERE digest = ?').run(digest),
    overview() {
      const { members, usedTokens, pendingUsage } = db.prepare(overviewSql).get()
      return { members, usedTokens, pendingUsage }
    },
    list(query, offset) {
      const filter = 'WHERE instr(lower(email), lower(?)) OR instr(lower(note), lower(?))'
      const total = db.prepare(`SELECT count(*) AS count FROM users ${filter}`).get(query, query).count
      const users = db.prepare(`SELECT ${fields} FROM users ${filter} ORDER BY created_at DESC,id LIMIT 30 OFFSET ?`).all(query, query, offset)
      return { users, total }
    },
    ledger(id) {
      return db.prepare(`SELECT id,kind,status,delta,input_tokens,output_tokens,cached_tokens,model,note,created_at
        FROM ledger WHERE user_id = ? ORDER BY created_at DESC,rowid DESC LIMIT 100`).all(id)
    },
    addFeedback(id, message) {
      db.prepare('INSERT INTO feedback (user_id,message,created_at) VALUES (?,?,?)').run(id, message, now())
    },
    listFeedback(offset) {
      return db.prepare(`SELECT feedback.id, feedback.user_id, users.email, feedback.message, feedback.created_at
        FROM feedback JOIN users ON users.id = feedback.user_id ORDER BY feedback.id DESC LIMIT 31 OFFSET ?`).all(offset)
    },
    annotate(id, note) {
      return db.prepare('UPDATE users SET note = ? WHERE id = ?').run(note, id).changes
    },
    grant(id, tokens, note, actor) {
      return transaction(() => {
        if (!user(id)) throw accountError('用户不存在', 404)
        change(id, 'grant', tokens, note, actor)
        return user(id)
      })
    },
    hasUnconfirmedUsage,
    acknowledgeUsage(id, request, actor) {
      const changed = db.prepare(`UPDATE ledger SET status = 'acknowledged', note = '管理员核对后解除暂停', actor = ?
        WHERE id = ? AND user_id = ? AND kind = 'usage' AND status = 'unconfirmed'`).run(actor, request, id).changes
      if (!changed) throw accountError('该笔用量已处理或不存在', 409)
    },
    beginUsage(id, model) {
      return transaction(() => {
        if (!(user(id)?.balance > 0)) throw accountError('积分不足，请联系管理员加积分', 402)
        if (hasUnconfirmedUsage(id)) throw accountError('上次用量待确认，请联系管理员处理', 409)
        const request = randomUUID()
        db.prepare(`INSERT INTO ledger (id,user_id,kind,status,model,created_at)
          VALUES (?,?,'usage','unconfirmed',?,?)`).run(request, id, model, now())
        db.prepare('UPDATE users SET last_used_at = ? WHERE id = ?').run(now(), id)
        return request
      })
    },
    settleUsage(request, id, status, usage) {
      transaction(() => {
        const tokens = usage ? usage.input + usage.output : 0
        const changed = db.prepare(`UPDATE ledger SET status = ?, delta = ?, input_tokens = ?, output_tokens = ?, cached_tokens = ?
          WHERE id = ? AND user_id = ? AND status = 'unconfirmed'`).run(status, -tokens, usage?.input ?? null, usage?.output ?? null, usage?.cached ?? null, request, id).changes
        if (changed && usage) db.prepare('UPDATE users SET balance = balance - ?, used_tokens = used_tokens + ? WHERE id = ?').run(tokens, tokens, id)
      })
    },
  }
}
