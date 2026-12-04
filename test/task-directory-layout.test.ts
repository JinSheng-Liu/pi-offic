import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspect } from '../server/engine.ts'
import { prepareNativeToc, writeNativeToc } from '../server/document/directory/native-toc.ts'
import { completeDirectoryPageGroups } from '../server/document/directory/toc-cache.ts'
import { digest, unpack, W, xml } from '../server/document/package.ts'
import { consumeEvents } from '../src/lib/api.ts'
import { documentFixture, richParagraph } from './helpers/docx-fixture.ts'

test('one incomplete bookmark set does not prevent the other directory from saving', () => {
  const plan = {anchors:['chapter1','chapter2','caption1'],targets:{mainDirectory:['chapter1','chapter2'],captionLists:['caption1']}}
  assert.deepEqual(completeDirectoryPageGroups(plan,[['chapter1','1'],['caption1','8']]), {
    scope:{mainDirectory:false,captionLists:true},pages:[['caption1','8']],
  })
  assert.deepEqual(completeDirectoryPageGroups(plan,[['chapter1','1'],['chapter2','4']]), {
    scope:{mainDirectory:true,captionLists:false},pages:[['chapter1','1'],['chapter2','4']],
  })
  assert.throws(() => completeDirectoryPageGroups(plan,[['chapter1','1'],['chapter1','3']]),{status:422})
})

test('directory page numbers are read back on the final task revision', {timeout:20000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'studio-task-directory-'))
  process.env.DOCX_DATA_DIR = root
  process.env.MODEL_BASE_URL = 'http://127.0.0.1:1/v1'
  const {startServer} = await import('../server/api.ts')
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
  async function check(pages, message = '重算并核对目录页码') {
    const upload = await fetch(base,{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:toc})
    assert.equal(upload.status,201)
    const {id} = await upload.json()
    const url = `${base}/${id}`
    const send = (key, revision) => fetch(`${url}/task-directory-layout`,{method:'PUT',headers:{...headers,'x-document-revision':String(revision)},body:JSON.stringify({key,pages})})
    const response = await fetch(`${url}/chat`,{method:'POST',headers,body:JSON.stringify({revision:1,message,directoryLayout:true})})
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
  const {result, events, bytes} = await check([[anchor,'2']], '按 Studio 分页更新页码')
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

  const lists = richParagraph('目录') + richParagraph('插图') +
    '<w:sdt><w:sdtContent><w:p><w:r><w:t>图 1-1：示意图</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>19</w:t></w:r></w:p></w:sdtContent></w:sdt>'
  const caption = documentFixture(lists + richParagraph('第一章 绪论','<w:outlineLvl w:val="0"/>') +
    richParagraph('保留正文。') + richParagraph('图 1-1：示意图'))
  const upload = await fetch(base,{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:caption})
  assert.equal(upload.status,201)
  const {id} = await upload.json()
  const url = `${base}/${id}`
  const chat = await fetch(`${url}/chat`,{method:'POST',headers,body:JSON.stringify({revision:1,
    message:'按样板排版。更新图表清单页码。',directoryLayout:true,sampleTemplate:{name:'样板',omitted:0,rules:{body:{font:{size:12}}}}})})
  let report, layouts = 0
  await consumeEvents(chat,async (event,payload) => {
    if (event === 'task_result') report = payload
    if (event !== 'directory_layout') return
    layouts++
    assert.equal(payload.anchors.length,1)
    assert.match(payload.anchors[0],/^PiCaptionPage\d+$/u)
    const response = await fetch(`${url}/task-directory-layout`,{method:'PUT',
      headers:{...headers,'x-document-revision':String(payload.revision)},
      body:JSON.stringify({key:payload.key,pages:[[payload.anchors[0],'3']]})})
    assert.equal(response.status,202)
  })
  assert.equal(layouts,1)
  assert.equal(report.state,'complete')
  const captions = report.checklist.items.find(item=>item.id==='template-captionListPages')
  assert.match(captions.reason,/回读 1 项图表清单页码/u)
  assert.equal(captions.revision,report.currentRevision)
  const exported = await fetch(`${url}/file?revision=${report.currentRevision}`)
  const saved = new Uint8Array(await exported.arrayBuffer())
  assert.equal(captions.proof.hash,digest(saved))
  assert.equal(captions.proof.checked,1)
  const paragraphs = (await inspect(saved)).paragraphs.map(p=>p.text)
  assert.ok(paragraphs.includes('图 1-1：示意图\t3'))
  assert.ok(paragraphs.includes('图 1-1：示意图'))

  const other = await fetch(base,{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:caption})
  const {id:otherId} = await other.json()
  const otherUrl = `${base}/${otherId}`
  const compound = await fetch(`${otherUrl}/chat`,{method:'POST',headers,body:JSON.stringify({revision:1,
    message:'按样板排版。重算目录页码。更新图表清单页码。',directoryLayout:true,
    sampleTemplate:{name:'样板',omitted:0,rules:{body:{font:{size:12}}}}})})
  await consumeEvents(compound,async (event,payload) => {
    if (event === 'task_result') report = payload
    if (event !== 'directory_layout') return
    assert.equal(payload.anchors.length,1)
    assert.match(payload.anchors[0],/^PiCaptionPage\d+$/u)
    const response = await fetch(`${otherUrl}/task-directory-layout`,{method:'PUT',
      headers:{...headers,'x-document-revision':String(payload.revision)},
      body:JSON.stringify({key:payload.key,pages:[[payload.anchors[0],'3']]})})
    assert.equal(response.status,202)
  })
  assert.equal(report.state,'partial')
  assert.equal(report.checklist.items.find(item=>item.id==='toc-page-numbers').state,'blocked')
  assert.equal(report.checklist.items.find(item=>item.id==='template-captionListPages').proof.passed,true)
})
