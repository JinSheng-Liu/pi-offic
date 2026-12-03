import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { format, inspect } from '../server/engine.mjs'
import { prepareNativeToc, writeNativeToc } from '../server/document/directory/native-toc.mjs'
import { documentFixture, paragraphDocument, richParagraph } from '../test/helpers/docx-fixture.mjs'

const root = await mkdtemp(join(tmpdir(), 'studio-preview-browser-'))
const text = 'The current working draft.'
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const original = paragraphDocument([text])
const candidate = async size => (await format(original,[{scope:'indices',indices:[0],font:{size}}])).bytes
const candidates = await Promise.all([candidate(18), candidate(26)])
let browser, app, chat, id, sequence = 0

function send(event, data) { chat.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) }

try {
  process.env.DOCX_DATA_DIR = root
  process.env.MODEL_API_KEY = 'candidate-preview-test'
  const {createApiMiddleware} = await import('../server/api.mjs')
  const middleware = createApiMiddleware({staticRoot:resolve(process.argv[2] || 'dist')})
  app = createServer((req,res) => {
    if (req.method === 'POST' && req.url === `/api/documents/${id}/chat`) {
      req.resume()
      chat = res
      res.writeHead(200, {'content-type':'text/event-stream'})
      send('status', {state:'running'})
      return
    }
    if (req.url === `/api/documents/${id}/candidate-preview?key=browser-test`) {
      res.writeHead(200, {'content-type':type, 'x-candidate-sequence':String(sequence)})
      return res.end(candidates[sequence - 1])
    }
    return middleware(req,res)
  }).listen(0,'127.0.0.1')
  await once(app,'listening')
  const origin = `http://127.0.0.1:${app.address().port}`
  const upload = await fetch(origin+'/api/documents?name=preview-test.docx', {method:'POST',headers:{'content-type':type},body:original})
  assert.equal(upload.status,201)
  id = (await upload.json()).id

  const {chromium} = await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true})
  const page = await browser.newPage({acceptDownloads:true})
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin)
  await page.locator('.sidebar-doc-btn[title="preview-test.docx"]').click()
  const paragraph = page.locator('.docx-page').getByText(text,{exact:true}).first()
  await paragraph.waitFor()
  const lineHeight = () => paragraph.evaluate(element=>parseFloat(element.parentElement.style.height))
  const initial = await lineHeight()
  let previous = initial
  await page.getByRole('textbox',{name:'输入排版要求',exact:true}).fill('修改正文格式')
  await page.getByRole('button',{name:'发送',exact:true}).click()
  await page.getByRole('button',{name:'暂停处理',exact:true}).waitFor()
  for (const pt of [18,26]) {
    sequence++
    const fetched = page.waitForResponse(response=>response.url().includes('/candidate-preview?key=browser-test'))
    send('candidate_preview',{id,key:'browser-test',sequence})
    assert.equal((await fetched).status(),200)
    const expected = [...candidates[sequence - 1]]
    assert.deepEqual([...(new Uint8Array(await (await fetched).body()))],expected)
    const deadline = Date.now() + 5000
    let measured
    do {
      measured = await lineHeight()
      if (measured > previous + 2) break
      await page.waitForTimeout(50)
    } while (Date.now() < deadline)
    assert.ok(measured > previous + 2, JSON.stringify({expectedPt:pt,previous,measured,errors}))
    previous = measured
    assert.equal((await fetch(`${origin}/api/documents/${id}/file`)).headers.get('x-document-revision'),'1')
    assert.equal(await page.getByRole('button',{name:'导出',exact:true}).isDisabled(),true)
  }
  send('candidate_preview',{id,key:'browser-test',ended:true})
  send('done',{state:'paused'})
  chat.end()
  await page.getByRole('button',{name:'导出',exact:true}).waitFor()
  const deadline = Date.now() + 5000
  while (await lineHeight() !== initial && Date.now() < deadline) await page.waitForTimeout(50)
  assert.equal(await lineHeight(),initial)
  const saved = await fetch(`${origin}/api/documents/${id}/file?revision=1`)
  assert.deepEqual(Buffer.from(await saved.arrayBuffer()), Buffer.from(original))

  const heading = '第一章 实际页码'
  const base = documentFixture(richParagraph(heading,'<w:outlineLvl w:val="0"/><w:pageBreakBefore/>') + richParagraph('保留正文'))
  const directory = writeNativeToc(await prepareNativeToc(base,{mode:'insert',paragraphIndex:0}))
  const newDoc = await fetch(origin+'/api/documents?name=directory-test.docx',{method:'POST',headers:{'content-type':type},body:directory})
  assert.equal(newDoc.status,201)
  const docId = (await newDoc.json()).id
  const docUrl = `${origin}/api/documents/${docId}`
  // 只让任务写回页码，复现任务结束时缓存原本缺失的文件。
  await page.route(docUrl+'/toc-pages',route=>route.fulfill({status:422}))
  await page.goto(origin)
  await page.locator('.sidebar-doc-btn[title="directory-test.docx"]').click()
  await page.locator('.docx-page[data-page-index="1"]').getByText(heading,{exact:true}).first().waitFor()
  const layout = page.waitForResponse(response=>response.url()===docUrl+'/task-directory-layout')
  await page.getByRole('textbox',{name:'输入排版要求',exact:true}).fill('重算并核对目录页码')
  await page.getByRole('button',{name:'发送',exact:true}).click()
  const received = await layout
  assert.equal(received.status(),202)
  await page.getByRole('button',{name:'暂停处理',exact:true}).waitFor({state:'hidden'})
  const {result} = await fetch(docUrl+'/task').then(response=>response.json())
  assert.equal(result.state,'complete',JSON.stringify({pages:received.request().postDataJSON().pages,items:result.checklist.items}))
  const download = page.waitForEvent('download')
  await page.getByRole('button',{name:'导出',exact:true}).click()
  const downloadBytes = await readFile(await (await download).path())
  const checked = await fetch(docUrl+`/file?revision=${result.currentRevision}`)
  assert.equal(checked.status,200)
  assert.deepEqual(downloadBytes,Buffer.from(await checked.arrayBuffer()))
  assert.equal((await inspect(downloadBytes)).paragraphs[0].text,heading+'\t2')
  console.log(JSON.stringify({displayedCandidateBatches:2,restoredSavedRevision:1,exportBlockedDuringPreview:true,directoryPage:'2',exportVerifiedRevision:result.currentRevision}))
} finally {
  chat?.end()
  await browser?.close()
  if (app) { app.closeAllConnections(); await new Promise(resolve=>app.close(resolve)) }
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
