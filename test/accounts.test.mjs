import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAccountService } from '../server/accounts/service.mjs'
import { openTestAccounts } from './helpers/account-store.mjs'
import { paragraphDocument } from './helpers/docx-fixture.mjs'

async function serve(handler, onClose) {
  const server = createServer(handler)
  if (onClose) server.on('close', onClose)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, url: `http://127.0.0.1:${server.address().port}` }
}

const member = { email: 'example-user@example.invalid', password: 'temporary test password' }
const admin = { email: 'example-admin@example.invalid', password: 'temporary admin password' }
const key = 'synthetic-model-key'

test('部署入口必须配置 MySQL 和 HTTPS 地址，不回退到 SQLite', () => {
  const entry = fileURLToPath(new URL('../server/accounts/index.mjs', import.meta.url))
  const start = (mysql, origin, host = '127.0.0.1') => {
    const result = spawnSync(process.execPath, [entry], {
      env: { ...process.env, MYSQL_URL: mysql, ACCOUNT_PUBLIC_ORIGIN: origin, ACCOUNT_HOST: host, ACCOUNT_PORT: '5180', ADMIN_PASSWORD: admin.password },
      encoding: 'utf8',
      timeout: 3000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 1)
    return result.stderr
  }
  assert.match(start('', 'https://accounts.example.invalid'), /请配置 MYSQL_URL/u)
  for (const origin of ['', 'http://accounts.example.invalid', 'https://accounts.example.invalid/admin']) {
    assert.match(start('invalid-mysql-url', origin), /ACCOUNT_PUBLIC_ORIGIN/u)
  }
  assert.match(start('invalid-mysql-url', 'https://accounts.example.invalid'), /MYSQL_URL 无效/u)
  assert.match(start('invalid-mysql-url', 'http://127.0.0.1:5180'), /MYSQL_URL 无效/u)
  assert.match(start('invalid-mysql-url', 'http://127.0.0.1:5180', '0.0.0.0'), /ACCOUNT_PUBLIC_ORIGIN/u)
  assert.match(start('invalid-mysql-url', 'http://127.0.0.1:5181'), /ACCOUNT_PUBLIC_ORIGIN/u)
})


async function request(url, path, { method = 'GET', body, cookie, workspaceId } = {}) {
  const headers = { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }),
    ...(workspaceId && { 'x-studio-workspace': workspaceId }) }
  const response = await fetch(url + path, { method, headers, body: body && JSON.stringify(body) })
  const text = await response.text()
  const data = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text
  return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] }
}

function mockModel(mode, calls, tools = false) {
  return async (endpoint, init) => {
    const body = JSON.parse(init.body)
    assert.equal(endpoint, 'https://models.example.invalid/v1/chat/completions')
    assert.equal(init.headers.authorization, `Bearer ${key}`)
    assert.equal(body.model, 'test-controlled-model')
    assert.deepEqual(body.stream_options, { include_usage: true })
    assert.ok((body.max_tokens ?? body.max_completion_tokens) <= 4096)
    const template = !body.tools?.length
    const spec = '论文的正文统一采用仿宋小四'
    if (tools && !template) assert.ok(body.tools.some(tool => tool.function.name === 'inspect_document'))
    const content = template && tools ? JSON.stringify([{ id: 1, role: 'body', quote: spec }]) : '模型测试回复'
    calls.push(body)
    const chunk = { id: 'test', object: 'chat.completion.chunk', created: 1, model: body.model }
    const frame = payload => `data: ${JSON.stringify({ ...chunk, ...payload })}\n\n`
    const stream = frame({ choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] }) +
      frame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) +
      (mode() === 'missing' ? '' : frame({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125, prompt_tokens_details: { cached_tokens: 60 } } })) +
      'data: [DONE]\n\n'
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
  }
}

const config = {
  adminEmail: admin.email, adminPassword: admin.password, apiKey: key,
  baseUrl: 'https://models.example.invalid/v1', model: 'test-controlled-model',
}

