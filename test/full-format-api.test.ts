import { declaredDocumentOperations, documentModelDelta } from './helpers/document-model-tools.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {zipSync} from 'fflate'
import {documentFixture, richParagraph, table} from './helpers/docx-fixture.ts'
import {runDocumentJob} from '../server/document/document-jobs.ts'
import {unpack} from '../server/document/package.ts'
import {format} from '../server/engine.ts'
import {inspect} from '../server/document/structure.ts'
import {layoutTemplateRoles} from '../server/document/templates/layout-template-roles.ts'
import {assertFullRuleValues, requestsSignatureTogether} from '../server/document/tasks/task-intent.ts'

test('full formatting changes only the explicitly identified cover title', async () => {
  const source = documentFixture(['本科毕业设计', '示例论文题名', '作者：张三'].map(text => richParagraph(text)).join(''))
  const rule = { role: 'coverTitle', targetText: '示例论文题名', font: { bold: true }, paragraph: { alignment: 'Centered' } }
  const request = '封面题名“示例论文题名”居中加粗。'
  assertFullRuleValues(request, [rule])
  assert.throws(() => assertFullRuleValues(request, []), /遗漏/)
  assert.throws(() => assertFullRuleValues(request, [{ ...rule, targetText: '作者：张三' }]), /文字不一致/)
  const freeze = rules => runDocumentJob('full-freeze', { bytes: source, revision: 1, rules, options: { atomic: true } })
  await assert.rejects(freeze([{ ...rule, targetText: '作者：张三' }]), /无法.*绑定封面题名/)
  const manifest = await freeze([rule])
  const { result } = await runDocumentJob('batch', { source, revision: 1, batch: { kind: 'full-format', manifest } })
  const before = await inspect(source)
  const after = await inspect(result.bytes)
  assert.equal(after.paragraphs[1].paragraph.alignment, 'Centered')
  assert.equal(after.paragraphs[1].font.bold, true)
  assert.deepEqual(after.paragraphs.map(p => p.text), before.paragraphs.map(p => p.text))
  for (const index of [0, 2]) assert.deepEqual(after.paragraphs[index], before.paragraphs[index])
  assert.equal(result.verification.preservation.passed, true)
  assert.equal(result.verification.coveragePassed, true)
})

test('full and template body formatting exclude a bounded signature block after a section heading', async () => {
  const heading = richParagraph('保密协议', '<w:outlineLvl w:val="0"/>')
  const signature = ['（以下无正文）', '', '甲方：示例机构', '（盖章）', '法定代表人或授权委托人：（签字）',
    '年    月    日', '乙方：', '（盖章）', '法定代表人或授权委托人：（签字）', '年    月    日']
  const source = documentFixture(heading + ['条款正文。', ...signature, '后续协议正文。']
    .map(text => richParagraph(text, '', '<w:sz w:val="28"/>')).join(''))
  const data = await inspect(source)
  const roles = layoutTemplateRoles(data, true)
  const manifest = await runDocumentJob('full-freeze', {
    bytes: source, revision: 1, rules: [{ role: 'body', font: { size: 12 } }],
  })
  assert.deepEqual(manifest.groups[0].targets.map(target => target.index), [1, 12])
  assert.deepEqual([...roles].filter(([, role]) => role === 'body').map(([index]) => index), [1, 12])
  const { result } = await runDocumentJob('batch', { source, revision: 1, batch: { kind: 'full-format', manifest } })
  const saved = await inspect(result.bytes)
  assert.deepEqual(saved.paragraphs.slice(2, 12).filter(p => p.text.trim()).map(p => p.font.size), Array(9).fill(14))
  assert.equal(result.verification.preservation.passed, true)

  assert.equal(requestsSignatureTogether('请统一全文排版。各组签署栏保持同页。'), true)
  assert.equal(requestsSignatureTogether('签署栏保持同页。签署栏分页不要改。'), false)
  assert.equal(requestsSignatureTogether('请保留签署栏原有格式。'), false)
  const withLayout = { ...manifest, structure: { keepSignaturesTogether: true } }
  const { result: grouped } = await runDocumentJob('batch', {
    source, revision: 1, batch: { kind: 'full-format', manifest: withLayout },
  })
  assert.equal(grouped.verification.structures.find(item => item.role === 'signature-layout').state, 'addressed')
  const arranged = await inspect(grouped.bytes)
  for (const paragraph of arranged.paragraphs.slice(4, 12)) {
    assert.equal(paragraph.pagination.keepLines, true)
    assert.equal(Boolean(paragraph.pagination.keepNext), paragraph.index < 11)
    assert.equal(paragraph.font.size, 14)
  }
  assert.equal(arranged.paragraphs[2].pagination.keepNext, data.paragraphs[2].pagination.keepNext)
  assert.equal(arranged.paragraphs[12].pagination.keepNext, data.paragraphs[12].pagination.keepNext)

  const forcedBreak = (await format(source, [{ scope: 'indices', indices: [8], paragraph: { pageBreakBefore: true } }])).bytes
  const blocked = await runDocumentJob('full-freeze', {
    bytes: forcedBreak, revision: 1, rules: [{ role: 'body', font: { size: 12 } }],
    options: { atomic: true, structure: { keepSignaturesTogether: true } },
  })
  const { result: rejected } = await runDocumentJob('batch', {
    source: forcedBreak, revision: 1, batch: { kind: 'full-format', manifest: blocked },
  })
  assert.equal(rejected.verification.structures.find(item => item.role === 'signature-layout').state, 'blocked')
  assert.equal((await inspect(rejected.bytes)).paragraphs[8].pagination.pageBreakBefore, true)
})

