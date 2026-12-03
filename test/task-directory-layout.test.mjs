import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspect } from '../server/engine.mjs'
import { prepareNativeToc, writeNativeToc } from '../server/document/directory/native-toc.mjs'
import { unpack, W, xml } from '../server/document/package.mjs'
import { consumeEvents } from '../src/lib/api.ts'
import { documentFixture, richParagraph } from './helpers/docx-fixture.mjs'

test('directory page numbers are read back on the final task revision', {timeout:20000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'studio-task-directory-'))
  process.env.DOCX_DATA_DIR = root
  process.env.MODEL_BASE_URL = 'http://127.0.0.1:1/v1'
  const {startServer} = await import('../server/api.mjs')
  const app = startServer({port:0,staticRoot:null})
  await once(app,'listening')
  t.after(async () => {
    app.closeAllConnections()
    await new Promise(resolve=>app.close(resolve))
    await rm(root,{recursive:true,force:true,maxRetries:5})
  })
  const base = `http://127.0.0.1:${app.address().port}/api/documents`
  const source = documentFixture(richParagraph('第一章','<w:outlineLvl w:val="0"/>') + richParagraph('保留正文'))
  const toc = writeNativeToc(await prepareNativeToc(source,{mode:'insert',paragraphIndex:0}))
  const main = 'word/document.xml'
  const anchor = xml(unpack(toc)[main]).getElementsByTagNameNS(W,'hyperlink')[0].getAttributeNS(W,'anchor')
  const headers = {'content-type':'application/json'}
  async function check(pages) {
    const upload = await fetch(base,{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:toc})
    assert.equal(upload.status,201)
    const {id} = await upload.json()
    const url = `${base}/${id}`
    const send = (key, revision) => fetch(`${url}/task-directory-layout`,{method:'PUT',headers:{...headers,'x-document-revision':String(revision)},body:JSON.stringify({key,pages})})
    const response = await fetch(`${url}/chat`,{method:'POST',headers,body:JSON.stringify({revision:1,message:'重算并核对目录页码',directoryLayout:true})})
    const events = []
    let layout
    await consumeEvents(response,async (event, payload) => {
      events.push({event,payload})
      if (event !== 'directory_layout') return
      layout = payload
      assert.equal(payload.revision,1)
      assert.equal((await send(payload.key,2)).status,409)
      assert.equal((await send('different-key',1)).status,409)
      assert.equal((await send(payload.key,1)).status,202)
    })
    assert.ok(layout)
    assert.equal((await send(layout.key,1)).status,409)
    const result = events.find(entry=>entry.event==='task_result')?.payload
    const saved = await fetch(`${url}/file?revision=${result.currentRevision}`)
    assert.equal(saved.status,200)
    return {result, events:events.map(entry=>entry.event), bytes:new Uint8Array(await saved.arrayBuffer())}
  }
  const {result, events, bytes} = await check([[anchor,'2']])
  assert.equal(result.state,'complete')
  assert.equal(result.currentRevision,2)
  assert.deepEqual(result.verifiedRequirements,{revision:2,itemIds:['toc-page-numbers']})
  assert.deepEqual(events.filter(event=>['directory_layout','document','task_result','done'].includes(event)), ['directory_layout','document','task_result','done'])
  assert.deepEqual((await inspect(bytes)).paragraphs.map(p=>p.text),['第一章\t2','第一章','保留正文'])
  for (const [part,value] of Object.entries(unpack(toc))) if (part!==main) assert.deepEqual(unpack(bytes)[part],value)

  const invalid = await check([['another-anchor','8']])
  assert.equal(invalid.result.state,'partial')
  assert.equal(invalid.result.currentRevision,1)
  assert.equal(invalid.result.checklist.items.find(item=>item.id==='toc-page-numbers').state,'blocked')
  assert.deepEqual(invalid.bytes,toc)
})