test('管理员短密码仅允许本机联调，换密码保留账号、撤销旧会话', async () => {
  const store = openTestAccounts()
  const origin = 'http://127.0.0.1:5180'
  const old = await createAccountService({ ...config, store })
  const previous = await serve(old.handle)
  const credentials = { username: 'admin', password: admin.password }
  const login = (url, body) => request(url, '/api/admin/login', { method: 'POST', body })
  let current
  try {
    const signedIn = await login(previous.url, credentials)
    assert.equal(signedIn.status, 200)
    const options = { ...config, store, adminPassword: 'local77', allowShortAdminPassword: true }
    const changed = await createAccountService({ ...options, publicOrigin: origin })
    current = await serve(changed.handle)
    assert.equal((await request(current.url, '/api/admin/me', { cookie: signedIn.cookie })).status, 401)
    assert.equal((await login(current.url, credentials)).status, 401)
    const again = await login(current.url, { ...credentials, password: options.adminPassword })
    assert.equal(again.status, 200)
    assert.equal(again.data.user.id, signedIn.data.user.id)
    await assert.rejects(createAccountService({ ...options, store: openTestAccounts(), publicOrigin: 'https://accounts.example.invalid' }), /12–128/u)
  } finally {
    if (current) await new Promise(resolve => current.server.close(resolve))
    await new Promise(resolve => previous.server.close(resolve))
    await old.close()
  }
})