test('full-format Worker composes paragraph, existing TOC and section changes before producing a verified draft', async()=>{
  const toc='<w:sdt><w:sdtPr/><w:sdtContent>'+richParagraph('原有目录','<w:pStyle w:val="TOCHeading"/>')
    +'<w:p><w:r><w:instrText> TOC \\o "1-3" \\h </w:instrText></w:r></w:p></w:sdtContent></w:sdt>'
  const split='<w:p><w:pPr><w:sectPr/></w:pPr></w:p>'
  const landscape='<w:p><w:pPr><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:pPr></w:p>'
  const bytes=documentFixture(richParagraph('封面')+split+richParagraph('前置页')+toc+split
    +richParagraph('第一章','<w:outlineLvl w:val="0"/>')+richParagraph('正文甲')+split
    +table([['表内甲']])+landscape+richParagraph('第二章','<w:outlineLvl w:val="0"/>')+richParagraph('正文乙'))
  const manifest=await runDocumentJob('full-freeze',{bytes,revision:1,rules:[{role:'body',font:{size:12}},{role:'tableText',font:{size:10.5}}],options:{
    skipUncertain:true,structure:{tocLevels:3,page:{sectionIndices:[2],page:{widthTwips:11906,heightTwips:16838,orientation:'portrait'},margins:{left:1701,right:1417,top:1417,bottom:1417},columns:{count:2,spacingTwips:0,separator:true}},pageNumbers:[{index:0,format:'hidden'},{index:1,format:'lowerRoman',start:1},{index:2,format:'decimal',start:1,alignment:'center'},{index:3,format:'decimal'},{index:4,format:'decimal'}]},
  }})
  const {result}=await runDocumentJob('batch',{source:bytes,batch:{kind:'full-format',manifest},revision:1})
  const {inspect}=await import('../server/engine.ts')
  const after=await inspect(result.bytes)
  assert.equal(result.verification.preservation.passed,true)
  assert.equal(result.verification.coveragePassed,true)
  assert.equal(after.paragraphs.find(p=>p.text==='原有目录')?.text,'原有目录')
  assert.equal(after.paragraphs.find(p=>p.text==='表内甲').font.size,10.5)
  assert.equal(after.sections[2].margins.left,1701)
  assert.deepEqual(after.sections[2].columns,{equalWidth:true,explicit:true,count:2,spacingTwips:0,separator:true})
  const original=await inspect(bytes)
  for(const i of [0,1,3,4]) {
    assert.deepEqual(after.sections[i].margins,original.sections[i].margins)
    assert.deepEqual(after.sections[i].page,original.sections[i].page)
    assert.deepEqual(after.sections[i].columns,original.sections[i].columns)
  }
  assert.equal(after.sections[3].page.orientation,'landscape')
  assert.deepEqual(after.pageNumbers.map(p=>[p.format,p.start,p.footers.flatMap(f=>f.pageFields).length]),[['decimal',null,0],['lowerRoman','1',1],['decimal','1',1],['decimal',null,1],['decimal',null,1]])
})

