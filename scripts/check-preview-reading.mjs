// Offline browser regression: real Studio/Worker/SDK, synthetic DOCX and local model.
import { documentModelDelta } from '../test/helpers/document-model-tools.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { documentFixture, richParagraph } from '../test/helpers/docx-fixture.mjs'

const staticRoot = resolve(process.argv[2] || 'dist')
await readFile(join(staticRoot, 'index.html'))
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const root = await mkdtemp(join(process.env.QA_SCRATCH_DIR || tmpdir(), 'docx-reading-'))
const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const viewport = '[data-testid="docx-editor-scroll"]'
const listen = async server => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}
const gate = () => ({ requested: Promise.withResolvers(), deliver: Promise.withResolvers() })
const fixture = large => documentFixture(Array.from({ length: large ? 1200 : 168 }, (_, index) =>
  richParagraph(`Fixture-${index}: ` + (large
    ? 'Large fixture layout sample with multi-line paragraphs and no external assets. '.repeat(9)
    : 'Layout and pagination example. '.repeat(index % 7 + 1))),
).join(''))

let run, app, browser
const model = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const { messages } = JSON.parse(Buffer.concat(chunks))
  const wrote = messages.some(message => message.role === 'tool')
  const operation = run.reflow
    ? { scope: 'indices', indices: Array.from({ length: 48 }, (_, i) => i), font: { size: 28 } }
    : { scope: 'indices', indices: [0], paragraph: { alignment: 'Centered' } }
  const delta = wrote ? { role: 'assistant', content: '合成测试结束。' } : {
    role: 'assistant', tool_calls: [{ index: 0, id: 'synthetic-format', type: 'function', function: {
      name: 'apply_formatting', arguments: JSON.stringify({ revision: 1, operations: [operation] }),
    } }],
  }
  const frame = (delta, finish_reason) => `data: ${JSON.stringify({
    id: 'local', object: 'chat.completion.chunk', created: 1, model: 'test', choices: [{ index: 0, delta:documentModelDelta(delta), finish_reason }],
  })}\n\n`
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(delta, null) + frame({}, wrote ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n')
})

async function observe(page) {
  await page.evaluate(selector => {
    const original = document.querySelector(selector)
    const frame = original.closest('.editor-frame')
    const errors = new Set()
    let running = true, monitor = false, holds = 0
    const visibleFragments = (host, top, bottom) => [...host.querySelectorAll('.docx-paragraph-fragment')].filter(el => {
      const box = el.getBoundingClientRect()
      return box.bottom > top + 1 && box.top < bottom && box.height > 1 && /Fixture-\d+/.test(el.textContent)
    })
    const inspect = (anchor) => {
      const scroll = document.querySelector(selector)
      if (!scroll || scroll !== original) { errors.add('replaced scroll container'); return null }
      const box = scroll.getBoundingClientRect()
      const hold = frame.querySelector('.studio-draft-viewport-hold')
      const candidates = visibleFragments(hold || scroll, box.top, box.bottom)
      const first = candidates[0]
      if (monitor) {
        if (!first) errors.add('painted frame has no readable paragraph')
        if ([...frame.querySelectorAll('.editor-loading, .docx-editor__loading-spinner')].some(el =>
          el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility === 'visible')) errors.add('visible loading indicator')
        if (hold) {
          holds++
          if (!hold.inert || hold.getAttribute('aria-hidden') !== 'true' || hold.children.length > 3) errors.add('invalid viewport hold')
          const livePaper = hold.querySelector('.docx-page')
          if (!livePaper || getComputedStyle(livePaper).backgroundColor === 'rgba(0, 0, 0, 0)') errors.add('transparent preview paper')
        }
      }
      const run = first && [...first.querySelectorAll('.docx-line')].find(line =>
        line.getBoundingClientRect().bottom > box.top + 1)?.querySelector('[data-start]')
      const label = first?.textContent.match(/Fixture-\d+/)?.[0]
      const target = anchor && [...scroll.querySelectorAll('.docx-paragraph-fragment')].find(el =>
        el.textContent.startsWith(`${anchor.first}:`))
      const targetRun = target && [...target.querySelectorAll('[data-start][data-end]')].find(el =>
        Number(el.dataset.start) <= anchor.offset && anchor.offset < Number(el.dataset.end))
      const line = (anchor ? targetRun : run)?.closest('.docx-line')
      return { y: scroll.scrollTop, first: label, offset: Number(run?.dataset.start),
        top: line ? Math.round(line.getBoundingClientRect().top - box.top) : null,
        pages: scroll.querySelectorAll('.docx-page[data-page-index]').length }
    }
    function sample() { if (running) { inspect(); requestAnimationFrame(sample) } }
    requestAnimationFrame(sample)
    window.previewReadingProbe = {
      start: () => { monitor = true; return inspect() },
      read: inspect,
      finish: anchor => { const view = inspect(anchor); running = false; return { ...view, holds, errors: [...errors] } },
    }
  }, viewport)
}

