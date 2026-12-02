// Local synthetic notes: check the rendered text and download the actual saved revision.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { openBrowserPreviewWorkspace } from './browser-preview-workspace.mjs'
import { noteFixture } from '../test/helpers/note-fixture.mjs'

const staticRoot = resolve(process.argv[2] || 'dist')
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const fileName = 'synthetic-notes.docx'
const workspace = await openBrowserPreviewWorkspace(staticRoot, 'docx-note-preview-')
const origin = workspace.origin
try {
  const upload = await fetch(`${origin}/api/documents?name=${fileName}`, {method:'POST',headers:{'content-type':type},body:noteFixture({second:true})})
  assert.equal(upload.status,201)
  const url = `${origin}/api/documents/${(await upload.json()).id}`
  const read = async revision => {
    const response = await fetch(`${url}/file?revision=${revision}`)
    assert.equal(response.status,200)
    return Buffer.from(await response.arrayBuffer())
  }
  const write = async (revision, operation) => {
    const response = await fetch(`${url}/format`, {method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({revision,operations:[{scope:'notes',...operation}]})})
    assert.equal(response.status,200,await response.clone().text())
    assert.equal((await response.json()).document.revision,revision+1)
  }
  let bytes = await read(1)
  const browser = await workspace.launchBrowser()
  const page = await browser.newPage({viewport:{width:1440,height:1240},serviceWorkers:'block',acceptDownloads:true})
  await page.route('**/*',route=>{
    const request = route.request().url()
    return request===`${origin}/__visual-document.docx` ? route.fulfill({body:bytes,contentType:type}) :
      request.startsWith(`${origin}/`) ? route.continue() : route.abort()
  })
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  async function measure() {
    const content=page.locator('.docx-page[data-page-index="0"]')
    const entries=await Promise.all([['footnote','footnote'],['selected','adjacent'],['endnote','endnote']].map(async ([name,word])=>{
      const text=content.getByText(word,{exact:true})
      await text.waitFor({timeout:12000})
      const result=await text.evaluate(el=>{
        const page=el.closest('.docx-page').getBoundingClientRect(), box=el.getBoundingClientRect()
        return {sizePx:parseFloat(getComputedStyle(el).fontSize), x:Math.round(box.left-page.left)}
      })
      return [name,result]
    }))
    return Object.fromEntries(entries)
  }
  const preview=async()=>{
    await page.goto(`${origin}/test/fixtures/browser-preview.html`)
    return measure()
  }
  const before=await preview()
  await write(1,{kind:'footnote',noteText:'adjacent note',font:{size:9}})
  bytes=await read(2)
  const foot=await preview()
  await write(2,{kind:'endnote',font:{size:14},paragraph:{alignment:'Right'}})
  bytes=await read(3)
  const both=await preview()
  assert.equal(foot.selected.sizePx,12)
  assert.notEqual(foot.selected.sizePx,before.selected.sizePx)
  assert.deepEqual(foot.footnote,before.footnote)
  assert.deepEqual(foot.endnote,before.endnote)
  assert.deepEqual(both.footnote,foot.footnote)
  assert.deepEqual(both.selected,foot.selected)
  assert.ok(Math.abs(both.endnote.sizePx-14*4/3)<0.1)
  assert.ok(both.endnote.x-before.endnote.x>300,JSON.stringify({before,both}))
  await page.goto(origin)
  await page.locator(`.sidebar-doc-btn[title="${fileName}"]`).click()
  const [download]=await Promise.all([page.waitForEvent('download'),
    page.locator('.doc-topbar-right').getByRole('button',{name:'导出',exact:true}).click()])
  assert.ok((await readFile(await download.path())).equals(bytes),'download must equal saved revision 3')
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({before,foot,both,exportExact:true,revision:3}))
} finally {
  await workspace.close()
}