const source=documentFixture(richParagraph('目录')+richParagraph('第一章 方法','<w:pStyle w:val="Heading1"/>')
  +richParagraph('第一段正文','', '<w:sz w:val="24"/>')+richParagraph('第二段正文')
  +'<w:p><w:bookmarkStart w:id="1" w:name="ref"/><w:r><w:t>第三段正文</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>'
  +table([['保留表格']]))
const rules=[{role:'body',font:{size:12}}]

test('structure retry preserves passed paragraph evidence and refuses a different draft',async()=>{
  const toc='<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:instrText> TOC \\o "1-3" \\h </w:instrText></w:r></w:p></w:sdtContent></w:sdt>'
  const bytes=documentFixture(toc+richParagraph('第一章','<w:outlineLvl w:val="0"/>')+richParagraph('正文内容'))
  const manifest=await runDocumentJob('full-freeze',{bytes,rules,revision:1,options:{atomic:true,skipUncertain:true}})
  const {result:first}=await runDocumentJob('batch',{source:bytes,batch:{kind:'full-format',manifest},revision:1})
  assert.equal(first.verification.passed,1)
  // Model a persisted receipt from the previous engine, before this TOC was supported.
  const previous={...first.verification,coveragePassed:false,structures:[{role:'toc',label:'目录',state:'blocked'}]}
  const batch={kind:'full-format',manifest:{...manifest,structure:{tocLevels:3}},previous}
  const {result}=await runDocumentJob('batch',{source:first.bytes,batch,revision:2})
  assert.equal(result.verification.revision,3)
  assert.equal(result.verification.coveragePassed,true)
  assert.deepEqual(result.verification.groups,previous.groups)
  assert.equal(result.affected,1)
  await assert.rejects(runDocumentJob('batch',{source:bytes,batch,revision:2}),/验收凭证不一致/)
})

test('full-format maps identical paragraphs by their order outside the refreshed directory',async()=>{
  const toc='<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:instrText> TOC \\o "1-3" \\h </w:instrText></w:r></w:p></w:sdtContent></w:sdt>'
  const heading=name=>richParagraph(name,'<w:outlineLvl w:val="0"/>')
  const bytes=documentFixture(toc+heading('第一章')+richParagraph('相同正文')+heading('第二章')+richParagraph('相同正文'))
  const manifest=await runDocumentJob('full-freeze',{bytes,rules,revision:1,options:{atomic:true,skipUncertain:true,structure:{tocLevels:2}}})
  const indices=manifest.groups[0].targets.map(({index})=>index)
  assert.equal(indices.length,2)
  const {result}=await runDocumentJob('batch',{source:bytes,revision:1,batch:{kind:'full-format',manifest}})
  assert.equal(result.verification.coveragePassed,true)
  const updated=await inspect(result.bytes)
  const positions=updated.paragraphs.filter(p=>p.text==='相同正文').map(p=>p.index)
  assert.notDeepEqual(positions,indices)
  assert.deepEqual(indices.map(index=>result.verification.tocParagraphIndices[index]),positions)
  assert.ok(positions.every(index=>updated.paragraphs[index].font.size===12))
})

test('full-format preflight reports a missing TOC before any candidate writes', async()=>{
  const manifest=await runDocumentJob('full-freeze',{bytes:source,rules,revision:1,options:{atomic:true,skipUncertain:true,structure:{tocLevels:3}}})
  assert.deepEqual(manifest.structurePreflight.map(x=>[x.role,x.state]),[['toc','blocked']])
  const {result}=await runDocumentJob('batch',{source,batch:{kind:'full-format',manifest},revision:1})
  assert.equal(result.verification.passed,3)
  assert.equal(result.verification.coveragePassed,false)
})