try {
  Object.assign(process.env, {
    DOCX_DATA_DIR: root,
    MODEL_API_KEY: 'synthetic-only', MODEL_BASE_URL: (await listen(model)) + '/v1', MODEL_ID: 'test',
  })
  const { createApiMiddleware } = await import('../server/api.mjs')
  const serve = createApiMiddleware({ staticRoot })
  app = createServer((req, res) => {
    if (req.url !== run?.file) return serve(req, res)
    const { requested, deliver } = run
    requested.resolve()
    void deliver.promise.then(() => serve(req, res))
  })
  const origin = await listen(app)
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ['--disable-background-networking'] })

  let largeBase
  for (const scenario of ['no-follow', 'wheel-reflow', 'large-reflow', 'large-wheel-handoff']) {
    const large = scenario.startsWith('large')
    run = { ...gate(), reflow: scenario !== 'no-follow' }
    const name = `${scenario}.docx`
    const uploaded = await fetch(`${origin}/api/documents?name=${name}`, { method: 'POST', headers: { 'content-type': mime }, body: fixture(large) })
    assert.equal(uploaded.status, 201)
    const { id } = await uploaded.json()
    run.file = `/api/documents/${id}/file`
    const page = await browser.newPage({ viewport: { width: 1360, height: 860 } })
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
    await page.goto(origin)
    await page.locator(`.sidebar-doc-btn[title="${name}"]`).click()
    const scroll = page.locator(viewport)
    await scroll.locator('.docx-page').nth(large ? 205 : 3).waitFor({ state: 'attached' })
    await scroll.evaluate(el => { el.scrollTop = 2500 })
    await observe(page)
    await page.getByRole('textbox', { name: '输入排版要求', exact: true }).fill('调整示例文稿中的选定段落格式。')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    const timeout = setTimeout(() => run.requested.reject(new Error('No committed preview fetch')), 15000)
    await run.requested.promise.finally(() => clearTimeout(timeout))
    const box = await scroll.boundingBox()
    await page.mouse.move(box.x + box.width * .6, box.y + box.height * .5)
    if (scenario !== 'no-follow') {
      await page.mouse.wheel(0, 825)
      await page.waitForFunction(() => window.previewReadingProbe.read()?.y === 3325)
    }
    const before = await page.evaluate(() => window.previewReadingProbe.start())
    assert.ok(before.y >= 2500 && before.first)
    run.deliver.resolve()
    if (scenario === 'large-wheel-handoff') {
      await page.waitForFunction(selector => document.querySelector('.studio-draft-viewport-hold') &&
        document.querySelector(selector)?.querySelectorAll('.docx-page[data-page-index]').length < 210, viewport)
      await page.mouse.wheel(0, 480)
      await page.waitForFunction(selector => document.querySelector(selector)?.scrollTop >= 3800, viewport)
    }
    await page.waitForFunction(() => performance.getEntriesByName('studio:first-saved-draft-loaded').length > 0, null, { timeout: 20000 })
    await page.locator('.editor-processing-bar').waitFor({ state: 'detached', timeout: 15000 })
    const after = await page.evaluate(anchor => window.previewReadingProbe.finish(anchor), before)
    assert.deepEqual(after.errors, [], scenario)
    if (scenario !== 'large-wheel-handoff') {
      assert.equal(after.first, before.first, scenario)
      assert.ok(before.top !== null && after.top !== null && Math.abs(after.top - before.top) <= 2,
        `${scenario}: reading line moved (${before.top} -> ${after.top})`)
    }
    if (scenario === 'large-reflow') largeBase = after.y
    if (scenario === 'large-wheel-handoff') assert.ok(Math.abs(after.y - largeBase - 480) <= 2,
      `wheel during handoff must move the restored viewport: ${largeBase} -> ${after.y}`)
    if (large) assert.ok(after.holds > 0, 'the deferred large refresh must exercise the handoff')
    if (run.reflow) assert.ok(after.pages > before.pages, scenario)
    await page.locator('.studio-draft-viewport-hold').waitFor({ state: 'detached' })
    await page.locator('.is-draft-handoff').waitFor({ state: 'detached' })
    await page.mouse.wheel(0, 240)
    await page.waitForFunction(y => window.previewReadingProbe.read().y > y, after.y)

    const saved = await fetch(`${origin}${run.file}?revision=2`)
    assert.equal(saved.status, 200)
    assert.equal(saved.headers.get('x-document-revision'), '2')
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '导出', exact: true }).click()])
    assert.deepEqual(await readFile(await download.path()), Buffer.from(await saved.arrayBuffer()))
    assert.deepEqual(pageErrors, [])
    console.log(JSON.stringify({ scenario, before, after, exportExact: true }))
    await page.close()
  }
} finally {
  run?.deliver.resolve()
  await browser?.close()
  for (const server of [app, model]) if (server?.listening) {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
