// Offline synthetic regression: no API, working document or model access.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve, join, extname } from 'node:path'
import { zipSync } from 'fflate'
import { floatingPictureFixture } from '../test/helpers/floating-picture-fixture.mjs'
import { unpack, xml, W } from '../server/document/package.mjs'
import { encodeXml } from '../server/document/word-parts.mjs'
import { flowObjects } from '../server/document/objects/object-flow.mjs'

const root = resolve(process.argv[2] || 'dist')
const { chromium } = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const source = flowObjects(floatingPictureFixture(), {
  scope: 'floatingObjects', objectLayout: 'inlinePicture', objectIndices: [0, 1],
}).bytes
const cases = [{}, { flipH: '1' }, { flipV: '1' }, { flipH: '1', flipV: '1' },
  { rot: '5400000' }, { rot: '1800000', flipH: '1' }]
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true })
try {
  let bytes
  const page = await browser.newPage({ viewport: { width: 1440, height: 1800 }, serviceWorkers: 'block' })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== 'http://127.0.0.1' || route.request().method() !== 'GET') return route.abort()
    if (url.pathname === '/__visual-document.docx') return route.fulfill({ body: bytes })
    if (url.pathname !== '/test/fixtures/browser-preview.html' && !/^\/assets\/[\w.-]+$/u.test(url.pathname)) return route.abort()
    const body = await readFile(join(root, url.pathname)).catch(() => null)
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
    return body ? route.fulfill({ body, contentType: types[extname(url.pathname)] || 'application/octet-stream' }) : route.abort()
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  for (const attrs of cases) {
    const parts = unpack(source), doc = xml(parts['word/document.xml'])
    const drawing = doc.getElementsByTagNameNS(W, 'drawing')[0]
    const transform = drawing.getElementsByTagNameNS(A, 'xfrm')[0]
    assert.ok(transform)
    for (const [key, value] of Object.entries(attrs)) transform.setAttribute(key, value)
    parts['word/document.xml'] = encodeXml(doc)
    bytes = Buffer.from(zipSync(parts))
    await page.goto('http://127.0.0.1/test/fixtures/browser-preview.html')
    await page.waitForFunction(() => window.visualPagination?.()?.pages > 0).catch(async error => {
      console.error(JSON.stringify({ attrs, errors, readiness: await page.evaluate(() => window.visualReadiness?.()) }))
      throw error
    })
    await page.locator('.docx-page[data-page-index="0"] .docx-drawing-image').first().waitFor()
    for (const zoom of [1, 0.75]) {
      const result = await page.evaluate(async zoom => {
        const sheet = document.querySelector('.docx-page[data-page-index="0"]')
        sheet.style.zoom = String(zoom)
        const image = sheet.querySelector('.docx-drawing-image')
        await image.decode()
        const stage = image.closest('.docx-drawing-transform-stage')
        const frame = stage.parentElement
        const a = stage.getBoundingClientRect(), b = frame.getBoundingClientRect()
        const matrix = new DOMMatrix(getComputedStyle(stage).transform)
        const width = parseFloat(getComputedStyle(frame).width), height = parseFloat(getComputedStyle(frame).height)
        return { dx: a.x + a.width / 2 - b.x - b.width / 2, dy: a.y + a.height / 2 - b.y - b.height / 2,
          width: a.width, expectedWidth: (Math.abs(matrix.a) * width + Math.abs(matrix.c) * height) * zoom,
          determinant: matrix.a * matrix.d - matrix.b * matrix.c }
      }, zoom)
      assert.ok(Math.abs(result.dx) < 0.1 && Math.abs(result.dy) < 0.1, JSON.stringify({ attrs, zoom, result }))
      assert.ok(Math.abs(result.width - result.expectedWidth) < 0.1)
      // Core fits rotated content into its frame; only reflection parity is invariant.
      const reflected = (attrs.flipH === '1') !== (attrs.flipV === '1')
      assert.ok(Number.isFinite(result.determinant) && Math.abs(result.determinant) > 0.01)
      assert.equal(result.determinant < 0, reflected, JSON.stringify({ attrs, zoom, result }))
    }
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: true, transforms: cases.length, displayScales: 2 }))
} finally { await browser.close() }