test('full-format changes an abstract around a split REF field without changing its code or bookmark',async()=>{
  const field=['<w:fldChar w:fldCharType="begin"/>','<w:instrText> REF target </w:instrText>', '<w:instrText>\\r \\h \\* MERGEFORMAT </w:instrText>',
    '<w:fldChar w:fldCharType="separate"/>','<w:t>1</w:t>','<w:fldChar w:fldCharType="end"/>'].map(n=>`<w:r>${n}</w:r>`).join('')
  const bytes=documentFixture(richParagraph('摘要')+`<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>摘要内容</w:t></w:r><w:bookmarkEnd w:id="1"/>${field}</w:p>`)
  const manifest=await runDocumentJob('full-freeze',{bytes,rules:[{role:'chineseAbstract',font:{size:13},paragraph:{lineSpacingMultiple:1.5}}],revision:1})
  const {result}=await runDocumentJob('batch',{source:bytes,batch:{kind:'full-format',manifest},revision:1})
  assert.equal(result.verification.passed,1)
  const main=new TextDecoder().decode(unpack(result.bytes)['word/document.xml'])
  assert.ok(main.includes('<w:instrText> REF target </w:instrText>'))
  assert.ok(main.includes('<w:bookmarkStart w:id="1" w:name="target"/>'))
})

test('only an authorized abstract split separates a literal label and preserves the original text',async()=>{
  const bytes=documentFixture(richParagraph('摘要：正文内容。')+richParagraph('关键词：测试')+richParagraph('第一章','<w:outlineLvl w:val="0"/>')+richParagraph('保留正文'))
  const rules=[{role:'abstractTitle',font:{size:16,bold:true},paragraph:{alignment:'Centered'}},{role:'chineseAbstract',font:{size:12},paragraph:{lineSpacingMultiple:1.5}}]
  const run=async splitInlineAbstracts=>{
    const manifest=await runDocumentJob('full-freeze',{bytes,rules,revision:1,options:{atomic:true,splitInlineAbstracts}})
    return (await runDocumentJob('batch',{source:bytes,batch:{kind:'full-format',manifest},revision:1})).result
  }
  assert.equal((await run(false)).verification.coveragePassed,false)
  const result=await run(true)
  assert.equal(result.verification.coveragePassed,true)
  assert.equal(result.verification.preservation.passed,true)
  const {inspect}=await import('../server/engine.ts')
  const rows=(await inspect(result.bytes)).paragraphs
  assert.deepEqual(rows.map(p=>p.text),['摘要：','正文内容。','关键词：测试','第一章','保留正文'])
  assert.equal(rows[0].font.size,16)
  assert.equal(rows[0].paragraph.alignment,'Centered')
  assert.equal(rows[1].font.size,12)
})

test('full-format Worker detects missed targets and same-count bookmark changes',async()=>{
  const manifest=await runDocumentJob('full-freeze',{bytes:source,rules,revision:1})
  const before=await runDocumentJob('full-audit',{start:source,bytes:source,manifest})
  assert.deepEqual(before.groups[0].remaining,[3,4])
  assert.equal(before.groups[0].total,3)
  assert.equal(before.preservation.passed,true)
  const parts=unpack(source)
  parts['word/document.xml']=Buffer.from(Buffer.from(parts['word/document.xml']).toString().replace('w:name="ref"','w:name="changed"'))
  const changed=await runDocumentJob('full-audit',{start:source,bytes:zipSync(parts),manifest})
  assert.equal(changed.preservation.passed,false)
  assert.deepEqual(changed.preservation.indices,[4])
})

test('full-format inventory finds numbered references and standalone keyword labels', async()=>{
  const numbered='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
  const heading='<w:pStyle w:val="Heading1"/>'
  const bytes=documentFixture(richParagraph('关 键 词：')+richParagraph('文档；排版')
    +richParagraph('Key words:')+richParagraph('document; format')
    +richParagraph('第一章 方法',heading)+richParagraph('正文步骤',numbered)
    +richParagraph('参考文献',heading)+richParagraph('甲．测试用参考文献。',numbered)
    +richParagraph('致谢','<w:pStyle w:val="Title"/><w:outlineLvl w:val="0"/>')+richParagraph('感谢测试人员。'))
  const manifest=await runDocumentJob('full-freeze',{bytes,revision:1,rules:[
    {role:'references',font:{size:10.5}}, {role:'chineseKeywordLabel',font:{bold:true}}, {role:'foreignKeywordLabel',font:{bold:true}},
  ]})
  assert.deepEqual(manifest.groups.map(g=>g.targets.map(t=>t.index)),[[7],[0],[2]])
})

