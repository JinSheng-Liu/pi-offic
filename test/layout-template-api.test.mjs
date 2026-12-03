import { declaredDocumentOperations, documentModelDelta } from './helpers/document-model-tools.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { documentFixture, paragraph, paragraphDocument, richParagraph } from './helpers/docx-fixture.mjs'
import { unpack } from '../server/document/package.mjs'
import { createHash } from 'node:crypto'

const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const close = server => {
  server.closeAllConnections()
  return new Promise(resolve => server.close(resolve))
}

function sseResponse(response, tool, args, content = '已读取规则回执。') {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const delta = tool ? {
    role: 'assistant',
    tool_calls: [{ index: 0, id: `call-${tool}`, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }],
  } : { role: 'assistant', content }
  for (const [value, finish] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) {
    response.write(`data: ${JSON.stringify({ id: 'template-test', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta: documentModelDelta(value), finish_reason: finish }] })}\n\n`)
  }
  response.end('data: [DONE]\n\n')
}

function event(text, name) {
  const frame = text.split('\n\n').find(item => item.startsWith(`event: ${name}\n`))
  return frame && JSON.parse(frame.split('\ndata: ')[1])
}

test('template extraction consults the configured model on unresolved excerpts and validates its evidence', { timeout: 20000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-extract-api-'))
  const modelRequests = []
  const spec = '论文的正文统一采用仿宋小四'
  let fail = false
  const model = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    modelRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    if (fail) {
      res.writeHead(503)
      res.end('unavailable')
      return
    }
    sseResponse(res, null, null, JSON.stringify([
      { id: 1, role: 'body', quote: spec },
      { id: 1, role: 'heading2', quote: spec },
      { id: 1, role: 'body', quote: '正文使用 90 磅' },
    ]))
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const previous = { DOCX_DATA_DIR: process.env.DOCX_DATA_DIR, MODEL_API_KEY: process.env.MODEL_API_KEY, MODEL_BASE_URL: process.env.MODEL_BASE_URL }
  process.env.DOCX_DATA_DIR = root
  process.env.MODEL_API_KEY = 'template-extract-test-placeholder'
  process.env.MODEL_BASE_URL = 'http://127.0.0.1:' + model.address().port + '/v1'
  let app
  t.after(async () => {
    if (app) await close(app)
    await close(model)
    await rm(root, { recursive: true, force: true })
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const { startServer } = await import('../server/api.mjs?templateSpecification')
  app = startServer({ port: 0, staticRoot: null })
  await once(app, 'listening')
  const base = 'http://127.0.0.1:' + app.address().port + '/api/templates/'
  const source = paragraphDocument(['排版规范', spec, '本段仅为传输边界占位内容。', '一级标题用黑体三号。'])
  const extract = (path, body=source) => fetch(base + path, { method: 'POST', headers: { 'content-type': docxType }, body })
  const draft = await extract('extract-draft?name=snippets.docx')
  assert.equal(draft.status, 200)
  const result = await draft.json()
  assert.equal(result.rules.body.font.name, '仿宋')
  assert.equal(result.rules.body.font.size, 12)
  assert.equal(result.rules.heading1.font.size, 16)
  assert.equal(result.rules.heading2, undefined)
  assert.equal(modelRequests.length, 1)
  assert.equal(modelRequests[0].tools?.length ?? 0, 0)
  const excerpts = JSON.parse(modelRequests[0].messages.find(message => message.role === 'user').content)
  assert.deepEqual(excerpts.map(item => item.text), [spec])

  const local = await extract('extract-local-sample?name=private.docx')
  assert.equal(local.status,200)
  const sample = await local.json()
  assert.equal(sample.rules.heading1.font.size,16)
  assert.ok(sample.omitted > 0)
  assert.deepEqual(Object.keys(sample).sort(),['name','omitted','requirementDetails','rules','unresolvedRequirements'])
  assert.equal(typeof sample.requirementDetails, 'object')
  assert.ok(sample.unresolvedRequirements.length > 0)
  assert.doesNotMatch(JSON.stringify(sample),/论文的正文统一采用仿宋小四/u)
  assert.equal(modelRequests.length,1)
  assert.deepEqual((await (await fetch(base.slice(0,-1))).json()).templates,[])

  const layoutSample = documentFixture(richParagraph('季度报告','<w:pStyle w:val="Title"/>') +
    richParagraph('Prepared by: SAMPLE','<w:jc w:val="center"/>') +
    richParagraph('','<w:sectPr/>') + richParagraph('正文采用宋体12磅'))
  const localLayout = await extract('extract-local-sample?name=report.docx',layoutSample)
  assert.equal(localLayout.status,200)
  const draftWithLayout = await localLayout.json()
  assert.equal(draftWithLayout.frontMatterSource,createHash('sha256').update(layoutSample).digest('hex'))
  const save = await fetch(base.slice(0,-1),{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'报告',rules:{body:{font:{size:12}}},frontMatterSource:draftWithLayout.frontMatterSource})})
  assert.equal(save.status,201)
  const savedLayout = await save.json()
  const update = await fetch(base+savedLayout.id,{method:'PUT',headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'报告修订',rules:savedLayout.rules,version:savedLayout.version})})
  assert.equal(update.status,200)
  assert.equal((await update.json()).frontMatterSource,draftWithLayout.frontMatterSource)

  fail = true
  const saved = await extract('extract?name=fallback.docx')
  assert.equal(saved.status, 201)
  const fallback = await saved.json()
  assert.equal(fallback.rules.heading1.font.size, 16)
  assert.notEqual(fallback.rules.body.font.name, '仿宋')
  assert.ok(fallback.issues.some(issue => issue.state === 'unavailable' && issue.reason.includes(spec)))
  assert.equal(modelRequests.length, 2)
})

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
      const names = declaredDocumentOperations(tools).map(op => op.name)
      if (mode === 'normal') {
        assert.ok(names.includes('apply_formatting'))
        assert.ok(!names.includes('apply_layout_template'))
        return sseResponse(res)
      }
      assert.deepEqual(names.sort(), ['analyze_formatting', 'apply_layout_template', 'inspect_document', 'read_task_report', 'read_task_request', 'verify_formatting'])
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
  process.env.DOCX_DATA_DIR = root
  process.env.MODEL_API_KEY = 'template-test-placeholder'
  process.env.MODEL_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`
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
  assert.equal((await json(path + '/pause', 'POST')).status, 202)
  const cancelled = event(await stream, 'task_result')
  assert.equal(cancelled.state, 'paused')
  assert.equal(cancelled.currentRevision, 2)
  assert.equal(cancelled.templateApplication.rulesVerified, false)
  mode = 'second'
  calls = 0
  const other = await createDocument(['另一个文档的正文。'])
  const second = await request(other, { message: '按模板排版', revision: 1, template: { id: template.id, version: 1 } })
  const checked = event(await second.text(), 'task_result')
  if (modelError) throw modelError
  assert.equal(checked.templateApplication.rulesVerified, true)
  assert.equal(checked.state, 'complete')
  assert.equal((await json(other)).data.activeTask, null)
  assert.equal((await json(other + '/validate')).data.paragraphs[0].font.size, 13)

  calls = 0
  const requirements = paragraphDocument(['正文（宋体，小四）', '正文固定行距 20 磅。', '正文固定行距 25 磅。'])
  const extraction = await fetch(base + '/templates/extract-local-sample?name=sample.docx', { method:'POST', headers:{'content-type':docxType}, body:requirements })
  assert.equal(extraction.status,200)
  const sample = await extraction.json()
  assert.ok(sample.unresolvedRequirements.length>0)
  assert.equal(sample.rules.body.font.size,12)
  const samplePath = await createDocument(['可明确归类的测试正文。'])
  const responseWithGap = await request(samplePath,{message:'按样板校排',revision:1,sampleTemplate:sample})
  const sampleEvents = await responseWithGap.text()
  const partial = event(sampleEvents,'task_result')
  assert.equal(calls, 0)
  assert.match(sampleEvents, /正在定位文档和样板规则/u)
  assert.match(sampleEvents, /"state":"running","summary":"正在回读格式"/u)
  assert.match(sampleEvents, /"state":"running","name":"apply_formatting"/u)
  assert.match(sampleEvents, /"state":"complete","name":"apply_formatting".*已核对/u)
  if(modelError)throw modelError
  assert.equal(partial.state,'partial')
  assert.equal(partial.templateApplication.rulesVerified,false)
  assert.ok(partial.templateApplication.unresolvedRequirements.some(item=>item.includes('行距')))
  assert.equal(partial.currentRevision,2)
  assert.equal((await json(samplePath+'/validate')).data.paragraphs[0].font.size,12)
  assert.equal((await json(samplePath+'/chat')).data.templateResult.templateApplication.rulesVerified,false)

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
  assert.equal(metadata.activeTask, null)
  assert.ok(!('rollbackTaskId' in metadata))
  assert.deepEqual(completed.committedRevisions.map(step => step.revision), [2, 3])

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

  const beforeDraft = (await json('/templates')).data.templates
  const draftUpload = await fetch(base + '/templates/extract-draft?name=sample.docx', {
    method: 'POST', headers: { 'content-type': docxType }, body: paragraphDocument(['可复用的样板正文。']),
  })
  assert.equal(draftUpload.status, 200)
  const draft = await draftUpload.json()
  assert.deepEqual(draft.rules, uploaded.rules)
  assert.equal(draft.id, undefined)
  const currentDraft = await json('/templates/extract-draft', 'POST', { documentId: mixedId, revision: 1 })
  assert.equal(currentDraft.status, 200)
  assert.deepEqual(currentDraft.data.source, { documentId: mixedId, revision: 1 })
  assert.deepEqual((await json('/templates')).data.templates, beforeDraft)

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
  assert.equal(paused.currentRevision, 2)
  assert.equal(paused.templateApplication.results.find(rule=>rule.id==='body').state,'addressed')
  assert.equal(paused.templateApplication.pageConflict.canApply, true)
  assert.equal(paused.templateApplication.rulesVerified, false)
  assert.equal(paused.state, 'partial')
  assert.ok((await json(mixedPath)).data.activeTask)
  mode = 'resume'
  calls = 0
  const continued = await request(mixedPath, { message: '保留原页面并继续', revision: paused.currentRevision,
    resumeTemplateTaskId: paused.taskId, templateDecisions: [], templatePageDecision: 'skip' })
  const final = event(await continued.text(), 'task_result')
  if (modelError) throw modelError
  assert.equal(final.templateApplication.rulesVerified, true)
  assert.deepEqual((await json(mixedPath + '/validate')).data.sections.map(section => section.page.orientation),
    ['landscape', 'portrait'])

  const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')
  const fields = '<w:spacing w:line="360" w:lineRule="auto"/>'
  const font = '<w:sz w:val="21"/>'
  const fixture = documentFixture(paragraph('硕士学位论文')
    + richParagraph('分类号：             \t\t学校代码：       12345', fields, font)
    + richParagraph('密级：             \t\t学\t号：       00987654321', fields, font)
    + heading('目录') + heading('插图')
    + '<w:sdt><w:sdtContent><w:p><w:r><w:t>图 1-1：示例</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>19</w:t></w:r></w:p></w:sdtContent></w:sdt>'
    + heading('第一章 绪论') + paragraph('正文原文。') + paragraph('图 1-1：示例'))
  const thesis = await fetch(base + '/documents', {method:'POST',headers:{'content-type':docxType},body:fixture})
  assert.equal(thesis.status,201)
  const thesisPath = `/documents/${(await thesis.json()).id}`
  const sampleTemplate = {name:'合成学校规则',omitted:0,rules:{body:{font:{size:12}}}}
  const denied = await request(thesisPath, { revision:1,sampleTemplate,message:'按样板排版。封面不改。修复封面字段断行。' })
  assert.equal(denied.status,422)
  assert.equal((await json(thesisPath)).data.revision,1)
  calls = 0
  const applied = await request(thesisPath, { revision:1,sampleTemplate,message:'按样板排版。更新图表清单页码。' })
  assert.equal(applied.status,200)
  const outcome = event(await applied.text(),'task_result')
  if (modelError) throw modelError
  assert.equal(outcome.state,'complete')
  assert.equal(outcome.templateApplication.rulesVerified,true)
  for(const id of ['body','captionListPages'])assert.equal(outcome.templateApplication.results.find(r=>r.id===id)?.state,'addressed')
  const downloaded=await fetch(base+thesisPath+`/file?revision=${outcome.currentRevision}`)
  assert.equal(downloaded.status,200)
  const main=Buffer.from(unpack(Buffer.from(await downloaded.arrayBuffer()))['word/document.xml']).toString()
  assert.match(main,/>学<\/w:t><w:tab\/><w:t>号：/u)
  assert.match(main,/PAGEREF PiCaptionPage\d+ /u)
  assert.doesNotMatch(main,/>19<\/w:t>/u)
})
