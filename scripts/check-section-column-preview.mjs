// Local-only geometry and export regression; no model or real documents.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { openBrowserPreviewWorkspace } from './browser-preview-workspace.mjs'
import { documentFixture, richParagraph } from '../test/helpers/docx-fixture.mjs'

const dist = resolve(process.argv[2] || 'dist')
const types = { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }
// The following paragraphs either continue naturally or explicitly start later columns.
const lead = 'Body starts here'
const split = { scope: 'splitSection', paragraphIndex: 1, expectedText: lead }
const cover = 'Synthetic cover page'
const line = '<w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="exact"/>'
const equal = { count: 2, spacingTwips: 600, separator: true }
const unequal = { items: [{ widthTwips: 3000, spacingTwips: 600 }, { widthTwips: 5426 }], separator: true }
const reversed = { items: [{ widthTwips: 5426, spacingTwips: 600 }, { widthTwips: 3000 }], separator: true }
const triple = { items: [{ widthTwips: 2000, spacingTwips: 400 }, { widthTwips: 3026, spacingTwips: 600 }, { widthTwips: 3000 }], separator: true }
const body = 'Column sentence to check visible line wrapping. '.repeat(8)
const cases = [
  { name: 'single', offsets: [0], widths: [9026], separators: [] },
  { name: 'equal', columns: equal, offsets: [0, 4813], widths: [4213, 4213], separators: [4513] },
  { name: 'unequal', columns: unequal, offsets: [0, 3600], widths: [3000, 5426], separators: [3300] },
  { name: 'reversed', columns: reversed, offsets: [0, 6026], widths: [5426, 3000], separators: [5726] },
  { name: 'triple', columns: triple, offsets: [0, 2400, 6026], widths: [2000, 3026, 3000], separators: [2200, 5726] },
  { name: 'natural', columns: unequal, offsets: [0, 3600], widths: [3000, 5426], separators: [3300], natural: true },
]

function makeFixture({ widths, natural }) {
  const p = text => richParagraph(text, line)
  const content = natural
    ? Array.from({ length: 40 }, (_, index) => p(`Natural paragraph ${index + 1}`)).join('')
    : p(body) + widths.slice(1).map((_, index) => p(`\u000eColumn marker ${index + 2}`) + p(body)).join('')
  return documentFixture(p(cover) + p(lead) + content)
}

async function measure(page, fixture) {
  const bounds = await page.evaluate(({ cover, lead, natural }) => {
    const sections = [...document.querySelectorAll('.docx-page')]
    const blocks = outer => [...outer.querySelectorAll('.docx-paragraph-fragment')]
    const hasText = (outer, text) => blocks(outer).some(block => block.textContent.trim() === text)
    const front = sections.find(section => hasText(section, cover))
    const target = sections.find(section => hasText(section, lead))
    if (!front || !target) return null
    const shell = target.getBoundingClientRect()
    const unit = shell.width / 11906 // Normalize screen pixels to fixture twips, even if the editor is zoomed.
    const x = (element, origin = shell) => Math.round((element.getBoundingClientRect().left - origin.left) / unit)
    const marks = blocks(target).filter(block => /^(Body starts here|Column marker \d+|Natural paragraph \d+)$/u.test(block.textContent.trim()))
    const groups = new Map()
    for (const mark of marks) {
      const pos = x(mark)
      const group = groups.get(pos) || []
      group.push(mark.textContent.trim())
      groups.set(pos, group)
    }
    const first = groups.keys().next().value
    const textFragments = blocks(target).filter(block => block.textContent.startsWith('Column sentence'))
    return {
      pages: [front, target].map(section => Number(section.dataset.pageIndex) + 1),
      coverX: x(blocks(front).find(block => block.textContent.trim() === cover), front.getBoundingClientRect()),
      firstX: first,
      offsets: [...groups.keys()].map(pos => pos - first),
      // Measure rendered line fragments, not parsed column metadata.
      lineWidths: textFragments.map(block => [...block.querySelectorAll('.docx-line')].map(line => {
        const range = document.createRange(); range.selectNodeContents(line)
        return Math.round(range.getBoundingClientRect().width / unit)
      })),
      separators: [...target.querySelectorAll('.docx-column-separator')].map(element => x(element) - first),
      ...(natural && { natural: [...groups.values()].flat().filter(text => text.startsWith('Natural paragraph')) }),
    }
  }, { cover, lead, natural: fixture.natural === true })
  assert.ok(bounds, `${fixture.name}: cover and body must be visible in the preview DOM`)
  assert.deepEqual(bounds.pages, [1, 2], fixture.name)
  const near = (actual, expected, label) => {
    assert.equal(actual.length, expected.length, `${fixture.name}: ${label} count`)
    expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) <= 24,
      `${fixture.name}: ${label} ${index + 1}: ${actual[index]} vs ${value} twips`))
  }
  near([bounds.coverX, bounds.firstX], [1440, 1440], 'left margin')
  near(bounds.offsets, fixture.offsets, 'column start')
  near(bounds.separators, fixture.separators, 'separator center')
  if (fixture.natural) {
    assert.deepEqual(bounds.natural, Array.from({ length: 40 }, (_, index) => `Natural paragraph ${index + 1}`))
  } else {
    assert.equal(bounds.lineWidths.length, fixture.widths.length, `${fixture.name}: line groups`)
    const max = bounds.lineWidths.map(lines => Math.max(...lines))
    fixture.widths.forEach((width, index) => assert.ok(max[index] > width * 0.65 && max[index] <= width + 32,
      `${fixture.name}: rendered lines do not fill and fit column ${index + 1}: ${max[index]} vs ${width}`))
  }
  return bounds
}