test('identical English and foreign keyword rules apply once, but conflicting values fail', async()=>{
  const bytes=documentFixture(richParagraph('Key words: document')+richParagraph('Mots clés : document'))
  const rule=(role,bold)=>({role,font:{bold}})
  const freeze=rules=>runDocumentJob('full-freeze',{bytes,revision:1,rules})
  const foreign=rule('foreignKeywordLabel',true), english=rule('englishKeywordLabel',true)
  const expected=await freeze([foreign])
  assert.deepEqual(expected.groups.flatMap(g=>g.targets.map(t=>t.index)),[0,1])
  for(const rules of [[english,foreign],[foreign,english]]){
    const plan=await freeze(rules)
    assert.deepEqual(plan.groups,expected.groups)
  }
  await assert.rejects(freeze([foreign,rule('englishKeywordLabel',false)]),/覆盖重叠/u)
})

test('a known keyword label with unsupported inline structure is not silently skipped', async()=>{
  const bytes=documentFixture('<w:p><w:hyperlink><w:r><w:t>关键词：</w:t></w:r></w:hyperlink><w:r><w:t>测试</w:t></w:r></w:p>')
  const manifest=await runDocumentJob('full-freeze',{bytes,revision:1,options:{skipUncertain:true},rules:[{role:'chineseKeywordLabel',font:{bold:true}}]})
  const audit=await runDocumentJob('full-audit',{start:bytes,bytes,manifest})
  assert.deepEqual(audit.groups.map(g=>({total:g.total,passed:g.passed,remaining:g.remaining,steps:g.steps})),[{total:1,passed:0,remaining:[0],steps:[]}])
})

test('keyword formatting preserves bookmark attributes and character boundaries', async()=>{
  const start='<w:bookmarkStart w:id="1" w:name="label"/>'
  const end='<w:bookmarkEnd w:id="1"/>'
  const bytes=documentFixture(`<w:p>${start}<w:r><w:t>关键词：</w:t></w:r>${end}<w:r><w:t>保留内容</w:t></w:r></w:p>`)
  const manifest=await runDocumentJob('full-freeze',{bytes,revision:1,rules:[{role:'chineseKeywordLabel',font:{bold:true}}]})
  const before=await runDocumentJob('full-audit',{start:bytes,bytes,manifest})
  const {bytes:updated}=await format(bytes,before.groups[0].steps)
  const after=await runDocumentJob('full-audit',{start:bytes,bytes:updated,manifest})
  assert.equal(after.groups[0].passed,1)
  assert.equal(after.preservation.passed,true)
  const parts=unpack(updated)
  const main=Buffer.from(parts['word/document.xml']).toString('utf8')
  assert.ok(main.includes(end))
  parts['word/document.xml']=Buffer.from(main.replace(end,'').replace('</w:p>',end+'</w:p>'))
  const moved=await runDocumentJob('full-audit',{start:bytes,bytes:zipSync(parts),manifest})
  assert.equal(moved.preservation.passed,false)
})

const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return `http://127.0.0.1:${server.address().port}`}
const close=async server=>{ server.closeAllConnections();await new Promise(resolve=>server.close(resolve)) }

