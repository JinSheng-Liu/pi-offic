import { declaredDocumentOperations, documentModelDelta } from './helpers/document-model-tools.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical, unpack, xml, W } from '../server/document/package.ts'
import { documentFixture, richParagraph } from './helpers/docx-fixture.ts'
import { inspect } from '../server/engine.ts'
import { zipSync } from 'fflate'

import {localOperation,referenceRequest,taskIntent,requestedFooterAlignment,requestsMergedHeaderFill} from '../server/document/tasks/task-intent.ts'
import { bindLocalFormatPlan } from '../server/document/tasks/local-format-plan.ts'

test('a reference requires an explicit and unique source and a permitted region',()=>{
  assert.deepEqual(referenceRequest('以“甲.docx”为参考，仅对齐封面格式；声明不动。'),{name:'甲.docx',regions:['cover']})
  assert.deepEqual(referenceRequest('参考“甲.docx”，调整著作权使用声明。'),{name:'甲.docx',regions:['authorization']})
  assert.equal(referenceRequest('文稿提到“甲.docx”，整理封面。'),null)
  assert.equal(referenceRequest('以“甲.docx”为附件，调整封面。'),null)
  assert.equal(referenceRequest('参考“甲.docx”或参考“乙.docx”，调整封面。'),null)
})

test('a local change respects an explicit signature preservation clause', () => {
  const {paragraph} = taskIntent('只将第二段设置为居中。签署内容保持原样。')
  assert.deepEqual(localOperation({index:1,paragraph:'甲方交付约定服务，乙方完成验收。'},paragraph),
    {scope:'indices',indices:[1],paragraph:{alignment:'Centered'}})
  assert.equal(localOperation({index:1,paragraph:'签字：甲方代表和乙方代表。'},paragraph),null)
})

test('a local request accepts joined format properties only if every property is explicit', () => {
  const operation = tail => localOperation({index:2},taskIntent('只把第3段'+tail).paragraph)
  assert.deepEqual(operation('改为16磅并居中。'), {
    scope:'indices',indices:[2],font:{size:16},paragraph:{alignment:'Centered'},
  })
  assert.deepEqual(operation('设为宋体、16磅和1.5倍行距。'), {
    scope:'indices',indices:[2],font:{name:'宋体',size:16},paragraph:{lineSpacingMultiple:1.5},
  })
  for (const ambiguous of ['改为16磅并整理格式。','居中并右对齐。','加粗并不要改字号。','改为16磅并。']) {
    assert.equal(operation(ambiguous),null,ambiguous)
  }
})

test('a bounded plan requires the requested count and never binds an abstract as body text', () => {
  const bytes = documentFixture(
    richParagraph('Abstract', '<w:outlineLvl w:val="0"/>') + richParagraph('摘要独有文字') +
    richParagraph('第一章 正文', '<w:outlineLvl w:val="0"/>') + richParagraph('正文甲') + richParagraph('正文乙'),
  )
  assert.deepEqual(bindLocalFormatPlan('仅修改正文中的“摘要独有文字”和“正文乙”这两段，字号改为13磅。请保留摘要原样。', bytes), [])
  assert.deepEqual(bindLocalFormatPlan('仅修改正文中的“正文甲”和“正文乙”这三段，字号改为13磅。', bytes), [])
})

test('ordinary report wording authorizes whole merged cells and alignment only', () => {
  const request = '若表头存在跨行合并单元格，将整个跨行合并单元格一起着色。将现有页脚页码居中。保留原有页码域。'
  assert.equal(requestsMergedHeaderFill(request), true)
  assert.equal(requestedFooterAlignment(request), 'Centered')
  assert.equal(requestsMergedHeaderFill(request + '不要将整个跨行合并单元格一起着色。'), false)
  assert.equal(requestedFooterAlignment(request + '页脚页码居右。'), undefined)
  assert.equal(requestedFooterAlignment('页脚页码从第 5 页开始。'), undefined)
})
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server,'listening'); return `http://127.0.0.1:${server.address().port}` }
const close = server => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)) }
const frames = (body, event) => body.split('\n\n').filter(frame=>frame.startsWith(`event: ${event}\n`)).map(frame=>JSON.parse(frame.split('\ndata: ')[1]))
const fixture = centered => documentFixture(richParagraph('保留正文') + richParagraph('目标段落',centered?'<w:jc w:val="center"/>':''))
const properties = bytes => [...xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W,'p')]