const workspace = await openBrowserPreviewWorkspace(dist, 'docx-column-preview-')
const base = workspace.origin
try {
  const browser = await workspace.launchBrowser()
  for (const fixture of cases) {
    const fileName = `synthetic-columns-${fixture.name}.docx`
    const source = makeFixture(fixture)
    const upload = await fetch(`${base}/api/documents?name=${fileName}`, { method: 'POST', headers: types, body: source })
    assert.equal(upload.status, 201)
    const { id } = await upload.json()
    const url = `${base}/api/documents/${id}`
    const operation = fixture.columns ? { ...split, columns: fixture.columns } : split
    const saved = await fetch(`${url}/format`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision: 1, operations: [operation] }) })
    assert.equal(saved.status, 200, await saved.clone().text())
    assert.equal((await saved.json()).document.revision, 2)
    const file = await fetch(`${url}/file?revision=2`)
    assert.equal(file.status, 200)
    const bytes = Buffer.from(await file.arrayBuffer())
    assert.ok(!bytes.equals(source), `${fixture.name}: structure changed`)
    const page = await browser.newPage({ viewport: { width: 1440, height: 1240 }, serviceWorkers: 'block', acceptDownloads: true })
    try {
      await page.route('**/*', route => {
        const requested = route.request().url()
        if (requested === `${base}/__visual-document.docx`) return route.fulfill({ body: bytes, headers: types })
        return requested.startsWith(`${base}/`) ? route.continue() : route.abort()
      })
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`${base}/test/fixtures/browser-preview.html`)
      await page.getByText(cover, { exact: true }).waitFor()
      await page.waitForFunction(() => window.revealVisualPage?.(2))
      await page.getByText(lead, { exact: true }).waitFor()
      const preview = await measure(page, fixture)
      let exportExact
      if (fixture.name === 'unequal') {
        await page.goto(base)
        await page.locator(`.sidebar-doc-btn[title="${fileName}"]`).click()
        await page.getByText(lead, { exact: true }).waitFor()
        const workspace = await measure(page, fixture)
        assert.deepEqual(workspace.pages, preview.pages)
        const [download] = await Promise.all([page.waitForEvent('download'),
          page.locator('.doc-topbar-right').getByRole('button', { name: '导出', exact: true }).click()])
        exportExact = (await readFile(await download.path())).equals(bytes)
        assert.ok(exportExact, 'browser export differs from saved revision')
      }
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({ fixture: fixture.name, pages: preview.pages, offsetsTwips: preview.offsets,
        separatorsTwips: preview.separators, widestLinesTwips: preview.lineWidths.map(lines => Math.max(...lines)),
        ...(fixture.natural && { naturalParagraphs: preview.natural.length }), ...(exportExact !== undefined && { exportExact }) }))
    } finally { await page.close() }
  }
} finally {
  await workspace.close()
}
