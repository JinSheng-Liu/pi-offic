import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { documentFixture, paragraph, table } from './helpers/docx-fixture.mjs'

// Run the actual Pi provider against a deterministic local Chat Completions endpoint.
test('HTTP model stream completes, releases task lock and persists conversation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pi-api-'))
  process.env.DOCX_DATA_DIR = directory
  let mode = 'text'
  let callCount = 0
  let releaseStream
  const model = createServer(async (req, res) => {
    let requestBody = ''
    for await (const chunk of req) requestBody += chunk
    const request = JSON.parse(requestBody)
    assert.ok(request.tools?.some(tool=>tool.function.name==='inspect_document'),'document requests must include actual tool declarations')
    assert.ok(!request.tools.some(tool=>['codemode','execute_format_plan','inspect_rendered_page','report_rendered_page'].includes(tool.function.name)))
    assert.ok(!request.messages.some(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==='image_url')))
    if(mode==='numbering')assert.ok(request.tools.some(tool=>tool.function.name==='apply_native_numbering'))
    if (mode === 'commit-fail') {
      if(callCount++===0){
        res.writeHead(200,{'content-type':'text/event-stream'})
        const chunk={id:'partial',object:'chat.completion.chunk',created:1,model:'test-model',choices:[{index:0,delta:{role:'assistant',tool_calls:[{index:0,id:'partial-write',type:'function',function:{name:'apply_formatting',arguments:JSON.stringify({revision:1,operations:[{scope:'sections',sectionIndices:[0],margins:{top:1000}}]})}}]},finish_reason:null}]}
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);chunk.choices[0].delta={};chunk.choices[0].finish_reason='tool_calls';res.write(`data: ${JSON.stringify(chunk)}\n\n`);res.end('data: [DONE]\n\n');return
      }
      req.socket.destroy();return
    }
    if (mode === 'resume-check') assert.match(JSON.stringify(request.messages.filter(m=>m.role==='user').map(m=>m.content)),/已提交操作/)
    if (mode === 'disconnect') { req.socket.destroy(); return }
    if (mode === 'slow') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish_reason = null) => ({ id: 'test', object: 'chat.completion.chunk', created: 1, model: 'test-model', choices: [{ index: 0, delta, finish_reason }] })
    if (mode === 'large-verification' || mode === 'checkpoint-resume') {
      const step = callCount++
      const last = request.messages.findLast(message => message.role === 'tool')
      const result = last && JSON.parse(last.content)
      const large = mode === 'large-verification'
      const revision = large ? 1 : 2
      let name, args
      if (step === 0) {
        if (!large) {
          const snapshot=request.messages.findLast(m=>m.role==='user'&&typeof m.content==='string'&&m.content.startsWith('[宿主任务快照'))
          const {revision,committedBatches}=JSON.parse(snapshot.content.split('\n')[1])
          assert.deepEqual({revision,committedBatches},{revision:2,committedBatches:1})
        }
        name = 'verify_formatting'
        args = {revision}
      } else if (large && step <= 2) {
        assert.ok(Buffer.byteLength(last.content)<=48_000)
        assert.equal(result.revision,1)
        assert.ok(result.reportId)
        if (step === 1) {
          assert.equal(result.proofSummary[0].checked,2400)
          assert.equal(result.proofSummary[0].passed,true)
        } else {
          assert.match(result.fragment,/paragraph:0\.font\.size/)
          assert.ok(result.nextOffset>0)
        }
        name='read_task_report';args={reportId:result.reportId,offset:result.nextOffset}
      } else if (large && step === 3) {
        assert.ok(result.fragment.length)
      } else if (!large && step === 1) {
        assert.ok(result.proofs.some(proof=>proof.passed))
      }
      if (name) {
        const call={index:0,id:`${mode}-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}
        res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[call]}))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`)
        res.end('data: [DONE]\n\n');return
      }
    }
    if (mode === 'large-table-read') {
      const step = callCount++
      const raw = request.messages.findLast(message => message.role === 'tool')?.content
      const result = raw && JSON.parse(raw)
      if (step) {
        assert.ok(Buffer.byteLength(raw) <= 48_000)
        assert.equal(result.revision, 1)
        assert.ok(result.evidenceId)
      }
      if (step === 1) {
        assert.deepEqual(result.items[0].omittedDetails, ['rowDetails','cellDetails'])
        assert.equal(result.items[0].rows, 500)
      }
      if (step === 2) {
        assert.equal(result.items.length, 80)
        assert.equal(result.pagination.nextOffset, 80)
      }
      if (step === 3) assert.deepEqual(result.items.map(cell => [cell.rowIndex,cell.cellIndex]), [[20,0],[20,1]])
      if (step < 3) {
        const args = [{view:'tables'}, {view:'tableCells',tableIndex:0,limit:80}, {view:'tableCells',tableIndex:0,offset:result?.pagination.nextOffset,limit:2}][step]
        const call = {index:0,id:`large-table-${step}`,type:'function',function:{name:'inspect_document',arguments:JSON.stringify(args)}}
        res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[call]}))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`)
        res.end('data: [DONE]\n\n'); return
      }
    }
    const manualPlans = {
      'header-footer': ['设置首页页眉'],
      numbering: ['转换原生中文自动编号'],
      tool: ['调整上边距为 900 twips'],
      repair: ['设置页面和分栏', '设置段落间距'],
    }
    if (manualPlans[mode] && callCount === 0 && !request.messages.some(message => message.tool_call_id === `test-plan-${mode}`)) {
      const items = manualPlans[mode].map((label, index) => ({id:`requested-${index}`,label,state:'pending'}))
      const call = {index:0,id:`test-plan-${mode}`,type:'function',function:{name:'update_task_checklist',arguments:JSON.stringify({items})}}
      res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[call]}))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`)
      res.end('data: [DONE]\n\n');return
    }
    if (mode === 'header-footer') {
      const step = callCount++
      if (step === 0) {
        assert.ok(request.tools.some(tool => tool.function.name === 'set_header_footer'))
        const args = { revision: 1, sectionIndices: [0], kind: 'header', variant: 'first', text: '首页页眉', titlePage: true }
        const call = { index: 0, id: 'header-footer', type: 'function', function: { name: 'set_header_footer', arguments: JSON.stringify(args) } }
        res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [call] }))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
        res.end('data: [DONE]\n\n'); return
      }
      const result = JSON.parse(request.messages.filter(m => m.role === 'tool').at(-1).content)
      assert.equal(result.revision, 2)
      assert.equal(result.validation.status, 'partial')
      assert.ok(result.validation.checks.includes('页眉页脚分节关系与设置回读'))
      assert.equal(result.visualVerified, false)
    }
    if (mode === 'thesis-page-numbers' && callCount < 3) {
      const step = callCount++
      const name = ['inspect_document', 'set_section_page_numbers', 'update_task_checklist'][step]
      const sections = [{index:0,format:'hidden'}, {index:1,format:'upperRoman',start:1}, {index:2,format:'decimal',start:1}, {index:3,format:'decimal'}]
      if (step === 1) {
        const read = JSON.parse(request.messages.filter(message => message.role === 'tool').at(-1).content)
        assert.deepEqual(read.items.map(section => section.paragraphRange.sample[0].text), ['封面','摘要','正文','附录'])
      }
      const args = [{view:'sections'}, {revision:1,sections}, {items:sections.map(({index}) => ({
        id:`section-${index}`, label:`第 ${index+1} 节页码`, state:'addressed', reason:'已回读分节页码设置',
        revision:2, evidenceId:'thesis-1', target:`section:${index}.pageNumber`,
      }))}][step]
      const call = {index:0,id:`thesis-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}
      res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[call]}))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`)
      res.end('data: [DONE]\n\n'); return
    }
    if (mode === 'numbering') {
      const step = callCount++
      if (step === 0) {
        const args = { revision: 1, groups: [{
          levels: [{ numbering: 'ChineseCounting', formatString: [0, '、'] }],
          items: [{ index: 0, level: 0, removePrefix: '一、' }, { index: 1, level: 0, removePrefix: '三、' }],
        }] }
        res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'native-numbering', type: 'function', function: { name: 'apply_native_numbering', arguments: JSON.stringify(args) } }] }))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
        res.end('data: [DONE]\n\n'); return
      }
      if (step === 1) {
        const result = JSON.parse(request.messages.filter(m => m.role === 'tool').at(-1).content)
        assert.equal(result.revision, 2)
        assert.equal(result.affected, 2)
        assert.equal(result.visualVerified, false)
      }
    }
    if(mode==='blocked-evidence'){
      const step=callCount++
      if(step===2)assert.match(JSON.stringify(request.messages.at(-1)),/真实失败/)
      if(step===4){
        const result=JSON.parse(request.messages.filter(m=>m.role==='tool').at(-1).content)
        assert.equal(result.items[0].state,'blocked')
        assert.equal(result.items[0].failure.toolCallId,'evidence-2')
      }
      if(step<4){
        const item={id:'body',label:'指定正文格式',state:'pending'}
        const name=step===2?'apply_formatting':'update_task_checklist'
        const args=step===2?{revision:1,operations:[{scope:'indices',indices:[999],font:{size:12}}]}:{items:[step===0?item:{...item,state:'blocked',revision:1,reason:'目标索引无效，需要重新定位',target:'段落999',evidenceId:step===1?'invented':'evidence-2'}]}
        res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[{index:0,id:`evidence-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]}))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`);res.end('data: [DONE]\n\n');return
      }
    }
    if(mode==='checklist'){
      const step=callCount++
      if(step===1)assert.match(JSON.stringify(request.messages),/宿主任务检查/)
      if(step===1 || step===2){
        const name=step===1?'inspect_document':'update_task_checklist'
        const args=step===1?{view:'summary'}:{items:[{id:'body',label:'读取当前正文并确定排版范围',state:'notApplicable',revision:1,reason:'测试空白文档无文字',evidenceId:'task-scope-1',target:'inspect_document:summary'}]}
        res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[{index:0,id:`task-scope-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]}))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`);res.end('data: [DONE]\n\n');return
      }
    }
    if (mode === 'staged') {
      const gate = new Promise(resolve => { releaseStream = resolve })
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: '第一段' }))}\n\n`)
      await gate
      res.write(`data: ${JSON.stringify(chunk({ content: '第二段' }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`)
      res.end('data: [DONE]\n\n'); return
    }
    if (mode === 'skills') {
      const step = callCount++
      if (step === 0) {
        const system = request.messages.find(m => ['system','developer'].includes(m.role)).content
        assert.match(system, /docx-academic/)
        assert.doesNotMatch(system, /不存在通用的论文字号组合/)
      }
      if (step === 1) {
        const result = JSON.parse(request.messages.filter(m => m.role === 'tool').at(-1).content)
        assert.equal(result.name, 'docx-academic')
        assert.match(result.content, /不存在通用的论文字号组合/)
      }
      if (step === 2) {
        const result = JSON.parse(request.messages.filter(m => m.role === 'tool').at(-1).content)
        assert.equal(result.name, 'docx-validation')
        assert.equal(result.section, 'cases')
        assert.match(result.content, /两组数据转换的交付/)
      }
      if (step === 3) {
        const result = JSON.parse(request.messages.filter(m => m.role === 'tool').at(-1).content)
        assert.equal(result.view, 'summary')
        assert.equal(result.items.length, 0)
        assert.equal(result.revision, 3)
      }
      if (step < 3) {
        const name = step < 2 ? 'load_document_skill' : 'inspect_document'
        const args = [{name:'docx-academic'}, {name:'docx-validation',section:'cases'}, {view:'summary'}][step]
        res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[{index:0,id:`skill-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]}))}\n\n`)
        res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
        res.end('data: [DONE]\n\n'); return
      }
    }
    if (mode === 'repair' && callCount < 2) {
      const repairing = callCount++ === 1
      if (repairing) {
        const error = request.messages.filter(m => m.role === 'tool').at(-1)
        assert.match(error.content, /INVALID_FORMAT_ARGUMENTS/)
        assert.match(error.content, /"committed":false/)
        assert.match(error.content, /拆成独立的段落操作/)
      }
      const section = {scope:'sections',sectionIndices:[0],page:{widthTwips:11906,heightTwips:16838},margins:{top:1440,left:1800},columns:{count:2,spacingTwips:600,separator:true}}
      const args = {revision:1,operations: repairing ? [section,{scope:'indices',indices:[0],paragraph:{spaceBefore:0,spaceAfter:0}}] : [{...section,paragraph:{spaceBefore:0,spaceAfter:0}}]}
      res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[{index:0,id:repairing?'repair':'invalid',type:'function',function:{name:'apply_formatting',arguments:JSON.stringify(args)}}]}))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
      res.end('data: [DONE]\n\n'); return
    }
    if (mode === 'snapshot' && callCount < 2) {
      const step = callCount++
      const name = step === 0 ? 'apply_formatting' : 'verify_formatting'
      const args = step === 0
        ? {revision:1,operations:[{scope:'indices',indices:[0],paragraph:{lineSpacingMultiple:1.5},font:{size:12}}]}
        : {revision:2}
      res.write(`data: ${JSON.stringify(chunk({role:'assistant',tool_calls:[{index:0,id:`snapshot-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]}))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`)
      res.end('data: [DONE]\n\n');return
    }
    if (mode === 'verify-no-write' && callCount===0) {
      const step=callCount++
      const name='verify_formatting',args={revision:3}
      const call = { index: 0, id: `verify-${step}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }
      res.write(`data: ${JSON.stringify(chunk({ role:'assistant', tool_calls:[call] }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({},'tool_calls'))}\n\n`)
      res.end('data: [DONE]\n\n'); return
    }
    if (mode === 'tool' && callCount++ === 0) {
      const args = { revision: 2, operations: [{ scope: 'sections', sectionIndices: [0], margins: { top: 900 } }] }
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_format', type: 'function', function: { name: 'apply_formatting', arguments: JSON.stringify(args) } }] }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
      res.end('data: [DONE]\n\n'); return
    }
    res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: '本地模型协议验证通过' }))}\n\n`)
    res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  const { createApiMiddleware } = await import('../server/api.mjs')
  const server = createServer(createApiMiddleware())
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const jsonRequest = async (path, method = 'GET', body) => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    return { status: response.status, body: await response.json() }
  }
  try {
    const setting = await jsonRequest('/api/settings/model', 'PUT', { apiKey: 'test-only', model: 'test-model', baseUrl: `http://127.0.0.1:${model.address().port}/v1` })
    assert.equal(setting.status, 200)
    assert.equal(setting.body.apiKey, undefined)
    assert.equal((await fetch(base + '/api/documents', { method: 'POST', headers: { Origin: 'https://foreign.example' } })).status, 403)
    const countBeforeBadUpload = (await jsonRequest('/api/documents')).body.documents.length
    assert.equal((await fetch(base + '/api/documents', {method:'POST',body:new Uint8Array([80,75,3,4])})).status,415)
    assert.equal((await jsonRequest('/api/documents')).body.documents.length,countBeforeBadUpload)
    const created = await jsonRequest('/api/documents', 'POST')
    assert.equal(created.status, 201)
    const path = `/api/documents/${created.body.id}`
    assert.equal((await jsonRequest(path + '/chat', 'POST', { message: '测试', revision: 99 })).status, 409)
    const legacyId = '00000000-0000-4000-8000-000000000001'
    const invalidId = '00000000-0000-4000-8000-000000000002'
    for (const [id, content] of [[legacyId, '{"schema":"legacy","name":"旧稿.docx"}'], [invalidId, '{']]) {
      await mkdir(join(directory, id))
      await writeFile(join(directory, id, 'metadata.json'), content, 'utf8')
    }
    const listing = await jsonRequest('/api/documents')
    assert.equal(listing.status, 200)
    assert.ok(listing.body.documents.some(doc => doc.id === created.body.id))
    assert.deepEqual(listing.body.unavailable.map(doc => [doc.id, doc.reason]), [[legacyId, 'legacy'], [invalidId, 'invalid']])
    assert.equal(await readFile(join(directory, invalidId, 'metadata.json'), 'utf8'), '{')

    const folder = join(directory, created.body.id)
    const versionFile = join(folder, 'working.docx')
    const original = await readFile(versionFile)
    await writeFile(versionFile, '测试用损坏文档', 'utf8')
    assert.equal((await fetch(base + path + '/file')).status, 422)
    const initializationFailure = await fetch(base + path + '/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '更新目录，测试结构读取失败', revision: 1 }),
    })
    assert.equal(initializationFailure.status, 200)
    assert.match(await initializationFailure.text(), /event: error[\s\S]*当前工作稿与提交记录不一致/)
    await writeFile(versionFile, original)

    for (let i = 0; i < 2; i++) {
      const response = await fetch(base + path + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '测试流式回复', revision: 1 }) })
      assert.equal(response.status, 200)
      const text = await response.text()
      assert.match(text, /本地模型协议验证通过/)
      assert.match(text, /event: done/)
      assert.doesNotMatch(text, /event: error/)
    }
    const history = await jsonRequest(path + '/chat')
    const furnitureDoc = await jsonRequest('/api/documents', 'POST')
    const furniturePath = `/api/documents/${furnitureDoc.body.id}`
    mode = 'header-footer'; callCount = 0
    const furnitureResponse = await fetch(base + furniturePath + '/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '开启首页不同并设置首页页眉', revision: 1 }),
    })
    assert.equal(furnitureResponse.status, 200)
    assert.match(await furnitureResponse.text(), /set_header_footer/)
    const furnitureOutline = (await jsonRequest(furniturePath + '/outline')).body
    assert.equal(furnitureOutline.revision, 2)
    assert.equal(furnitureOutline.sections[0].titlePage, true)
    assert.equal(furnitureOutline.sections[0].headers[0].type, 'first')
    const sectionBreak = '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr></w:p>'
    const thesis = await fetch(base + '/api/documents?name=thesis.docx', {method:'POST',
      headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
      body:documentFixture(['封面','摘要','正文','附录'].map(paragraph).join(sectionBreak))})
    assert.equal(thesis.status,201)
    const thesisPath = `/api/documents/${(await thesis.json()).id}`
    mode = 'thesis-page-numbers'; callCount = 0
    const thesisChat = await fetch(base + thesisPath + '/chat', {method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({message:'设置分节页码：封面隐藏，摘要大写罗马从I开始，正文从1开始，附录续编',revision:1})})
    assert.match(await thesisChat.text(), /event: done\ndata: \{"state":"complete"\}/)
    const exported = await fetch(base + thesisPath + '/file?revision=2')
    assert.equal(exported.status,200)
    const {inspect} = await import('../server/engine.mjs')
    const reopenedThesis = await inspect(Buffer.from(await exported.arrayBuffer()))
    assert.deepEqual(reopenedThesis.pageNumbers.map(s=>[s.format,s.start,s.footers[0]?.pageFields.length||0]),
      [['decimal',null,0],['upperRoman','1',1],['decimal','1',1],['decimal',null,1]])
    assert.equal((await jsonRequest(thesisPath+'/rollback','POST',{revision:2})).status,404)
    assert.equal((await jsonRequest(thesisPath)).body.revision,2)
    assert.equal(history.body.messages.length, 4)
    const largeTable = await fetch(base + '/api/documents?name=large-table.docx', {
      method:'POST', headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
      body:documentFixture(table(Array.from({length:500}, (_, r) => Array.from({length:4}, (_, c) => `${r}:${c}`)))),
    })
    assert.equal(largeTable.status, 201)
    const largePath = `/api/documents/${(await largeTable.json()).id}`
    mode = 'large-table-read'; callCount = 0
    const tableChat = await fetch(base + largePath + '/chat', {method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({message:'只查看表格，不要修改',revision:1})})
    const tableEvents = await tableChat.text()
    assert.match(tableEvents, /event: done\ndata: \{"state":"complete"\}/)
    assert.doesNotMatch(tableEvents, /event: document|event: error/)
    assert.equal(callCount, 4)
    assert.equal((await jsonRequest(largePath)).body.revision, 1)
    const sizedParagraph = '<w:p><w:r><w:rPr><w:sz w:val="24"/></w:rPr><w:t>核验字号</w:t></w:r></w:p>'
    const largeVerification = await fetch(base+'/api/documents?name=large-verification.docx', {
      method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},
      body:documentFixture(sizedParagraph.repeat(2400)),
    })
    assert.equal(largeVerification.status,201)
    const largeVerificationPath=`/api/documents/${(await largeVerification.json()).id}`
    mode='large-verification';callCount=0
    const largeVerificationChat=await fetch(base+largeVerificationPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({message:'核对全文字号为12磅，不要修改',revision:1})})
    const largeVerificationEvents=await largeVerificationChat.text()
    assert.doesNotMatch(largeVerificationEvents,/event: document|event: error/)
    assert.equal(callCount,4)
    const largeProof=(await jsonRequest(largeVerificationPath+'/task')).body.result
    assert.equal(largeProof.state,'complete')
    assert.equal(largeProof.checklist.items[0].proof.passed,true)
    assert.equal((await jsonRequest(largeVerificationPath)).body.activeTask,null)
    const numberedUpload = await fetch(base + '/api/documents?name=numbering.docx', {
      method: 'POST', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      body: documentFixture(paragraph('一、要求。正文内容') + paragraph('三、另一个要求')),
    })
    assert.equal(numberedUpload.status, 201)
    const numberedPath = `/api/documents/${(await numberedUpload.json()).id}`
    mode = 'numbering'; callCount = 0
    const numberedResponse = await fetch(base + numberedPath + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '将两条要求转换为原生中文自动编号', revision: 1 }) })
    const numberedEvents = await numberedResponse.text()
    assert.match(numberedEvents, /设置原生自动编号/)
    assert.doesNotMatch(numberedEvents, /event: error/)
    const numberedOutline = (await jsonRequest(numberedPath + '/outline')).body
    assert.equal(numberedOutline.revision, 2)
    assert.equal(numberedOutline.paragraphs[0].text, '要求。正文内容')
    assert.equal(numberedOutline.paragraphs[0].numbering.id, numberedOutline.paragraphs[1].numbering.id)
    mode = 'text'
    const checklistDoc=await jsonRequest('/api/documents','POST'),checklistPath=`/api/documents/${checklistDoc.body.id}`
    mode='checklist';callCount=0
    const checklistResponse=await fetch(base+checklistPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'全文排版',revision:1})})
    const checklistEvents=await checklistResponse.text()
    assert.equal(callCount,1);assert.match(checklistEvents,/event: checklist/);assert.doesNotMatch(checklistEvents,/event: error/)
    const checklistResult=(await jsonRequest(checklistPath+'/task')).body.result
    assert.equal(checklistResult.checklist.stopReason,'scope-pending');assert.equal(checklistResult.checklist.continuations,0)
    mode='text'
    const stalledResponse=await fetch(base+checklistPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'全文排版',revision:1})})
    const stalledEvents=await stalledResponse.text()
    assert.match(stalledEvents,/scope-pending/);assert.doesNotMatch(stalledEvents,/宿主任务检查/)
    assert.equal((await jsonRequest(checklistPath+'/task')).body.result.state,'partial')
    const restoredHistory=(await jsonRequest(checklistPath+'/chat')).body.messages
    assert.equal(restoredHistory.at(-1).steps?.length || 0,0)
    assert.equal((await jsonRequest(checklistPath+'/task')).body.result.checklist.items.length,0)
    assert.ok(restoredHistory.filter(m=>m.role==='user').every(m=>!m.text.startsWith('[宿主任务检查：')))
    mode='blocked-evidence';callCount=0
    const evidenceResponse=await fetch(base+checklistPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'设置正文格式',revision:1})})
    const evidenceEvents=await evidenceResponse.text()
    assert.doesNotMatch(evidenceEvents,/event: error/)
    const evidenceResult=(await jsonRequest(checklistPath+'/task')).body.result
    assert.equal(evidenceResult.checklist.stopReason,'blocked')
    assert.equal(evidenceResult.checklist.items[0].failure.toolCallId,'evidence-2')
    assert.equal(evidenceResult.currentRevision,1)
    assert.equal(evidenceResult.state,'partial')
    assert.ok((await jsonRequest(checklistPath)).body.activeTask)
    mode = 'staged'
    const staged = await fetch(base + path + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '验证逐段输出', revision: 1 }), signal: AbortSignal.timeout(10000) })
    const reader = staged.body.getReader()
    const decoder = new TextDecoder()
    let received = ''
    try {
      while (!received.includes('第一段')) {
        const part = await reader.read()
        assert.equal(part.done, false)
        received += decoder.decode(part.value, { stream: true })
      }
      assert.doesNotMatch(received, /第二段|event: done/)
    } finally { releaseStream?.() }
    while (true) { const part = await reader.read(); if (part.done) break; received += decoder.decode(part.value, { stream: true }) }
    assert.match(received, /第二段/)
    assert.match(received, /event: done/)
    assert.equal((await jsonRequest(path+'/format','POST',{revision:1,operations:[{scope:'sections',sectionIndices:[0],margins:{top:1050}}]})).status,200)
    mode = 'tool'; callCount = 0
    const toolResponse = await fetch(base + path + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '调整上边距', revision: 2 }) })
    const toolEvents = await toolResponse.text()
    assert.match(toolEvents, /apply_formatting/)
    assert.match(toolEvents, /event: document/)
    assert.match(toolEvents, /\"revision\":3/)
    assert.match(toolEvents, /修改文档格式/)
    assert.match(toolEvents, /"id":"call_format"/)
    assert.doesNotMatch(toolEvents, /event: error/)
    assert.equal((await jsonRequest(path)).body.revision, 3)
    assert.equal((await jsonRequest(path + '/outline')).body.sections[0].margins.top, 900)
    mode = 'skills'; callCount = 0
    const skillResponse = await fetch(base + path + '/chat', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'读取论文排版技能和结构摘要',revision:3})})
    const skillEvents = await skillResponse.text()
    assert.match(skillEvents, /加载排版技能/)
    assert.match(skillEvents, /event: done/)
    assert.doesNotMatch(skillEvents, /event: document|event: error/)
    assert.equal((await jsonRequest(path)).body.revision, 3)
    const uploadedSnapshot=await fetch(base+'/api/documents',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:documentFixture(paragraph('待排正文'))})
    const snapshotDoc={body:await uploadedSnapshot.json()},snapshotPath=`/api/documents/${snapshotDoc.body.id}`
    mode='snapshot';callCount=0
    const snapshotResponse=await fetch(base+snapshotPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'设置正文字号12磅；正文行距1.5倍',revision:1})})
    const snapshotEvents=await snapshotResponse.text()
    const frame=snapshotEvents.split('\n\n').find(f=>f.startsWith('event: document\n'))
    assert.ok(frame)
    const commit=JSON.parse(frame.split('data: ')[1])
    assert.equal((await fetch(base+snapshotPath+'/file?revision=1')).status,409)
    assert.equal(commit.revision,2)
    assert.deepEqual(commit.changeTargets,[0])
    const confirmed=await fetch(base+snapshotPath+'/file?revision=2')
    assert.equal(confirmed.headers.get('x-document-revision'),'2')
    const confirmedBytes = Buffer.from(await confirmed.arrayBuffer())
    assert.ok(confirmedBytes.length > 0)
    assert.equal((await fetch(base + snapshotPath + '/toc-export', {method:'POST'})).status,404)
    const downloaded = await fetch(base + snapshotPath + '/file?revision=2')
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),confirmedBytes)
    assert.equal((await jsonRequest(snapshotPath)).body.revision, 2)
    const snapshotResult = (await jsonRequest(snapshotPath+'/task')).body.result
    assert.deepEqual(snapshotResult.committedRevisions[0], {revision:2,summary:commit.summary})
    assert.ok(snapshotResult.checklist.items.every(item=>item.proof?.passed))
    assert.equal(snapshotResult.state,'complete')
    assert.equal(snapshotResult.guidance,'校排已完成并保存。')
    assert.equal((await jsonRequest(snapshotPath)).body.activeTask,null)
    const reopened = (await jsonRequest(snapshotPath+'/chat')).body.messages.findLast(line=>line.role==='assistant')
    assert.equal(reopened.status,'校排已完成')
    assert.equal(reopened.savedChanges,true)
    assert.deepEqual(reopened.steps.map(({id,state,label})=>({id,state,label})),
      snapshotResult.checklist.items.map(({id,state,label})=>({id:`requirement-${id}`,state,label})))
    // Recreate the on-disk boundary after publishing the result but before closing the task.
    const snapshotMetadata = join(directory, snapshotDoc.body.id, 'metadata.json')
    const settled = JSON.parse(await readFile(snapshotMetadata, 'utf8'))
    const finished = settled.closedTask
    const unfinishedSnapshot = { ...settled, activeTask: {
      id: finished.id, summary: commit.summary, steps: [{...snapshotResult.committedRevisions[0],indicesPreserved:true}], startRevision: 1, state: 'running',
    } }
    const resultPath = join(directory, snapshotDoc.body.id, 'last-task.json')
    const completedReceipt = await readFile(resultPath, 'utf8')
    await writeFile(snapshotMetadata, JSON.stringify(unfinishedSnapshot), 'utf8')
    await writeFile(resultPath, JSON.stringify({ ...JSON.parse(completedReceipt), currentRevision: 1 }), 'utf8')
    assert.equal((await jsonRequest(snapshotPath)).body.activeTask.id, finished.id)
    assert.equal((await jsonRequest(snapshotPath+'/task')).body.result.state, 'paused')
    await writeFile(resultPath, completedReceipt, 'utf8')
    assert.equal((await jsonRequest(snapshotPath)).body.activeTask, null)
    assert.equal((await jsonRequest(snapshotPath+'/task')).body.result.state, 'complete')
    // Recreate a crash after the write was durable but before its checklist checkpoint.
    await writeFile(snapshotMetadata, JSON.stringify(unfinishedSnapshot), 'utf8')
    await writeFile(resultPath, JSON.stringify({...JSON.parse(completedReceipt),state:'running',conversationState:'running',currentRevision:1,
      plans:[{inputRevision:1,currentRevision:1,state:'running',steps:[{label:'正文格式',state:'running'}],
        operations:[{label:'正文格式',operations:[{scope:'indices',indices:[0],font:{size:12},paragraph:{lineSpacingMultiple:1.5}}]}]}],
      committedRevisions:[]}), 'utf8')
    assert.equal((await jsonRequest(snapshotPath+'/task')).body.result.currentRevision,2)
    mode='checkpoint-resume';callCount=0
    const checkpointChat=await fetch(base+snapshotPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({message:'继续检查现有格式',revision:2,resumeTaskId:snapshotResult.taskId})})
    assert.doesNotMatch(await checkpointChat.text(),/event: document|event: error/)
    const checkpointResult=(await jsonRequest(snapshotPath+'/task')).body.result
    assert.equal(checkpointResult.state,'complete')
    assert.equal(checkpointResult.startRevision,1)
    assert.equal(checkpointResult.currentRevision,2)
    assert.deepEqual(checkpointResult.committedRevisions.map(step=>step.revision),[2])
    assert.equal(checkpointResult.plans[0].state,'running')
    assert.equal(checkpointResult.plans[0].verifiedRevision,2)
    assert.equal(checkpointResult.plans[0].audit.planTargetsVerified,true)
    assert.ok(checkpointResult.checklist.items.every(item=>item.proof?.passed&&item.proof.revision===2))
    assert.equal((await jsonRequest(snapshotPath)).body.activeTask,null)
    mode='verify-no-write';callCount=0
    const verifiedResponse=await fetch(base+path+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'设置上边距为 900 twips，已符合就不用再改',revision:3})})
    assert.doesNotMatch(await verifiedResponse.text(), /event: document|event: error/)
    const readback=(await jsonRequest(path+'/task')).body.result
    assert.equal(readback.state,'complete')
    assert.ok(readback.checklist.items[0].proof.passed)
    assert.deepEqual(readback.committedRevisions,[])
    assert.equal((await jsonRequest(path)).body.revision,3)
    const repairDoc = await jsonRequest('/api/documents', 'POST')
    const repairPath = `/api/documents/${repairDoc.body.id}`
    mode = 'repair'; callCount = 0
    const repairResponse = await fetch(base + repairPath + '/chat', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'设置页面和段落间距，现有节设为等宽双栏，栏距600 twips，带分隔线。',revision:1})})
    const repairEvents = await repairResponse.text()
    assert.match(repairEvents, /"state":"error"/)
    assert.match(repairEvents, /"id":"repair"/)
    assert.equal((repairEvents.match(/event: document/g) || []).length, 1)
    assert.equal((await jsonRequest(repairPath)).body.revision, 2)
    assert.deepEqual((await jsonRequest(repairPath+'/outline')).body.sections[0].columns,{equalWidth:true,explicit:true,count:2,spacingTwips:600,separator:true})
    assert.match(repairEvents, /event: done/)
    const partialDoc=await jsonRequest('/api/documents','POST'),partialPath=`/api/documents/${partialDoc.body.id}`
    mode='commit-fail';callCount=0
    const partial=await fetch(base+partialPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'写入后模拟断连',revision:1})})
    const partialEvents=await partial.text()
    assert.match(partialEvents,/event: task_result/)
    assert.match(partialEvents,/event: error/)
    const receipt=(await jsonRequest(partialPath+'/task')).body.result
    assert.equal(receipt.state,'failed');assert.equal(receipt.currentRevision,2);assert.deepEqual(receipt.committedRevisions.map(v=>v.revision),[2])
    assert.equal((await jsonRequest(partialPath+'/outline')).body.sections[0].margins.top,1000)
    mode='resume-check'
    const resumed=await fetch(base+partialPath+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'继续检查',revision:2,resumeTaskId:receipt.taskId})})
    assert.doesNotMatch(await resumed.text(),/event: error/)
    assert.equal((await jsonRequest(partialPath)).body.revision,2)
    const later=await jsonRequest(partialPath+'/format','POST',{revision:2,operations:[{scope:'all',font:{size:20}}]})
    assert.equal(later.status,200)
    assert.equal(later.body.document.revision,3)
    assert.ok(!('versions' in later.body.document))
    assert.equal((await jsonRequest(partialPath+'/chat','POST',{message:'继续检查',revision:3,resumeTaskId:receipt.taskId})).status,409)
    assert.equal((await jsonRequest(partialPath+'/restore-version','POST',{revision:3,targetRevision:1})).status,404)
    assert.equal((await jsonRequest(partialPath+'/keep','POST',{revision:3})).status,404)
    assert.equal((await jsonRequest(partialPath+'/outline')).body.sections[0].margins.top,1000)
    mode = 'disconnect'
    const failed = await fetch(base + path + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '连接失败测试', revision: 3 }) })
    const failedEvents = await failed.text()
    assert.match(failedEvents, /event: error/)
    assert.doesNotMatch(failedEvents, /event: done/)
    assert.equal((await jsonRequest(path)).body.revision, 3)
    mode = 'slow'
    const pausing = await fetch(base + path + '/chat', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({message:'等待暂停',revision:3}) })
    assert.equal((await jsonRequest(path + '/chat', 'POST', { message: '并发任务', revision: 3 })).status, 409)
    assert.equal((await fetch(base+path+'/file?revision=3')).status,200)
    assert.equal((await jsonRequest(path+'/pause','POST')).status, 202)
    assert.match(await pausing.text(), /event: done\ndata: \{"state":"paused"\}/)
    const paused = (await jsonRequest(path+'/task')).body.result
    assert.equal(paused.state,'paused')
    mode = 'normal'
    const continued = await fetch(base + path + '/chat', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'继续剩余校排',revision:3,resumeTaskId:paused.taskId})})
    assert.match(await continued.text(),/event: done/)
    assert.equal((await jsonRequest(path+'/task')).body.result.taskId, paused.taskId)
    assert.equal((await jsonRequest(path)).body.revision,3)
  } finally {
    releaseStream?.()
    server.closeAllConnections(); model.closeAllConnections()
    await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => model.close(resolve))])
    await rm(directory, { recursive: true, force: true })
  }
})