test('Pi local formatting fixes only the locked value and does not repeatedly commit', {timeout:45000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'studio-agent-contract-'))
  let app, scenario, turns, first, failure
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[]; for await (const chunk of req) chunks.push(chunk)
      const payload=JSON.parse(Buffer.concat(chunks)), turn=turns++
      if (!turn) first=declaredDocumentOperations(payload.tools)
      const last=payload.messages.findLast(message=>message.role==='tool')
      let previous
      try { previous=JSON.parse(last?.content) } catch { /* invalid/unauthorized tool call */ }
      const revision=previous?.revision ?? (scenario==='compliant'?1:turn?2:1)
      const operations=[{scope:'indices',indices:[1],paragraph:{alignment:scenario==='oscillate'&&turn%2?'Right':'Centered'}}]
      const local=declaredDocumentOperations(payload.tools).some(op=>op.name==='apply_local_format')
      let name=local?'apply_local_format':'apply_formatting'
      let args=local?{revision,...(scenario==='oscillate'&&turn%2?{paragraph:{alignment:'Right'}}:{})}:{revision,operations}
      let tool=turn<6
      if (scenario.startsWith('local-plan-')) {
        assert.ok(first.some(op => op.name === 'format_content'))
        assert.ok(first.some(op => op.name === 'verify_document'))
        assert.ok(!first.some(op => op.name === 'format_structure'))
        tool = turn === 0
        name = 'format_content'
        const notice = scenario === 'local-plan-notice'
        args = { revision: 1, operations: notice ? [
          { scope: 'indices', indices: [0], font: { size: 20 }, paragraph: { alignment: 'Centered' } },
          { scope: 'indices', indices: [1], font: { bold: true } },
        ] : [{ scope: 'indices', indices: scenario === 'local-plan-outside' ? [1, 3, 5] : [3, 5],
          font: { size: 13 }, paragraph: { lineSpacingMultiple: 1.5 } }] }
      }
      if(scenario==='unrelated-proof') {
        tool=turn<2
        if(turn===0)args={revision:1,operations:[{scope:'indices',indices:[1],font:{size:12}}]}
        else {
          const snapshot=payload.messages.find(m=>typeof m.content==='string'&&m.content.startsWith('[宿主任务快照'))
          const [requirement]=JSON.parse(snapshot.content.split('\n')[1]).remaining
          name='update_task_checklist';args={items:[{id:requirement.id,label:requirement.label,state:'addressed',revision:2,reason:'字号回执',evidenceId:'unrelated-proof-0',target:'paragraph:1'}]}
        }
      }
      if(scenario.startsWith('batch-')) {
        tool=turn===0
        args={revision:1,operations:[...operations,{...operations[0],paragraph:{alignment:scenario==='batch-conflict'?'Right':'Centered'}}],batches:[{end:1,label:'首步'},{end:2,label:'次步'}]}
      }
      if (scenario === 'plan-before-read') {
        tool = turn < 7
        const system = payload.messages.find(message => ['system','developer'].includes(message.role)).content
        assert.doesNotMatch(system, /<skill name=/)
        if (turn === 0) { name = 'inspect_document'; args = {} }
        if (turn === 1) {
          assert.deepEqual([previous.view, previous.items.length], ['summary', 0])
          name = 'apply_formatting'; args = {revision:1,operations}
        }
        if (turn === 2) { name = 'inspect_document'; args = {view:'paragraphs',indices:[1]} }
        if (turn === 4) { name = 'inspect_document'; args = {query:'目标段落'} }
        if (turn === 3) { name = 'update_task_checklist'; args = {items:[{id:'abstract-center',label:'摘要标题居中',state:'pending'}]} }
        if (turn === 5) {
          assert.deepEqual(previous.items.map(item => item.index), [1])
          assert.equal(previous.recommendations, undefined)
          name = 'apply_formatting'; args = {revision:1,operations,batches:[{itemId:'abstract-center',end:1,label:'摘要标题居中'}]}
        }
        if (turn === 6) { name = 'verify_formatting'; args = {revision:2,ids:['abstract-center'],summaryOnly:true} }
        if (turn === 7) {
          assert.deepEqual(previous.proofSummary.map(({id,passed})=>[id,passed]), [['abstract-center',true]])
          assert.equal(previous.proofs, undefined)
          assert.equal(previous.reportId, undefined)
        }
      }
      if(scenario==='repeat-read') {
        tool=turn<7;name='inspect_document';args={view:'summary',limit:turn+1}
      }
      if(scenario==='full-conflict') {
        tool=turn===0;name='apply_full_format';args={revision:1,rules:[{role:'body',font:{size:14}}]}
      }
      if(scenario==='mixed-omission') {
        tool=turn<2
        if(turn===0)args={revision:1,operations}
        else {name='set_section_page_numbers';args={revision:2,sections:[{index:0,format:'decimal',start:1}]}}
      }
      if(scenario.startsWith('ledger-') || scenario==='ordinary-ledger') {
        tool=turn<=2
        const ids=['heading-work','abstract-work']
        if(turn===0){name='update_task_checklist';args={items:ids.map((id,i)=>({id,label:['统一标题格式','整理摘要格式'][i],state:'pending'}))}}
        if(turn===1){name='apply_formatting';args={revision:1,operations:[{scope:'indices',indices:[0],font:{size:16}},{scope:'indices',indices:[1],paragraph:{alignment:'Centered'}}],batches:ids.map((itemId,i)=>({...(scenario!=='ledger-unbound'&&{itemId:scenario==='ledger-invalid'?'unknown':itemId}),end:i+1,label:['标题批次','摘要批次'][i]}))}}
        if(turn===2){name='verify_formatting';args={revision:scenario==='ledger-invalid'?1:2,ids}}
        if(turn===3&&scenario==='ledger-unbound'){
          assert.equal(previous?.savedBatchChecks?.[0]?.passed,true)
          assert.ok(previous?.proofSummary?.every(proof=>!proof.passed&&/没有在提交时关联/u.test(proof.reason)))
        }
      }
      if(scenario==='single-json-plan') {
        tool=turn===0
        name='apply_formatting'
        args={revision:1,requirements:[{id:'heading-work',label:'统一标题格式'},{id:'abstract-work',label:'整理摘要格式'}],
          operations:[{scope:'indices',indices:[0],font:{size:16}},{scope:'indices',indices:[1],paragraph:{alignment:'Centered'}}],
          batches:[{itemId:'heading-work',end:1,label:'标题批次'},{itemId:'abstract-work',end:2,label:'摘要批次'}]}
      }
      if(scenario==='ledger-resume') {
        tool=[0,1,3,4].includes(turn)
        const ids=['heading-work','abstract-work']
        if(turn===0){name='update_task_checklist';args={items:ids.map((id,i)=>({id,label:['统一标题格式','整理摘要格式'][i],state:'pending'}))}}
        if(turn===1||turn===3){name='apply_formatting';args={revision:turn===1?1:2,operations:[{scope:'indices',indices:[0],font:{size:turn===1?16:20}}],batches:[{itemId:ids[0],end:1,label:'标题批次'}]}}
        if(turn===1){args.operations.push({scope:'indices',indices:[999],font:{size:22}});args.batches.push({itemId:ids[1],end:2,label:'须重新定位的摘要批次'})}
        if(turn===4){name='apply_formatting';args={revision:2,operations:[{scope:'indices',indices:[1],paragraph:{alignment:'Centered'}}],batches:[{itemId:ids[1],end:1,label:'摘要批次'}]}}
      }
      if (scenario === 'bound-tables' || scenario === 'scoped-tables') tool = false
      if (scenario === 'scoped-table-write') {
        tool = turn < 2
        name = 'convert_tabular_text'
        args = {revision:1,indices:Array.from({length:7},(_,i)=>i+(turn===0?1:9))}
      }
      const delta=tool?{role:'assistant',tool_calls:[{index:0,id:`${scenario}-${turn}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:scenario==='ordinary-ledger'&&turn===0?'首轮还没修改。':'结束本机测试。'}
      res.writeHead(200,{'content-type':'text/event-stream'})
      for(const [d,f] of [[delta,null],[{},tool?'tool_calls':'stop']]) res.write(`data: ${JSON.stringify({id:'contract',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:documentModelDelta(d),finish_reason:f}]})}\n\n`)
      res.end('data: [DONE]\n\n')
    } catch(error){ failure=error;res.writeHead(400).end() }
  })
  const endpoint=await listen(model)
  t.after(async()=>{if(app)await close(app);await close(model);await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150})})
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:'local-contract-only',MODEL_BASE_URL:endpoint+'/v1'})
  const {createApiMiddleware}=await import('../server/api.ts')
  app=createServer(createApiMiddleware());const base=(await listen(app))+'/api/documents'
  const rows = [
    ['存在问题\t原因分析\t主要影响', ...Array.from({length:6}, (_, i) => `问题${i}\t原因${i}\t影响${i}`)],
    ['指标\t公开数据\t分析含义', ...Array.from({length:6}, (_, i) => `指标${i}\t数据${i}\t含义${i}`)],
  ]
  const parts = unpack(documentFixture(richParagraph('保留标题','<w:outlineLvl w:val="0"/>') +
    rows.map(group => group.map(row=>richParagraph(row)).join('')).join(richParagraph('保留正文'))))
  const relationship = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const patchPart = (name, marker, replacement) => {
    parts[name] = new TextEncoder().encode(new TextDecoder().decode(parts[name]).replace(marker,replacement))
  }
  patchPart('word/document.xml','<w:sectPr>',`<w:sectPr><w:footerReference xmlns:r="${relationship}" r:id="tableFooter" w:type="default"/>`)
  patchPart('word/_rels/document.xml.rels','</Relationships>',`<Relationship Id="tableFooter" Type="${relationship}/footer" Target="footerTest.xml"/></Relationships>`)
  patchPart('[Content_Types].xml','</Types>','<Override PartName="/word/footerTest.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>')
  parts['word/footerTest.xml'] = new TextEncoder().encode(`<w:ftr xmlns:w="${W}">${richParagraph('保留页脚')}</w:ftr>`)
  const tableDocument = zipSync(parts)
  const notice = documentFixture(richParagraph('关于工作的通知') + richParagraph('请各单位落实。') + richParagraph('保留正文'))
  const chapter = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')
  const thesis = documentFixture(chapter('Abstract') + richParagraph('Brbrbr.') + chapter('第一章 测试') +
    richParagraph('中文测试，english test。') + chapter('第二章 测试') + richParagraph('Brbrbr.'))
  for (scenario of ['local-plan-notice', 'local-plan-thesis', 'local-plan-outside']) await t.test(scenario, async () => {
    turns = 0; first = undefined
    const isNotice = scenario === 'local-plan-notice'
    const start = isNotice ? notice : thesis
    const message = isNotice
      ? '仅将首段通知标题设为20磅并居中，将“请各单位落实。”这一段加粗。其余段落保持原样。完成后回读核验。'
      : '仅修改正文中的“中文测试，english test。”和第二章正文“Brbrbr.”这两段，字号改为13磅，行距改为1.5倍。英文摘要中也有“Brbrbr.”，请保留摘要原样。其余文字、目录、分节保持原样，最后回读核验。'
    const upload = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, body: start })
    assert.equal(upload.status, 201)
    const url = `${base}/${(await upload.json()).id}`
    const response = await fetch(url + '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, revision: 1 }), signal: AbortSignal.timeout(15000) })
    assert.equal(response.status, 200)
    const events = await response.text()
    if (failure) throw failure
    const result = frames(events, 'task_result').at(-1)
    const saved = new Uint8Array(await (await fetch(url + '/file')).arrayBuffer())
    if (scenario === 'local-plan-outside') {
      assert.ok(frames(events, 'tool').some(event => event.state === 'error'))
      assert.equal(result.currentRevision, 1)
      assert.deepEqual(saved, new Uint8Array(start))
      return
    }
    assert.equal(result.state, 'complete')
    assert.equal(result.currentRevision, 2)
    const before = await inspect(start), after = await inspect(saved)
    assert.deepEqual(after.paragraphs.map(p => p.text), before.paragraphs.map(p => p.text))
    if (isNotice) {
      assert.equal(after.paragraphs[0].font.size, 20)
      assert.equal(after.paragraphs[0].paragraph.alignment, 'Centered')
      assert.equal(after.paragraphs[1].font.bold, true)
      assert.deepEqual(after.paragraphs[2], before.paragraphs[2])
    } else {
      assert.deepEqual(after.paragraphs[1], before.paragraphs[1])
      for (const index of [3, 5]) {
        assert.equal(after.paragraphs[index].font.size, 13)
        assert.equal(after.paragraphs[index].lineSpacing.multiple, 1.5)
      }
    }
  })
  for (scenario of ['repeat','oscillate','compliant','unrelated-proof','batch-repeat','batch-conflict','repeat-read','full-conflict','mixed-omission','ordinary-ledger','single-json-plan','plan-before-read','ledger-unbound','ledger-invalid','ledger-resume','bound-tables','scoped-tables','scoped-table-write']) await t.test(scenario,async()=>{
    turns=0;first=undefined
    const tableScenario = ['bound-tables','scoped-tables','scoped-table-write'].includes(scenario)
    const start=tableScenario?tableDocument:['unrelated-proof','batch-repeat','batch-conflict','mixed-omission'].includes(scenario)?documentFixture(richParagraph('保留正文')+richParagraph('目标段落','<w:outlineLvl w:val="0"/>')):fixture(scenario==='compliant')
    const upload=await fetch(base,{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:start})
    assert.equal(upload.status,201)
    const url=`${base}/${(await upload.json()).id}`
    const messages={repeat:'把第二段改为居中。','repeat-read':'只检查格式','unrelated-proof':'设置标题居中；标题字号12磅','full-conflict':'全文排版：正文12磅','mixed-omission':'设置标题居中；生成正式目录；正文页码从1开始。','ordinary-ledger':'整理这个文档','plan-before-read':'调整摘要标题的对齐为居中','bound-tables':'两组数据做成三线表。标题和正文保持原样。','scoped-tables':'将第二组数据做成三线表。'}
    const message=(scenario==='scoped-table-write'?messages['scoped-tables']:messages[scenario])??(scenario.startsWith('ledger-') || scenario==='single-json-plan'?'整理这个文档':scenario.startsWith('batch-')?'统一标题居中':'只改第二段为居中，其余保持不变。')
    const response=await fetch(url+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message,revision:1}),signal:AbortSignal.timeout(15000)})
    assert.equal(response.status,200)
    const body=await response.text()
    if(failure) throw failure
    const result=frames(body,'task_result').at(-1)
    assert.ok(result,body)
    const saved=Buffer.from(await (await fetch(url+'/file')).arrayBuffer())
    if (scenario === 'plan-before-read') {
      const events = frames(body,'tool')
      assert.ok(events.some(event=>event.id==='plan-before-read-1'&&event.state==='error'), '未登记清单仍可写入文档')
      assert.ok(events.some(event=>event.id==='plan-before-read-2'&&event.state==='complete'), '定位目标无需先登记清单')
      assert.ok(events.some(event=>event.id==='plan-before-read-4'&&event.state==='complete'))
      assert.deepEqual(events.filter(event=>event.state==='running'&&event.name==='read_document').map(event=>event.label),
        ['读取文档概况','核对 1 处指定段落','按关键词定位段落'])
      const checklistFrame = body.indexOf('"id":"abstract-center"')
      assert.ok(checklistFrame >= 0 && checklistFrame < body.indexOf('event: document'))
      assert.deepEqual(result.checklist.items.map(item=>item.id), ['abstract-center'])
      assert.equal(result.currentRevision,2)
      assert.equal(result.state,'complete')
      assert.equal(properties(saved)[1].getElementsByTagNameNS(W,'jc')[0]?.getAttributeNS(W,'val'),'center')
      return
    }
    if (scenario === 'scoped-tables') {
      assert.equal(result.state,'partial')
      assert.equal(result.requirementsVerified,false)
      assert.equal(result.verifiedRequirements,undefined)
      assert.equal(result.currentRevision,1)
      assert.deepEqual(saved,Buffer.from(start))
      return
    }
    if (scenario === 'scoped-table-write') {
      assert.ok(frames(body,'tool').some(event=>event.id==='scoped-table-write-0'&&event.state==='error'))
      assert.equal(result.currentRevision,2)
      assert.equal(result.state,'complete')
      assert.deepEqual(result.verifiedRequirements,{revision:2,itemIds:['structure-table-9']})
      const data = await inspect(saved)
      assert.deepEqual(data.tables.map(item=>[item.rows,item.columns,item.appearance.threeLine]),[[7,3,true]])
      assert.deepEqual(data.cells.map(cell=>cell.text),rows[1].flatMap(row=>row.split('\t')))
      assert.deepEqual(data.paragraphs.filter(p=>!p.tableNestingLevel).slice(1,8).map(p=>p.text),rows[0])
      return
    }
    if (scenario === 'bound-tables') {
      const data = await inspect(saved)
      assert.deepEqual(data.tables.map(({rows,columns,appearance})=>[rows,columns,appearance.threeLine]), [[7,3,true],[7,3,true]])
      assert.deepEqual(data.cells.map(cell=>cell.text), rows.flat().flatMap(row=>row.split('\t')))
      assert.deepEqual(data.paragraphs.filter(p=>!p.tableNestingLevel).map(p=>p.text), ['保留标题','保留正文'])
      assert.equal(result.state,'complete')
      assert.deepEqual(result.verifiedRequirements,{revision:result.currentRevision,itemIds:['structure-table-1','structure-table-9']})
      assert.deepEqual(result.structuralAudit.map(check=>check.passed),[true,true])
      const download = await fetch(url+`/file?revision=${result.currentRevision}`)
      assert.equal(download.headers.get('x-document-revision'),String(result.currentRevision))
      assert.deepEqual(Buffer.from(await download.arrayBuffer()),saved)
      assert.equal((await fetch(url+`/directory-pages?revision=${result.currentRevision}`)).status,404)
      const before=unpack(start), after=unpack(saved)
      for (const key of Object.keys(before)) if (key !== 'word/document.xml') assert.deepEqual(after[key],before[key],key)
      assert.equal(xml(after['word/document.xml']).getElementsByTagNameNS(W,'footerReference')[0]?.getAttributeNS(relationship,'id'),'tableFooter')
      return
    }
    if(scenario==='ordinary-ledger') {
      assert.deepEqual(result.committedRevisions.map(c=>c.revision),[2])
      assert.equal(result.state,'complete');assert.equal(result.requirementsVerified,false)
      assert.deepEqual(result.checklist.items.map(i=>[i.id,i.state,i.proof?.revision,i.proof?.passed]),[['heading-work','addressed',2,true],['abstract-work','addressed',2,true]])
      assert.ok(frames(body,'tool').some(t=>t.id==='ordinary-ledger-2'&&t.state==='complete'))
      assert.equal(frames(body,'reply_reset').length,0)
      const history=await (await fetch(url+'/chat')).json()
      assert.deepEqual(history.messages.filter(m=>m.role==='assistant').map(m=>m.text),['结束本机测试。'])
      assert.equal(properties(saved)[0].getElementsByTagNameNS(W,'sz')[0]?.getAttributeNS(W,'val'),'32')
      assert.equal(properties(saved)[1].getElementsByTagNameNS(W,'jc')[0]?.getAttributeNS(W,'val'),'center')
      return
    }
    if(scenario==='single-json-plan') {
      assert.equal(result.state,'complete')
      assert.equal(result.committedRevisions.length,1)
      assert.equal(result.checklist.items.length,2)
      assert.ok(result.checklist.items.every(item=>item.proof?.passed === true && item.revision===2))
      const updates = frames(body,'tool').filter(event=>event.state==='running')
      assert.equal(new Set(updates.map(event=>event.id)).size,1)
      assert.deepEqual(updates.map(event=>event.summary).filter(Boolean),['标题批次','摘要批次'])
      assert.match(updates[0].input,/"requirements"/u)
      return
    }
    if(scenario==='ledger-resume') {
      assert.equal(turns,3)
      assert.equal(result.state,'partial');assert.equal(result.currentRevision,2)
      assert.deepEqual(result.checklist.items.map(i=>i.state),['addressed','awaitingVerification'])
      const resume=await fetch(url+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'继续处理剩余要求',revision:2,resumeTaskId:result.taskId}),signal:AbortSignal.timeout(15000)})
      const trace=await resume.text(), done=frames(trace,'task_result').at(-1)
      if(failure) throw failure
      assert.equal(resume.status,200);assert.equal(done?.state,'complete',trace)
      assert.equal(done.taskId,result.taskId)
      assert.deepEqual(frames(trace,'document').map(event=>event.revision),[3])
      assert.ok(frames(trace,'tool').some(event=>event.id==='ledger-resume-3'&&event.state==='error'))
      assert.deepEqual(done.checklist.items.map(i=>[i.state,i.proof?.revision]),[['addressed',3],['addressed',3]])
      const final=Buffer.from(await (await fetch(url+'/file?revision=3')).arrayBuffer())
      assert.equal(canonical(properties(final)[0]),canonical(properties(saved)[0]))
      assert.equal(properties(final)[1].getElementsByTagNameNS(W,'jc')[0]?.getAttributeNS(W,'val'),'center')
      return
    }
    if(scenario.startsWith('ledger-')) {
      const unbound=scenario==='ledger-unbound'
      assert.equal(result.state,'partial')
      assert.equal(result.committedRevisions.length,unbound?1:0)
      assert.equal(result.checklist.continuations,0)
      assert.equal(result.checklist.stopReason,'scope-pending')
      assert.ok(result.checklist.items.every(i=>i.state==='pending'))
      assert.ok(frames(body,'tool').some(t=>t.id===`${scenario}-2`&&t.state==='complete'))
      if(!unbound) assert.deepEqual(saved,Buffer.from(start))
      return
    }
    if(scenario==='repeat-read') {
      assert.deepEqual(first.map(op=>op.name), ['read_document', 'read_context'])
      assert.deepEqual(saved,Buffer.from(start));assert.equal(turns,5);return
    }
    if(scenario==='unrelated-proof') {
      assert.equal(result.state,'partial');assert.ok(result.checklist.items.some(i=>i.label==='设置标题居中'&&!i.proof?.passed))
      assert.equal(properties(saved)[1].getElementsByTagNameNS(W,'jc').length,0)
      assert.match(body,/"id":"unrelated-proof-1","state":"error"/u);return
    }
    if(scenario==='full-conflict') {
      assert.ok(first.some(op => op.name === 'verify_document'));assert.equal(result.state,'partial');assert.equal(result.committedRevisions.length,0)
      assert.deepEqual(saved,Buffer.from(start));assert.match(body,/"id":"full-conflict-0","state":"error"/u);return
    }
    if(scenario==='mixed-omission') {
      const names=first.map(op=>op.name)
      for(const name of ['format_content','format_structure','verify_document'])assert.ok(names.includes(name),name)
      assert.equal(result.state,'partial');assert.equal(result.committedRevisions.length,1)
      assert.ok(result.checklist.items.find(item=>item.label==='设置标题居中')?.proof?.passed)
      assert.equal(result.checklist.items.find(item=>item.id==='structure-native-toc')?.state,'awaitingVerification')
      assert.equal(result.checklist.items.find(item=>item.id==='section-page-numbers-unverified')?.state,'needsDecision')
      assert.match(body,/"id":"mixed-omission-1","state":"error"/u)
      return
    }
    if(scenario==='batch-conflict') {
      assert.deepEqual(saved,Buffer.from(start));assert.equal(result.committedRevisions.length,0);assert.match(body,/"id":"batch-conflict-0","state":"error"/u);return
    }
    if(scenario==='batch-repeat') {
      assert.equal(result.committedRevisions.length,1);assert.deepEqual(result.plans[0].steps.map(step=>step.state),['committed','alreadySatisfied']);return
    }
    assert.equal(properties(saved)[1].getElementsByTagNameNS(W,'jc')[0]?.getAttributeNS(W,'val'),'center')
    assert.equal(canonical(properties(saved)[0]),canonical(properties(start)[0]))
    const before=unpack(start),after=unpack(saved)
    for (const path of Object.keys(before).filter(path=>path!=='word/document.xml')) assert.deepEqual(after[path],before[path],path)
    const count=scenario==='compliant'?0:1
    assert.equal(result.committedRevisions.length,count)
    assert.equal(frames(body,'document').length,count)
    assert.equal(result.currentRevision,1+count)
    assert.equal(result.state,'complete')
    assert.equal(turns,0)
    const {result:{metrics}} = await (await fetch(url+'/task')).json()
    assert.equal(metrics.modelRequests,0)
    assert.equal(metrics.effectiveReads,0)
    assert.equal(frames(body,'tool').length,0)
  })
})