test('账户权限、积分流水、真实模型用量和重启持久化', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-accounts-'))
  const file = join(dir, 'accounts.sqlite')
  const calls = []
  let mode = 'normal', server
  async function start() {
    const account = await createAccountService({ ...config, store: openTestAccounts(file), fetcher: mockModel(() => mode, calls) })
    const listener = await serve(account.handle, account.close)
    server = listener.server
    return (path, options) => request(listener.url, path, options)
  }
  try {
    let call = await start()
    const path = '/api/account'
    const post = (route, body, cookie) => call(route, { method: 'POST', body, cookie })
    const model = cookie => post('/v1/chat/completions', { stream: true, messages: [{ role: 'user', content: 'test' }], model: 'ignored', max_tokens: 9999 }, cookie)
    assert.equal((await model()).status, 401)
    assert.equal((await post(path + '/register', { ...member, password: 'short' })).status, 400)
    assert.equal((await post(path + '/register', admin)).status, 409)
    const registered = await post(path + '/register', member)
    assert.equal(registered.status, 201)
    assert.equal(registered.data.user.role, 'member')
    assert.equal(registered.data.user.balance, 0)
    assert.equal((await post(path + '/register', { ...member, email: member.email.toUpperCase() })).status, 409)
    const cookie = registered.cookie
    assert.equal((await call('/api/admin/users', { cookie })).status, 401)
    assert.equal((await post('/api/admin/login', { username: 'admin', password: member.password })).status, 401)
    assert.equal((await model(cookie)).status, 402)
    assert.equal(calls.length, 0)
    assert.equal((await post(path + '/login', { ...admin, password: 'incorrect test password' })).status, 401)
    const workbenchAdmin = (await post(path + '/login', admin)).cookie
    assert.equal((await post('/api/admin/login', admin)).status, 401)
    const adminLogin = await post('/api/admin/login', { username: 'admin', password: admin.password })
    assert.equal(adminLogin.data.user.username, 'admin')
    assert.equal(adminLogin.status, 200)
    assert.match(adminLogin.cookie, /^studio_admin=/u)
    const adminCookie = adminLogin.cookie
    const { id } = registered.data.user
    const users = '/api/admin/users'
    assert.equal((await call(users, { cookie: workbenchAdmin })).status, 401)
    assert.equal((await call(users, { cookie: workbenchAdmin.replace('studio_account=', 'studio_admin=') })).status, 401)
    assert.equal((await call(path + '/me', { cookie: adminCookie.replace('studio_admin=', 'studio_account=') })).status, 401)
    assert.equal((await call(path + '/admin/users', { cookie: workbenchAdmin })).status, 404)
    const route = `${users}/${id}`
    assert.equal((await call('/api/admin/overview', { cookie })).status, 401)
    assert.deepEqual((await call('/api/admin/overview', { cookie: adminCookie })).data, { members: 1, usedTokens: 0, pendingUsage: 0 })
    assert.equal((await call(route, { cookie })).status, 401)
    const details = await call(route, { cookie: adminCookie })
    assert.equal(details.data.user.id, id)
    assert.equal(details.data.tokensPerPoint, 10_000)
    assert.deepEqual(details.data.entries, [])
    const grant = await post(route + '/grant', { points: 0.015, note: '测试发放' }, adminCookie)
    assert.equal(grant.status, 200)
    assert.equal(grant.data.user.balance, 150)
    assert.equal((await call(route + '/note', { method: 'PUT', body: { note: '试用用户' }, cookie: adminCookie })).status, 200)
    assert.equal((await call(users + '?q=' + encodeURIComponent('试用用户'), { cookie: adminCookie })).data.total, 1)
    mode = 'missing'
    assert.equal((await model(cookie)).status, 200)
    assert.equal((await call(path + '/me', { cookie })).data.user.balance, 150)
    assert.equal((await call(path + '/me', { cookie })).data.user.usage_pending, true)
    assert.equal((await model(cookie)).status, 409)
    const unresolved = (await call(route + '/ledger', { cookie: adminCookie })).data.entries[0]
    const resolve = (cookie) => post(route + '/acknowledge', { requestId: unresolved.id }, cookie)
    assert.equal((await resolve(cookie)).status, 401)
    assert.equal((await resolve(adminCookie)).status, 200)
    mode = 'normal'
    assert.equal((await model(cookie)).status, 200)
    assert.equal((await model(cookie)).status, 200)
    assert.equal((await model(cookie)).status, 402)
    assert.equal(calls.length, 3)
    assert.equal((await call(path + '/me', { cookie })).data.user.used_tokens, 250)
    assert.deepEqual((await call('/api/admin/overview', { cookie: adminCookie })).data, { members: 1, usedTokens: 250, pendingUsage: 0 })
    const ledger = (await call(route + '/ledger', { cookie: adminCookie })).data.entries
    assert.deepEqual(ledger.map(x => [x.status, x.delta, x.input_tokens, x.output_tokens, x.cached_tokens]), [
      ['settled', -125, 100, 25, 60], ['settled', -125, 100, 25, 60], ['acknowledged', 0, null, null, null], ['settled', 150, null, null, null],
    ])
    await new Promise(resolve => server.close(resolve))
    call = await start()
    assert.equal((await call(path + '/me', { cookie })).data.user.balance, -100)
    assert.equal((await call(route + '/ledger', { cookie: adminCookie })).data.entries.length, 4)
    assert.equal((await post('/api/admin/logout', undefined, adminCookie)).status, 200)
    assert.equal((await call(users, { cookie: adminCookie })).status, 401)
    assert.equal((await call(path + '/me', { cookie: workbenchAdmin })).status, 200)
    assert.equal((await post(path + '/logout', undefined, cookie)).status, 200)
    assert.equal((await call(path + '/me', { cookie })).status, 401)
    assert.equal((await post(path + '/login', member)).data.user.used_tokens, 250)
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('工作台按账号隔离本地文件，并通过账户代理结算用量', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-managed-workspace-'))
  const calls = []
  const account = await createAccountService({ ...config, store: openTestAccounts(), trialTokens: 300, fetcher: mockModel(() => 'normal', calls, true) })
  const remote = await serve(account.handle, account.close)
  let studio
  const keys = { ACCOUNT_SERVICE_URL: remote.url, DOCX_DATA_DIR: dir }
  const original = Object.fromEntries(Object.keys(keys).map(name => [name, process.env[name]]))
  Object.assign(process.env, keys)
  try {
    const { DocumentStore } = await import('../server/store.mjs')
    const legacy = await new DocumentStore(dir).create('旧共享文稿.docx')
    const { startServer } = await import('../server/api.mjs')
    studio = startServer({ port: 0 })
    await once(studio, 'listening')
    const url = `http://127.0.0.1:${studio.address().port}`
    const call = (path, options) => request(url, path, options)
    assert.deepEqual((await call('/api/account/config')).data, { enabled: true, adminUrl: remote.url + '/admin/' })
    assert.equal((await call('/api/admin/users')).status, 404)
    assert.deepEqual((await call('/api/settings/model')).data,
      { configured: true, model: config.model, baseUrl: remote.url + '/v1', managed: true })
    assert.equal((await call('/api/settings/model', { method: 'PUT', body: {} })).status, 403)
    for (const method of ['GET', 'POST']) {
      assert.equal((await call('/api/documents', { method })).status, 401)
    }
    assert.equal((await call('/api/templates')).status, 401)
    const registered = await call('/api/account/register', { method: 'POST', body: member })
    assert.equal(registered.status, 201)
    const accountScope = { cookie: registered.cookie, workspaceId: registered.data.user.id }
    assert.deepEqual((await call('/api/documents', accountScope)).data.documents, [])
    assert.equal((await call('/api/documents/' + legacy.id, accountScope)).status, 404)
    const created = await call('/api/documents?name=A.docx', { ...accountScope, method: 'POST' })
    assert.equal(created.status, 201)
    assert.equal(JSON.parse(await readFile(join(dir, 'accounts', accountScope.workspaceId, 'documents', created.data.id, 'metadata.json'), 'utf8')).name, 'A.docx')
    const second = await call('/api/account/register', { method: 'POST', body: { ...member, email: 'second@example.invalid' } })
    assert.equal(second.status, 201)
    const otherScope = { cookie: second.cookie, workspaceId: second.data.user.id }
    assert.deepEqual((await call('/api/documents', otherScope)).data.documents, [])
    assert.equal((await call('/api/documents/' + created.data.id + '/file', otherScope)).status, 404)
    assert.equal((await call('/api/documents/' + created.data.id, { ...otherScope, method: 'DELETE' })).status, 404)
    const staleScope = { ...otherScope, workspaceId: accountScope.workspaceId }
    assert.equal((await call('/api/documents', staleScope)).status, 401)
    assert.equal((await call('/api/documents', { ...staleScope, method: 'POST' })).status, 401)
    assert.equal((await call('/api/account/logout', { ...staleScope, method: 'POST' })).status, 401)
    const feedback = { method: 'POST', body: { message: '来自工作台的中文反馈' } }
    assert.equal((await call('/api/account/feedback', { ...staleScope, ...feedback })).status, 401)
    assert.equal((await call('/api/account/feedback', { ...accountScope, ...feedback })).status, 201)
    assert.equal((await call('/api/account/me', otherScope)).status, 200)
    assert.equal((await call('/api/documents?name=B.docx', { ...otherScope, method: 'POST' })).status, 201)
    assert.deepEqual((await call('/api/documents', accountScope)).data.documents.map(doc => doc.name), ['A.docx'])
    assert.deepEqual((await call('/api/documents', otherScope)).data.documents.map(doc => doc.name), ['B.docx'])
    const result = await call(`/api/documents/${created.data.id}/chat`, {
      ...accountScope, method: 'POST', body: { revision: created.data.revision, message: '你好，请介绍你的排版功能。' },
    })
    assert.match(result.data, /模型测试回复/)
    assert.doesNotMatch(result.data, /event: error/)
    assert.equal(calls.length, 1)
    const measured = await call('/api/account/me', { cookie: registered.cookie })
    assert.equal(measured.data.user.balance, 175)
    assert.equal(measured.data.user.used_tokens, 125)
    const source = paragraphDocument(['排版规范', '论文的正文统一采用仿宋小四', '一级标题用黑体三号。'])
    const extract = (route, { cookie, workspaceId } = {}) => fetch(url + '/api/templates/' + route + '?name=template.docx', {
      method: 'POST', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ...(cookie && { cookie, 'x-studio-workspace': workspaceId }) },
      body: source,
    })
    assert.equal((await extract('extract-draft')).status, 401)
    assert.equal(calls.length, 1)
    const recognized = await (await extract('extract', accountScope)).json()
    assert.equal(recognized.rules.body.font.name, '仿宋')
    assert.equal(recognized.rules.body.font.size, 12)
    assert.deepEqual((await call('/api/templates', otherScope)).data.templates, [])
    assert.equal((await call('/api/templates', accountScope)).data.templates[0].id, recognized.id)
    assert.equal(calls.length, 2)
    const afterExtraction = await call('/api/account/me', { cookie: registered.cookie })
    assert.equal(afterExtraction.data.user.used_tokens, 250)
    assert.equal(afterExtraction.data.user.balance, 50)
  } finally {
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    if (studio?.listening) await new Promise(resolve => studio.close(resolve))
    await new Promise(resolve => remote.server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('用户反馈绑定到当前会话，后台列表仅供管理员查看', async () => {
  const store = openTestAccounts()
  const service = await createAccountService({ ...config, store })
  const { server, url } = await serve(service.handle, service.close)
  const submit = (body, cookie) => request(url, '/api/account/feedback', { method: 'POST', body, cookie })
  const list = (cookie, page = 1) => request(url, '/api/admin/feedback?page=' + page, { cookie })
  try {
    assert.equal((await submit({ message: '无登录反馈' })).status, 401)
    assert.equal((await list()).status, 401)
    const user = await request(url, '/api/account/register', { method: 'POST', body: member })
    assert.equal((await list(user.cookie)).status, 401)
    assert.equal((await submit({ message: '   ' }, user.cookie)).status, 400)
    assert.equal((await submit({ message: '字'.repeat(2001) }, user.cookie)).status, 400)
    const message = '  反馈第一行\n第二行 <文字>  '
    assert.equal((await submit({ message, userId: 'ignored' }, user.cookie)).status, 201)
    const adminLogin = await request(url, '/api/admin/login', {
      method: 'POST', body: { username: 'admin', password: admin.password },
    })
    const first = await list(adminLogin.cookie)
    assert.equal(first.status, 200)
    assert.equal(first.data.entries.length, 1)
    assert.equal(first.data.entries[0].email, member.email)
    assert.equal(first.data.entries[0].user_id, user.data.user.id)
    assert.equal(first.data.entries[0].message, message.trim())
    assert.equal(first.data.hasNext, false)
    for (let index = 1; index <= 30; index++) store.addFeedback(user.data.user.id, '分页测试 ' + index)
    const pageOne = await list(adminLogin.cookie)
    assert.equal(pageOne.data.entries.length, 30)
    assert.equal(pageOne.data.entries[0].message, '分页测试 30')
    assert.equal(pageOne.data.hasNext, true)
    const pageTwo = await list(adminLogin.cookie, 2)
    assert.deepEqual(pageTwo.data.entries, first.data.entries)
    assert.equal(pageTwo.data.hasNext, false)
    assert.equal((await list(adminLogin.cookie, 0)).status, 400)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('客户端断开后仍按模型最终用量结算', async () => {
  let release, upstreamSent
  const finish = new Promise(resolve => { release = resolve })
  const streamSent = new Promise(resolve => { upstreamSent = resolve })
  const fetcher = async () => new Response(new ReadableStream({
    async start(stream) {
      const encode = value => new TextEncoder().encode(value)
      stream.enqueue(encode('data: {"choices":[]}\n\n'))
      await finish
      stream.enqueue(encode('data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":5}}\n\ndata: [DONE]\n\n'))
      stream.close()
      upstreamSent()
    },
  }), { headers: { 'content-type': 'text/event-stream' } })
  const account = await createAccountService({ ...config, store: openTestAccounts(), trialTokens: 200, fetcher })
  const { server, url } = await serve(account.handle, account.close)
  const abort = new AbortController()
  try {
    const user = await request(url, '/api/account/register', { method: 'POST', body: member })
    const response = await fetch(url + '/v1/chat/completions', {
      method: 'POST', signal: abort.signal, headers: { cookie: user.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ stream: true, messages: [{ role: 'user', content: 'disconnect test' }] }),
    })
    assert.equal(response.status, 200)
    assert.equal((await response.body.getReader().read()).done, false)
    abort.abort()
    release()
    await streamSent
    for (let attempt = 0; attempt < 20; attempt++) {
      const me = await request(url, '/api/account/me', { cookie: user.cookie })
      if (!me.data.user.usage_pending) {
        assert.equal(me.data.user.balance, 175)
        assert.equal(me.data.user.used_tokens, 25)
        return
      }
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.fail('断开后未收到结算结果')
  } finally {
    abort.abort()
    release()
    await new Promise(resolve => server.close(resolve))
  }
})
