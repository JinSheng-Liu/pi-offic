import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { passwordHash } from '../server/accounts/auth.mjs'
import { openMySqlAccounts } from '../server/accounts/mysql-store.mjs'
import { createAccountService } from '../server/accounts/service.mjs'

const mysqlUrl = process.env.TEST_MYSQL_URL
const mysqlCaFile = process.env.MYSQL_CA_FILE
test('MySQL 真库：账号登录、反馈持久化、并发发放与扣减结算', { skip: !mysqlUrl && '需要独立空白 MySQL 测试库' }, async () => {
  const adminEmail = 'admin-test@example.invalid'
  const passwd = 'synthetic test password only'
  const memberEmail = 'member-test@example.invalid'
  const oldModel = 'deployment-' + 'a'.repeat(220)
  let store, server
  try {
    store = await openMySqlAccounts(mysqlUrl, mysqlCaFile)
    assert.equal((await store.list('', 0)).total, 0, '请使用独立空白测试库')
    const hash = await passwordHash(passwd)
    const admin = await store.createUser(adminEmail, hash, 'admin')
    const member = await store.createUser(memberEmail, hash, 'member', 600)
    await store.annotate(member.id, '中文试用用户')
    await store.grant(member.id, 200, '人工发放', admin.id)
    const usage = await store.beginUsage(member.id, oldModel)
    await store.settleUsage(usage, member.id, 'settled', { input: 50, output: 25, cached: 10 })
    assert.equal((await store.user(member.id)).balance, 725)
    assert.equal((await store.list('中文试用', 0)).total, 1)
    const oldUsage = (await store.ledger(member.id)).find(row => row.kind === 'usage')
    assert.equal(oldUsage.cached_tokens, 10)
    assert.equal(oldUsage.model, oldModel)

    await Promise.all([store.grant(member.id, 125, '并发发放一', admin.id), store.grant(member.id, 125, '并发发放二', admin.id)])
    const attempts = await Promise.allSettled([store.beginUsage(member.id, 'new-model'), store.beginUsage(member.id, 'new-model')])
    const accepted = attempts.filter(item => item.status === 'fulfilled')
    assert.equal(accepted.length, 1)
    assert.equal(attempts.find(item => item.status === 'rejected').reason.status, 409)
    const settle = () => store.settleUsage(accepted[0].value, member.id, 'settled', { input: 90, output: 10, cached: 30 })
    await Promise.all([settle(), settle()])
    assert.equal((await store.user(member.id)).balance, 875)
    assert.equal((await store.user(member.id)).used_tokens, 175)
    await store.close()
    store = undefined

    const service = await createAccountService({ mysqlUrl, mysqlCaFile, adminEmail })
    server = createServer(service.handle)
    server.on('close', service.close)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const base = 'http://127.0.0.1:' + server.address().port
    const login = async (path, identity) => {
      const response = await fetch(base + path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...identity, password: passwd }),
      })
      assert.equal(response.status, 200)
      return { cookie: response.headers.get('set-cookie').split(';')[0], ...await response.json() }
    }
    const memberSession = await login('/api/account/login', { email: memberEmail })
    assert.equal(memberSession.user.balance, 875)
    assert.equal(memberSession.user.used_tokens, 175)
    const adminSession = await login('/api/admin/login', { username: 'admin' })
    const message = '真实 MySQL 反馈测试\n第二行 😀'
    const submitted = await fetch(base + '/api/account/feedback', {
      method: 'POST', headers: { cookie: memberSession.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    })
    assert.equal(submitted.status, 201)
    const received = await fetch(base + '/api/admin/feedback', { headers: { cookie: adminSession.cookie } })
    assert.equal(received.status, 200)
    const { entries } = await received.json()
    assert.equal(entries[0].user_id, member.id)
    assert.equal(entries[0].message, message)
    const result = await fetch(base + '/api/admin/users?q=' + encodeURIComponent('中文试用'), {
      headers: { cookie: adminSession.cookie },
    })
    assert.equal(result.status, 200)
    assert.equal((await result.json()).users[0].id, member.id)
  } finally {
    if (server?.listening) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    await store?.close()
  }
})
