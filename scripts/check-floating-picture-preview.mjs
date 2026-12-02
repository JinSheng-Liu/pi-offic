// Synthetic, offline browser acceptance for a saved floating picture; no screenshot capture.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { openBrowserPreviewWorkspace } from './browser-preview-workspace.mjs'
import { floatingPictureFixture, pictureName } from '../test/helpers/floating-picture-fixture.mjs'

const staticRoot = resolve(process.argv[2] || 'dist')
const contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const fileName = 'synthetic-picture-preview.docx'

async function measure(page, index) {
  const sheet = page.locator(`.docx-page[data-page-index="${index}"]`)
  await sheet.locator('img').waitFor({timeout:8000}).catch(async error=>{
    console.log(await page.evaluate(()=>({images:[...document.querySelectorAll('img,image,[class*="drawing"],[class*="float"]')].slice(0,25).map(e=>({tag:e.tagName,cls:e.getAttribute('class'),page:e.closest('.docx-page')?.dataset.pageIndex,box:[e.getBoundingClientRect().width,e.getBoundingClientRect().height],href:!!e.getAttribute('href')})),pages:document.querySelectorAll('.docx-page').length})))
    throw error
  })
  await page.waitForFunction(i => {
    const img = document.querySelector(`.docx-page[data-page-index="${i}"] img`)
    return img?.complete && img.naturalWidth > 0
  }, index)
  return sheet.evaluate(content => {
    const page = content.getBoundingClientRect()
    const unit = page.width / 11907
    const box = element => {
      const rect = element.getBoundingClientRect()
      return { x: Math.round((rect.left-page.left)/unit), y: Math.round((rect.top-page.top)/unit),
        right: Math.round((rect.right-page.left)/unit), bottom: Math.round((rect.bottom-page.top)/unit) }
    }
    const images = [...content.querySelectorAll('img')].map(box)
    const fragments = [...content.querySelectorAll('.docx-paragraph-fragment')]
    const body = fragments.find(block => block.textContent.startsWith('This synthetic paragraph'))
    const lines = [...(body?.querySelectorAll('.docx-line') || [])].map(line => {
      const range = document.createRange()
      range.selectNodeContents(line)
      return box(range)
    })
    return { images, lines, captions: fragments.map(block => block.textContent.trim()).filter(text => /^图[12]/u.test(text)) }
  })
}