test('full-format Pi task resumes without replaying committed changes', {timeout:40000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'full-format-api-'))
  let calls=0, modelError, app, notify
  const ready=new Promise(resolve=>{notify=resolve})
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      const data=JSON.parse(Buffer.concat(chunks))
      const declared=declaredDocumentOperations(data.tools)
      assert.ok(declared.some(op=>op.name==='apply_template'))
      assert.ok(declared.some(op=>op.name==='read_context'))
      const system=data.messages.find(message=>['system','developer'].includes(message.role)).content
      assert.match(system,/可按需查阅的排版规范/u)
      assert.ok(!data.tools.some(x=>x.function.name==='load_document_skill'))
      assert.ok(!declared.some(op=>op.name==='format_structure'||op.name==='format_content'))
      res.writeHead(200,{'content-type':'text/event-stream'})
      const step=calls++
      if(step<2){
        if(step===1){
          const result=JSON.parse(data.messages.findLast(x=>x.role==='tool').content)
          assert.equal(result.skill,'official-document')
          assert.equal(result.data.documentType,'official-document')
        }
        const name=step===0?'read_context':'apply_full_format'
        const args=step===0
          ? {action:'skill',skill:'official-document',reference:'official-document.json'}
          : {revision:1,rules,structure:{singleSectionFallback:['page']}}
        const call={index:0,id:`full-test-${step}`,type:'function',function:{name,arguments:JSON.stringify(args)}}
        for(const [delta,finish_reason] of [[{role:'assistant',tool_calls:[call]},null],[{},'tool_calls']])
          res.write(`data: ${JSON.stringify({id:'full-test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:documentModelDelta(delta),finish_reason}]})}\n\n`)
        return res.end('data: [DONE]\n\n')
      }
      const result=JSON.parse(data.messages.findLast(x=>x.role==='tool').content)
      assert.equal(result.coveragePassed,true)
      assert.equal(result.preservation.passed,true)
      res.flushHeaders();notify()
    }catch(error){modelError=error;res.end();notify()}
  })
  const endpoint=await listen(model)
  t.after(async()=>{if(app)await close(app);await close(model);await rm(root,{recursive:true,force:true})})
  process.env.DOCX_DATA_DIR=root
  process.env.MODEL_API_KEY='full-format-test-placeholder'
  process.env.MODEL_BASE_URL=endpoint+'/v1'
  let base
  async function serve(index){
    const {createApiMiddleware}=await import(`../server/api.ts?fullFormatTest=${index}`)
    app=createServer(createApiMiddleware());base=await listen(app)
  }
  await serve(1)
  const created=await fetch(base+'/api/documents?name=full.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:source})
  assert.equal(created.status,201)
  const path='/api/documents/'+(await created.json()).id
  const chat=body=>fetch(base+path+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const read=path=>fetch(base+path).then(r=>r.json())
  const stream=await chat({revision:1,message:'请对文档做一次完整排版，所有正文设为12磅，仅有一个分节时保留纸张和边距；目录和表格保持原样。'})
  await ready
  if(modelError)throw modelError
  assert.equal((await fetch(base+path+'/pause',{method:'POST'})).status,202)
  assert.match(await stream.text(),/"state":"paused"/)
  const {result:paused}=await read(path+'/task')
  assert.equal(paused.currentRevision,2)
  assert.equal(paused.fullFormat.manifest.groups[0].targets.length,3)
  assert.ok(paused.checklist.items.some(x=>x.id==='full-format-page'&&x.state==='notApplicable'))
  assert.ok(!paused.checklist.items.some(x=>x.id==='structure-native-toc'))
  const bytes=await (await fetch(base+path+'/file')).arrayBuffer()
  const saved=await inspect(new Uint8Array(bytes))
  for(const {index} of paused.fullFormat.manifest.groups[0].targets){
    assert.equal(saved.paragraphs[index].font.size,12)
  }
  await close(app);app=undefined
  await serve(2)
  const continued=await chat({revision:2,message:'继续任务',resumeTaskId:paused.taskId})
  const events=await continued.text()
  assert.match(events,/event: done\ndata: \{"state":"complete"\}/)
  assert.doesNotMatch(events,/event: document|event: error/)
  const {result}=await read(path+'/task')
  assert.equal(result.fullFormat.verification.revision,2)
  assert.equal(result.fullFormat.verification.passed,3)
  assert.equal(result.fullFormat.verification.preservation.passed,true)
  assert.equal(result.committedRevisions.length,1)
  assert.equal((await read(path)).activeTask,null)
  assert.deepEqual(await (await fetch(base+path+'/file')).arrayBuffer(),bytes)
  assert.equal(calls,3)
})
