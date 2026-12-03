import { declaredDocumentOperations, documentModelDelta } from './helpers/document-model-tools.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { format, inspect } from '../server/engine.mjs'
import { sameDocumentParts, unpack } from '../server/document/package.mjs'
import { prepareNativeToc, writeNativeToc } from '../server/document/directory/native-toc.mjs'
import { documentFixture, richParagraph, table } from './helpers/docx-fixture.mjs'
import { scopedTableWidthRequest } from '../server/document/tasks/scoped-table-width.mjs'

const contentType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

test('the live chat boundary separates host instructions and produces equivalent DOCX for ordinary paraphrases', {timeout:30000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'docx-prompt-test-'))
  let app, scenario, first, calls, failure
  const close = server => {
    server.closeAllConnections()
    return new Promise(resolve=>server.close(resolve))
  }
  const model = createServer(async (req,res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const {messages,tools} = JSON.parse(Buffer.concat(chunks))
      const user = messages.findLast(message=>message.role==='user')
      const snapshot = messages.find(message=>message.role==='user' && message.content.startsWith?.('[宿主任务快照'))
      assert.match(messages[0].content,/你是文顺，专业的、精通多文档排版的助手。/u)
      assert.match(messages[0].content,/\[当前任务指引\]/u)
      if (!calls) {
        first = declaredDocumentOperations(tools).map(op=>op.name)
        const userText=typeof user.content==='string' ? user.content : user.content.map(part=>part.text).join('')
        assert.equal(userText,scenario.request)
        assert(!messages[0].content.includes(scenario.request))
        const context=JSON.parse(snapshot.content.split('\n')[1])
        if (scenario.snapshot) assert.deepEqual(context.pageNumbers,scenario.snapshot)
        if (scenario.selection) assert.deepEqual(context.selection,{index:scenario.selection.index,text:scenario.selection.text})
      }
      const action = scenario.actions[calls++]
      const delta = action ? {role:'assistant',tool_calls:[{index:0,id:`call-${calls}`,type:'function',function:{name:action.name,arguments:JSON.stringify(action.args)}}]} : {role:'assistant',content:'已核对保存稿。'}
      res.writeHead(200,{'content-type':'text/event-stream'})
      for (const [value,finish] of [[delta,null],[{},action?'tool_calls':'stop']]) {
        const chunk = {id:'prompt-test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:documentModelDelta(value),finish_reason:finish}]}
        res.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      res.end('data: [DONE]\n\n')
    } catch (error) {
      failure = error
      res.writeHead(400).end()
    }
  }).listen(0,'127.0.0.1')
  t.after(async()=>{ if(app)await close(app); await close(model); await rm(root,{recursive:true,force:true}) })
  await once(model,'listening')
  process.env.DOCX_DATA_DIR = root
  process.env.MODEL_API_KEY = 'local-test'
  process.env.MODEL_BASE_URL = `http://127.0.0.1:${model.address().port}/v1`
  const {startServer} = await import('../server/api.mjs')
  app = startServer({port:0,staticRoot:null})
  await once(app,'listening')
  const base = `http://127.0.0.1:${app.address().port}/api/documents`
  async function replay(bytes, options) {
    scenario=options; calls=0; first=undefined; failure=undefined
    const uploaded = await fetch(base,{method:'POST',headers:{'content-type':contentType},body:bytes})
    assert.equal(uploaded.status,201)
    const {id} = await uploaded.json()
    const response = await fetch(`${base}/${id}/chat`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:options.wireRequest??options.request,revision:1,selection:options.selection})})
    assert(response.ok)
    const stream = await response.text()
    if(failure)throw failure
    const {result} = await (await fetch(`${base}/${id}/task`)).json()
    const saved = new Uint8Array(await (await fetch(`${base}/${id}/file`)).arrayBuffer())
    const history=options.history ? await (await fetch(`${base}/${id}/chat`)).json() : undefined
    return {id,saved,result,first,stream,calls,history}
  }
  const source = documentFixture(richParagraph('第一章','<w:outlineLvl w:val="0"/><w:sectPr/>') + richParagraph('保留正文'))
  const initial = (await format(source,[{scope:'sectionPageNumbers',sections:[{index:0,format:'decimal',start:4},{index:1,format:'lowerRoman',start:3}]}])).bytes
  const pageRule = {index:1,format:'lowerRoman',start:1}
  const pageAction = {name:'set_section_page_numbers',args:{revision:1,sections:[pageRule]}}
  const pageOutputs = []
  for (const request of ['把第二节的页码从1开始编','把第二节的页号从1开始编','第二节从第 1 页重新编排。']) {
    const out = await replay(initial,{request,snapshot:[pageRule],actions:[pageAction]})
    assert(out.first.includes(pageAction.name))
    assert.equal(out.result.state,'complete')
    assert(out.result.checklist.items.some(item=>item.id==='page-number-section-1'&&item.proof?.passed))
    const {pageNumbers} = await inspect(out.saved)
    assert.deepEqual(pageNumbers.map(({format,start})=>[format,start]),[['decimal','4'],['lowerRoman','1']])
    const before=unpack(initial), after=unpack(out.saved)
    for(const key of Object.keys(before).filter(key=>key!=='word/document.xml')) assert.deepEqual(after[key],before[key],key)
    assert.deepEqual(Object.keys(after).sort(),Object.keys(before).sort())
    pageOutputs.push(out.saved)
  }
  for (const output of pageOutputs) assert(sameDocumentParts(output,pageOutputs[0]))
  const wrongSection = await replay(initial,{request:'把第二节的页号从1开始编',actions:[{...pageAction,args:{revision:1,sections:[{...pageRule,index:0}]}}]})
  assert.match(wrongSection.stream,/"state":"error","name":"apply_formatting"/u)
  assert(sameDocumentParts(wrongSection.saved,initial))
  const unrelatedWrite = await replay(initial,{request:'只把第二节的页号从1开始编',actions:[{name:'apply_formatting',args:{revision:1,operations:[{scope:'ensurePageNumbers'}]}}]})
  assert(!unrelatedWrite.first.includes('apply_formatting'))
  assert(sameDocumentParts(unrelatedWrite.saved,initial))
  const toc = writeNativeToc(await prepareNativeToc(source,{mode:'insert',paragraphIndex:0}))
  const tocOutputs = []
  for (const request of ['请刷新现有目录','请刷新现有原生目录','请刷新现有的章节索引','Refresh the existing chapter index.']) {
    const out = await replay(toc,{request,actions:[{name:'update_native_toc',args:{revision:1,mode:'refresh'}}]})
    assert(out.first.includes('update_native_toc'))
    assert(!out.first.includes('apply_formatting'))
    assert(out.result.checklist.items.some(item=>item.id==='structure-native-toc'&&item.proof?.passed))
    tocOutputs.push(out.saved)
  }
  for (const output of tocOutputs) assert(sameDocumentParts(output,tocOutputs[0]))
  const omitted = await replay(toc,{request:'请刷新现有的章节索引',actions:[]})
  assert.equal(omitted.result.state,'partial')
  assert(!omitted.result.checklist.items.find(item=>item.id==='structure-native-toc')?.proof?.passed)
  const missing = await replay(source,{request:'请刷新现有目录',actions:[]})
  assert.equal(missing.result.state,'partial')
  assert(sameDocumentParts(missing.saved,source))
  const protectedToc = await replay(toc,{request:'章节索引保持原样。',actions:[]})
  assert(!protectedToc.first.includes('update_native_toc'))
  assert(sameDocumentParts(protectedToc.saved,toc))
  const protectedRow = await replay(toc,{request:'整理版式。章节索引保持原样。',actions:[{name:'apply_formatting',args:{revision:1,operations:[{scope:'indices',indices:[0],font:{size:20}}]}}]})
  assert.match(protectedRow.stream,/"state":"error","name":"apply_formatting"/u)
  assert(sameDocumentParts(protectedRow.saved,toc))
  const selection={index:1,paragraph:'保留正文',text:'正文'}
  const selected=await replay(source,{request:'把选中文字加粗',wireRequest:'[当前编辑器选区提示：选中文字“正文”。若明确针对全文，则按全文执行。]\n把选中文字加粗',selection,
    actions:[{name:'apply_local_format',args:{revision:1}}]})
  assert.equal(selected.calls,0)
  assert.equal(selected.result.state,'complete')

  const fitRequest='只把第1张表格适配到所在节版心内，保持列宽比例，其他表格不改。'
  const tableBlock=table([['甲','乙']])
  const overwideTable=tableBlock.replaceAll('w:w="9000"','w:w="10000"').replaceAll('w:w="4500"','w:w="5000"')
  const tableSource=documentFixture(overwideTable+table([['丙','丁']]))
  const expected=(await format(tableSource,[{scope:'fitTableWidth',tableIndex:0}])).bytes
  const fitted=await replay(tableSource,{request:fitRequest,actions:[],history:true})
  assert.equal(fitted.calls,0)
  assert.equal(fitted.result.metrics.modelRequests,0)
  assert.equal(fitted.result.state,'complete')
  assert.equal(fitted.result.committedRevisions.length,1)
  assert.equal(fitted.result.checklist.items[0].proof.passed,true)
  assert(sameDocumentParts(fitted.saved,expected))
  assert(fitted.history.messages.some(entry=>entry.role==='user'&&entry.text===fitRequest))
  assert(fitted.history.messages.some(entry=>entry.role==='assistant'&&entry.text.includes('已保存')))
  const repeat=await replay(fitted.saved,{request:fitRequest,actions:[]})
  assert.equal(repeat.result.state,'complete')
  assert.equal(repeat.result.committedRevisions.length,0)
  const missingTable=await replay(source,{request:fitRequest,actions:[]})
  assert.equal(missingTable.calls,0)
  assert.equal(missingTable.result.checklist.items[0].state,'needsDecision')
  assert(sameDocumentParts(missingTable.saved,source))
  const resumeTable = message=>fetch(`${base}/${missingTable.id}/chat`,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({message,revision:1,resumeTaskId:missingTable.result.taskId})})
  assert.equal((await resumeTable('把第2张表格适配到版心内')).status,422)
  const resumedTable=await resumeTable('继续处理剩余要求')
  assert(resumedTable.ok)
  await resumedTable.text()
  const {result:resumedTableResult}=await (await fetch(`${base}/${missingTable.id}/task`)).json()
  assert.equal(calls,0)
  assert.equal(resumedTableResult.scopedTableWidth,1)
  assert.equal(resumedTableResult.checklist.items.length,1)
  assert.equal(resumedTableResult.checklist.items[0].state,'needsDecision')
  assert.equal(resumedTableResult.currentRevision,1)
  assert.equal(scopedTableWidthRequest('把第二十２张表格适配到版心内。'),undefined)
  assert.equal(scopedTableWidthRequest('把第二十二张表格适配到版心内。'),22)
  const nested=documentFixture(tableBlock.replace('</w:tc>',`${tableBlock}<w:p/></w:tc>`)+tableBlock)
  assert((await inspect(nested)).tables.some(entry=>!entry.topLevel))
  const fallback=await replay(nested,{request:fitRequest,actions:[]})
  assert(fallback.calls>0)
  assert(sameDocumentParts(fallback.saved,nested))
  const mixed=await replay(tableSource,{request:fitRequest+'标题也改为居中。',actions:[]})
  assert(mixed.calls>0)
})