const previewWorkspace = await openBrowserPreviewWorkspace(staticRoot, 'docx-picture-preview-')
const base = previewWorkspace.origin
try {
  const upload = await fetch(`${base}/api/documents?name=${fileName}`, { method: 'POST', headers: { 'content-type':contentType }, body:floatingPictureFixture() })
  assert.equal(upload.status, 201)
  const { id } = await upload.json()
  const url = `${base}/api/documents/${id}`
  const read = async revision => {
    const file = await fetch(`${url}/file?revision=${revision}`)
    assert.equal(file.status, 200)
    return Buffer.from(await file.arrayBuffer())
  }
  let bytes = await read(1)
  const browser = await previewWorkspace.launchBrowser()
  const page = await browser.newPage({ viewport:{width:1440,height:1240}, serviceWorkers:'block', acceptDownloads:true })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === `${base}/__visual-document.docx`) return route.fulfill({ body:bytes, contentType })
    return url.startsWith(`${base}/`) ? route.continue() : route.abort()
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const preview = async () => {
    await page.goto(`${base}/test/fixtures/browser-preview.html`)
    const first = await measure(page, 0)
    await page.waitForFunction(() => window.revealVisualPage?.(2))
    return [first, await measure(page, 1)]
  }
  const [before, neighborBefore] = await preview()
  const saved = await fetch(`${url}/format`, { method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({revision:1,operations:[{scope:'floatingObjects',objectLayout:'rightSquare',objectIndices:[0],expectedName:pictureName}]}) })
  assert.equal(saved.status, 200, await saved.clone().text())
  assert.equal((await saved.json()).document.revision, 2)
  bytes = await read(2)
  const [after, neighborAfter] = await preview()
  assert.equal(before.images.length, 1)
  assert.equal(after.images.length, 1)
  assert.equal(neighborAfter.images.length, 1)
  assert.deepEqual(neighborAfter, neighborBefore)
  assert.deepEqual(after.captions, ['图1 目标图题注'])
  assert.deepEqual(neighborAfter.captions, ['图2 对照图题注'])
  const [original] = before.images, [image] = after.images
  const near = (a,b) => Math.abs(a-b) <= 24
  assert.ok(near(original.x, 1440) && near(image.right, 11907-1440), JSON.stringify({original,image}))
  assert.ok(near(image.y, original.y) && near(image.right-image.x, original.right-original.x) &&
    near(image.bottom-image.y, original.bottom-original.y), 'image size or vertical position changed')
  const beside = after.lines.filter(line => line.y < image.bottom && line.bottom > image.y)
  const below = after.lines.filter(line => line.y >= image.bottom)
  assert.ok(beside.length >= 2 && beside.every(line => line.right <= image.x-150), JSON.stringify({image,beside}))
  assert.ok(below.some(line => line.right > image.x+150), 'text did not reclaim the available width below the picture')
  assert.ok(before.lines.some(line => line.y < original.bottom && line.bottom > original.y && line.x < original.right && line.right > original.x),
    'baseline must contain unwrapped text intersecting the image')
  const resized = await fetch(`${url}/format`, { method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({revision:2,operations:[{scope:'floatingObjects',objectLayout:'resizeToWidth',objectIndices:[0],expectedName:pictureName,widthEmu:2160000}]}) })
  assert.equal(resized.status,200,await resized.clone().text())
  assert.equal((await resized.json()).document.revision,3)
  bytes = await read(3)
  const [scaled, neighborScaled] = await preview()
  assert.equal(scaled.images.length,1)
  assert.deepEqual(scaled.captions,after.captions)
  assert.deepEqual(neighborScaled,neighborAfter)
  const [larger] = scaled.images
  assert.ok(near(larger.y,image.y) && near(larger.right,image.right) && near(larger.right-larger.x,2160000/635) &&
    near(larger.bottom-larger.y,2160000/635),JSON.stringify({image,larger}))
  const scaledBeside=scaled.lines.filter(line=>line.y < larger.bottom && line.bottom > larger.y)
  assert.ok(scaledBeside.length>beside.length && scaledBeside.every(line=>line.right<=larger.x-150),'scaled picture overlaps body text')
  assert.ok(scaled.lines.some(line=>line.y>=larger.bottom && line.right>larger.x+150),'text did not resume full width after scaling')
  const submit = (revision, operation) => fetch(`${url}/format`, {method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({revision,operations:[{scope:'floatingObjects',objectIndices:[0],expectedName:pictureName,...operation}]})})
  const repeated = await fetch(`${url}/format`, {method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({revision:3,operations:[{scope:'floatingObjects',objectLayout:'resizeToWidth',objectIndices:[0],expectedName:pictureName,widthEmu:2160000}]})})
  assert.equal(repeated.status,200)
  assert.equal((await repeated.json()).document.revision,3,'same width must not create another revision')
  const top = await submit(3,{objectLayout:'topBottom'})
  assert.equal(top.status,200,await top.clone().text())
  assert.equal((await top.json()).document.revision,4)
  bytes = await read(4)
  const [topBottom, neighborTop] = await preview()
  assert.deepEqual(neighborTop,neighborScaled)
  assert.deepEqual(topBottom.captions,scaled.captions)
  assert.equal(topBottom.images.length,1)
  const [wrapped]=topBottom.images
  assert.ok(Object.keys(larger).every(key=>near(wrapped[key],larger[key])),JSON.stringify({larger,wrapped}))
  const topBeside=topBottom.lines.filter(line=>line.y<wrapped.bottom-24 && line.bottom>wrapped.y+24)
  assert.equal(topBeside.length,0,JSON.stringify({wrapped,topBeside}))
  assert.ok(topBottom.lines.some(line=>line.y>=wrapped.bottom-24 && line.right>wrapped.x+150),'text does not resume full width below the picture')
  const repeatedTop=await submit(4,{objectLayout:'topBottom'})
  assert.equal(repeatedTop.status,200)
  assert.equal((await repeatedTop.json()).document.revision,4)
  await page.goto(base)
  await page.locator(`.sidebar-doc-btn[title="${fileName}"]`).click()
  const workspace = await measure(page, 0)
  assert.equal(workspace.images.length,1)
  assert.ok(Object.keys(wrapped).every(key=>near(workspace.images[0][key],wrapped[key])), 'workspace geometry differs from the read-only preview')
  assert.ok(workspace.lines.every(line=>line.y>=workspace.images[0].bottom-24 || line.bottom<=workspace.images[0].y+24))
  const [download] = await Promise.all([page.waitForEvent('download'),
    page.locator('.doc-topbar-right').getByRole('button',{name:'导出',exact:true}).click()])
  assert.ok((await readFile(await download.path())).equals(bytes), 'export differs from current saved draft')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({revision:4, original, image, larger, wrapped, linesBeside:beside.length, linesBesideScaled:scaledBeside.length,
    linesBesideTopBottom:topBeside.length,neighborUnchanged:true,captionsPreserved:true,exportExact:true}))
} finally {
  await previewWorkspace.close()
}
