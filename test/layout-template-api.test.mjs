import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { documentFixture, paragraph, paragraphDocument } from './helpers/docx-fixture.mjs'

const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const close = server => {
  server.closeAllConnections()
  return new Promise(resolve => server.close(resolve))
}

function sseResponse(response, tool, args) {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const delta = tool ? {
    role: 'assistant',
    tool_calls: [{ index: 0, id: `call-${tool}`, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }],
  } : { role: 'assistant', content: '已读取规则回执。' }
  for (const [value, finish] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
    response.write(`data: ${JSON.stringify({ id: 'template-test', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`)
  }
  response.end('data: [DONE]\n\n')
}

function event(text, name) {
  const frame = text.split('\n\n').find(item => item.startsWith(`event: ${name}\n`))
  return frame && JSON.parse(frame.split('\ndata: ')[1])
}

test('template chat restores the original rule snapshot after cancellation, deletion and restart', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-api-'))
  let app
  let mode = 'cancel'
  let calls = 0
  let modelError
  let ready
  const waiting = new Promise(resolve => { ready = resolve })
  const model = createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const { messages, tools } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const names = tools.map(tool => tool.function.name)
      if (mode === 'normal') {
        assert.ok(names.includes('apply_formatting'))
        assert.ok(!names.includes('apply_layout_template'))
        return sseResponse(res)
      }
      assert.deepEqual(names.sort(), ['analyze_formatting', 'apply_layout_template', 'inspect_document'])
      const step = calls++
      if (step === 0) return sseResponse(res, 'inspect_document', { view: 'paragraphs' })
      if (step === 1) {
        const inspection = JSON.parse(messages.findLast(message => message.role === 'tool').content)
        const scope = mode === 'cancel' || mode === 'second' ? { scope: { kind: 'document' } } : {}
        return sseResponse(res, 'apply_layout_template', { revision: inspection.revision, ...scope })
      }
      const result = JSON.parse(messages.findLast(message => message.role === 'tool').content)
      if (mode === 'cancel') {
        assert.equal(result.results.find(rule => rule.id === 'body').verified, 1)
        assert.equal(result.questions[0].index, 1)
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.flushHeaders()
        ready()
        return
      }
      assert.equal(result.questions.length, 0)
      sseResponse(res)
    } catch (error) {
      modelError = error
      res.writeHead(400)
      res.end('mock failed')
      ready()
    }
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  process.env.PI_DOCX_DATA_DIR = root
  process.env.OPENAI_API_KEY = 'template-test-placeholder'
  process.env.PI_API_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`
  t.after(async () => {
    if (app) await close(app)
    await close(model)
    await rm(root, { recursive: true, force: true })
  })

  let base
  async function serve(instance) {
    const { startServer } = await import(`../server/api.mjs?templateTest=${instance}`)
    app = startServer({ port: 0, staticRoot: null })
    await once(app, 'listening')
    base = `http://127.0.0.1:${app.address().port}/api`
  }
  async function json(path, method = 'GET', body) {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, data: await response.json() }
  }
  async function createDocument(paragraphs) {
    const response = await fetch(base + '/documents', {
      method: 'POST', headers: { 'content-type': docxType }, body: paragraphDocument(paragraphs),
    })
    assert.equal(response.status, 201)
    return `/documents/${(await response.json()).id}`
  }
  const request = (path, body) => fetch(base + path + '/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })

  await serve('first')
  const { status, data: template } = await json('/templates', 'POST', { name: '论文模板',
    rules: { body: { font: { size: 13 } }, heading2: { font: { size: 17 } } } })
  assert.equal(status, 201)
  const path = await createDocument(['正文段落。', '2.1 需要确认的小标题'])
  const response = await request(path, { message: '按模板排版', revision: 1, template: { id: template.id, version: 1 } })
  assert.equal(response.status, 200)
  const stream = response.text()
  await waiting
  if (modelError) throw modelError
  assert.equal((await json(path + '/cancel', 'POST')).status, 200)
  const cancelled = event(await stream, 'task_result')
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.currentRevision, 2)
  assert.equal(cancelled.templateApplication.rulesVerified, false)
  mode = 'second'
  calls = 0
  const other = await createDocument(['另一个文档的正文。'])
  const second = await request(other, { message: '按模板排版', revision: 1, template: { id: template.id, version: 1 } })
  const checked = event(await second.text(), 'task_result')
  if (modelError) throw modelError
  assert.equal(checked.templateApplication.rulesVerified, true)
  assert.equal((await json(other + '/validate')).data.paragraphs[0].font.size, 13)

  const updated = await json(`/templates/${template.id}`, 'PUT', { ...template, rules: { heading2: { font: { size: 22 } } } })
  assert.equal(updated.data.version, 2)
  const stale = await request(path, { message: '按模板排版', revision: 2, template: { id: template.id, version: 1 } })
  assert.equal(stale.status, 409)
  assert.equal((await json(`/templates/${template.id}?version=2`, 'DELETE')).status, 200)
  await close(app)
  await serve('restart')
  mode = 'resume'
  calls = 0
  const recovered = await json(path + '/chat')
  assert.equal(recovered.data.templateResult.taskId, cancelled.taskId)
  assert.ok(recovered.data.messages.some(message => message.template?.name === '论文模板' && message.text === '按模板排版'))
  const resumed = await request(path, { message: '用确认的二级标题继续', revision: 2, resumeTemplateTaskId: cancelled.taskId,
    templateDecisions: [{ index: 1, role: 'heading2' }] })
  const completed = event(await resumed.text(), 'task_result')
  if (modelError) throw modelError
  assert.equal(completed.taskId, cancelled.taskId)
  assert.equal(completed.templateApplication.version, 1)
  assert.equal(completed.templateApplication.rulesVerified, true)
  assert.equal(completed.currentRevision, 3)
  const after = await json(path + '/validate')
  assert.deepEqual(after.data.paragraphs.map(item => item.font.size), [13, 17])
  const metadata = (await json(path)).data
  assert.equal(metadata.pendingWork, null)
  assert.equal(metadata.savedVersions.at(-1).revision, 3)

  mode = 'normal'
  const normal = await request(path, { message: '测试普通对话', revision: 3 })
  assert.equal(event(await normal.text(), 'done').state, 'complete')
  if (modelError) throw modelError

  const mixedSection = '<w:p><w:pPr><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:pPr><w:r><w:t>横向段落。</w:t></w:r></w:p>'
  const mixed = await fetch(base + '/documents', {
    method: 'POST', headers: { 'content-type': docxType }, body: documentFixture(mixedSection + paragraph('纵向段落。')),
  })
  assert.equal(mixed.status, 201)
  const mixedId = (await mixed.json()).id
  const mixedPath = `/documents/${mixedId}`
  assert.equal((await json('/templates/extract', 'POST', { documentId: mixedId, revision: 2 })).status, 409)
  const extracted = await json('/templates/extract', 'POST', { documentId: mixedId, revision: 1 })
  assert.equal(extracted.status, 201)
  assert.equal(extracted.data.source.revision, 1)
  assert.equal(extracted.data.rules.page?.page, undefined)
  assert.equal(extracted.data.version, 1)
  assert.ok((await json('/templates')).data.templates.some(item => item.id === extracted.data.id))
  const upload = await fetch(base + '/templates/extract?name=sample.docx', {
    method: 'POST', headers: { 'content-type': docxType }, body: paragraphDocument(['可复用的样板正文。']),
  })
  assert.equal(upload.status, 201)
  const uploaded = await upload.json()
  const savedUpload = (await json('/templates')).data.templates.find(item => item.id === uploaded.id)
  assert.deepEqual(savedUpload.rules, uploaded.rules)
  assert.equal(savedUpload.name, 'sample 模板')

  const created = await json('/templates', 'POST', { name: '分节模板', rules: {
    page: { page: { widthTwips: 11906, heightTwips: 16838, orientation: 'portrait' } },
    body: { font: { size: 12 } },
  } })
  assert.equal(created.status, 201)
  mode = 'second'
  calls = 0
  const conflict = await request(mixedPath, { message: '按模板排版', revision: 1, template: { id: created.data.id, version: 1 } })
  const paused = event(await conflict.text(), 'task_result')
  if (modelError) throw modelError
  assert.equal(paused.currentRevision, 1)
  assert.equal(paused.templateApplication.pageConflict.canApply, true)
  assert.equal(paused.templateApplication.rulesVerified, false)
  mode = 'resume'
  calls = 0
  const continued = await request(mixedPath, { message: '保留原页面并继续', revision: 1,
    resumeTemplateTaskId: paused.taskId, templateDecisions: [], templatePageDecision: 'skip' })
  const final = event(await continued.text(), 'task_result')
  if (modelError) throw modelError
  assert.equal(final.templateApplication.rulesVerified, true)
  assert.deepEqual((await json(mixedPath + '/validate')).data.sections.map(section => section.page.orientation),
    ['landscape', 'portrait'])
})
