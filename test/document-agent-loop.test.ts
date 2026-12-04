import test from 'node:test'
import { declaredDocumentOperations, documentModelDelta } from './helpers/document-model-tools.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionManager } from '../vendor/pi/packages/coding-agent/src/core/session-manager.ts'
import { canonical, unpack, xml, W } from '../server/document/package.ts'
import { documentFixture, richParagraph, table } from './helpers/docx-fixture.ts'
import { createDocumentLoopGuard } from '../server/pi/guards/loop-stall.guard.ts'
import {floatingPictureFixture,pictureName,pictureRequest} from './helpers/floating-picture-fixture.ts'
import {format} from '../server/document/format.ts'
import {noteFixture} from './helpers/note-fixture.ts'
import {zipSync} from 'fflate'

const request = '设置标题居中；只把第2张表格改成全网格，外框加粗到2磅，表头加蓝底 #4472C4。第1张表格和原文保持不变。'
const supplement = '继续，只处理剩余要求。'
const outer = ['top','left','bottom','right']
const appearance = { borders:Object.fromEntries([...outer,'insideH','insideV'].map(edge=>[edge,{style:'single',widthPt:outer.includes(edge)?2:0.5,color:'#000000'}])),headerFill:'#4472C4' }
const main = bytes => xml(unpack(bytes)['word/document.xml'])
const nodes = (node,name) => [...node.getElementsByTagNameNS(W,name)]
const listen = async server => {
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  return `http://127.0.0.1:${server.address().port}`
}
const close = async server => {
  if (!server?.listening) return
  server.closeAllConnections(); await new Promise(resolve=>server.close(resolve))
}
const reply = (res,{name,args,id}={}) => {
  res.writeHead(200,{'content-type':'text/event-stream'})
  const delta = name ? {role:'assistant',tool_calls:[{index:0,id,type:'function',function:{name,arguments:JSON.stringify(args)}}]} : {role:'assistant',content:'已检查保存稿。'}
  for(const [item,finish_reason] of [[delta,null],[{},name?'tool_calls':'stop']]) {
    res.write(`data: ${JSON.stringify({id:'loop-test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:documentModelDelta(item),finish_reason}]})}\n\n`)
  }
  res.end('data: [DONE]\n\n')
}

test('Pi stops repeated reads and restores a mixed task after a compaction that omitted its requirements', {timeout:30000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'docx-loop-'))
  let app, phase='start', calls=0, failure
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[]; for await(const chunk of req)chunks.push(chunk)
      const {messages}=JSON.parse(Buffer.concat(chunks))
      const snapshots=messages.filter(m=>m.role==='user'&&typeof m.content==='string'&&m.content.startsWith('[宿主任务快照'))
      assert.equal(snapshots.length,1)
      const snapshot=JSON.parse(snapshots[0].content.split('\n')[1])
      assert.equal(snapshot.originalRequest,request)
      const step=calls++
      const id=`${phase}-${step}`
      const call=(name,args)=>reply(res,{name,args,id})
      if(phase==='start'){
        if(step===0)return call('apply_formatting',{revision:1,operations:[{scope:'indices',indices:[0],paragraph:{alignment:'Centered'}}]})
        assert.equal(snapshot.revision,2)
        if(step===1)return call('verify_formatting',{revision:2})
        if(step<8)return call('inspect_document',step%2?{view:'tables',limit:2}:{limit:2,view:'tables'})
        return reply(res)
      }
      assert.equal(snapshot.latestSupplement,supplement)
      assert.match(JSON.stringify(messages),/COMPACTED_WITHOUT_SCOPE/)
      if(step===0){
        assert.equal(snapshot.revision,2)
        assert.equal(snapshot.committedBatches,1)
        assert.equal(snapshot.remainingCount,3)
        assert.doesNotMatch(JSON.stringify(messages.filter(m=>!snapshots.includes(m))),/#4472C4/)
        return call('read_task_request',{index:0})
      }
      const result=JSON.parse(messages.findLast(m=>m.role==='tool').content)
      if(step===1){assert.equal(result.request,request);return call('read_task_request',{})}
      if(step===2){
        assert.equal(result.revision,2)
        assert.equal(result.items.find(item=>item.label==='设置标题居中').state,'addressed')
        return call('inspect_document',{view:'tables'})
      }
      if(step===3){
        assert.equal(result.items[1].index,1)
        assert.match(result.items[1].text,/目标表头/)
        return call('apply_formatting',{revision:2,operations:[{scope:'tableAppearance',tableIndex:1,appearance}]})
      }
      assert.equal(snapshot.revision,3)
      return reply(res)
    }catch(error){failure??=error;res.writeHead(400);res.end()}
  })
  t.after(async()=>{await close(app);await close(model);await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150})})
  const endpoint=await listen(model)
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:'local-test-only',MODEL_BASE_URL:endpoint+'/v1'})
  let base
  async function serve(instance){
    const {createApiMiddleware}=await import(`../server/api.ts?agentLoopTest=${instance}`)
    app=createServer(createApiMiddleware());base=await listen(app)
  }
  await serve('first')
  const source=documentFixture(richParagraph('示例标题','<w:outlineLvl w:val="0"/>')+table([['保留表头','甲'],['一','二']])+table([['目标表头','乙'],['三','四']]))
  const upload=await fetch(base+'/api/documents?name=agent-loop.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:source})
  assert.equal(upload.status,201)
  const {id}=await upload.json(), path='/api/documents/'+id
  const read=async suffix=>fetch(base+path+suffix).then(r=>r.json())
  const bytes=async()=>Buffer.from(await fetch(base+path+'/file').then(r=>r.arrayBuffer()))
  async function chat(input){
    const response=await fetch(base+path+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(16000)})
    assert.equal(response.status,200)
    const text=await response.text()
    if(failure)throw failure
    return text
  }
  assert.match(await chat({message:request,revision:1}),/event: done\ndata: \{"state":"partial"\}/u)
  const {result:partial}=await read('/task')
  assert.equal(partial.checklist.stopReason,'agent-no-progress')
  assert.equal(partial.checklist.continuations,0)
  assert.equal(partial.currentRevision,2); assert.equal(partial.committedRevisions.length,1)
  assert.equal(calls,7)
  const before=main(await bytes())
  assert.equal(nodes(before,'jc')[0].getAttributeNS(W,'val'),'center')
  await close(app); app=undefined
  const agentDir=join(root,id,'agent'), sessionDir=join(agentDir,'sessions')
  const manager=SessionManager.continueRecent(agentDir,sessionDir)
  manager.appendCompaction('COMPACTED_WITHOUT_SCOPE',null,4000)
  assert.doesNotMatch(JSON.stringify(manager.buildSessionContext().messages),/#4472C4/u)
  await serve('restart'); phase='resume'; calls=0
  assert.match(await chat({message:supplement,revision:2,resumeTaskId:partial.taskId}),/event: done\ndata: \{"state":"complete"\}/u)
  const {result}=await read('/task')
  assert.equal(result.currentRevision,3);assert.equal(result.committedRevisions.length,2)
  assert.equal((await read('')).activeTask,null)
  assert.deepEqual(result.structuralAudit.map(check=>check.passed),[true,true,true])
  const after=main(await bytes())
  assert.equal(after.textContent,before.textContent)
  assert.equal(canonical(nodes(after,'p')[0]),canonical(nodes(before,'p')[0]))
  assert.equal(canonical(nodes(after,'tbl')[0]),canonical(nodes(before,'tbl')[0]))
  const target=nodes(after,'tbl')[1]
  assert.deepEqual(nodes(target,'shd').map(node=>node.getAttributeNS(W,'fill')),['4472C4','4472C4'])
  const [borders]=nodes(target,'tblBorders')
  for(const edge of [...outer,'insideH','insideV'])assert.equal(nodes(borders,edge)[0].getAttributeNS(W,'sz'),outer.includes(edge)?'16':'4')
  for(const file of await readdir(sessionDir))if(file.endsWith('.jsonl')) {
    const transcript=await readFile(join(sessionDir,file),'utf8')
    assert.ok(!transcript.includes('[宿主任务快照｜已提交操作以保存稿为准]'),'临时快照不应进入持久会话')
  }
})

test('loop guard allows new scoped reads, stops repeats and bounds productive turns',()=>{
  const task={currentRevision:1,checklist:{items:[]}}
  let id=0
  const turn=(name,args,details,isError=false)=>{
    const callId=`unit-${++id}`
    return {message:{stopReason:'toolUse',content:[{type:'toolCall',id:callId,name,arguments:args}]},
      toolResults:[{toolCallId:callId,details,isError}]}
  }
  const nested=offset=>turn('inspect_document',{request:{operation:'inspect_document',input:{view:'tables',offset}}})
  const guard=createDocumentLoopGuard({maxTurns:10,maxStalled:2})
  assert.equal(guard.finish(nested(0),task),undefined)
  assert.equal(guard.finish(nested(0),task),undefined)
  assert.equal(guard.finish(nested(1),task),undefined)
  assert.equal(guard.finish(turn('inspect_document',{view:'tables'},undefined,true),task),undefined)
  assert.deepEqual(guard.finish(nested(1),task),{action:'end'})
  assert.equal(guard.reason,'agent-no-progress')
  const bounded=createDocumentLoopGuard({maxTurns:3})
  assert.equal(bounded.finish(nested(0),task),undefined)
  assert.equal(bounded.finish(nested(1),task),undefined)
  assert.deepEqual(bounded.finish(nested(2),task),{action:'end'})
  assert.equal(bounded.reason,'agent-turn-limit')
})

test('Pi section split requires an explicit boundary, detects omission and can be rolled back', {timeout:25000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'docx-split-api-'))
  const source=documentFixture(richParagraph('封面')+richParagraph('正文起点','<w:outlineLvl w:val="0"/>')+richParagraph('原文保留。'))
  const boundary={paragraphIndex:1,expectedText:'正文起点',columns:{count:2,spacingTwips:600,separator:true}}
  const permission='请在“正文起点”前插入下一页分节符，正文设为等宽双栏。'
  const multiSource=documentFixture(richParagraph('封面','<w:sectPr/>')+richParagraph('正文前半')+
    richParagraph('正文起点','<w:outlineLvl w:val="0"/>')+richParagraph('原文保留。'))
  const items=[{widthTwips:3000,spacingTwips:600},{widthTwips:5426}]
  const unequalPermission='请在“正文起点”前插入下一页分节符。正文设为不等宽分栏：栏宽 3000、5426 twips，栏距 600 twips。'
  const isUnequal=()=>['multi-unequal','wrong-width','full-unequal'].includes(scenario)
  let app, scenario, step, failure
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      const {tools}=JSON.parse(Buffer.concat(chunks))
      const full=scenario.startsWith('full'), name=full?'apply_full_format':'apply_formatting'
      const declaredName=full?'apply_template':'format_content'
      const schema=declaredDocumentOperations(tools).find(op=>op.name===declaredName).parameters.properties
      assert.ok(full?schema.structure.properties.splitSection:schema.operations.items.anyOf.some(item=>item.properties?.scope?.const==='splitSection'))
      if(scenario==='resume') {
        const attempt=step++
        if(attempt>1)return reply(res)
        return reply(res,{name,id:`columns-resume-${attempt}`,args:{revision:attempt+1,
          operations:[{scope:'sections',sectionIndices:[1],columns:boundary.columns}]}})
      }
      if(step++!==0 || scenario==='omit')return reply(res)
      const chosen=isUnequal()?{...boundary,paragraphIndex:2,columns:{items:scenario==='wrong-width'
        ? [{widthTwips:5426,spacingTwips:600},{widthTwips:3000}] : items}}:
        scenario==='missing-columns'?{paragraphIndex:1,expectedText:'正文起点'}:boundary
      const args=full?{revision:1,rules:[{role:'heading1',font:{size:18}}],structure:{splitSection:chosen},skipUncertain:true}:
        {revision:1,operations:[{scope:'splitSection',...chosen}]}
      reply(res,{name,args,id:`split-${scenario}`})
    }catch(error){failure??=error;res.writeHead(400);res.end()}
  })
  t.after(async()=>{await close(app);await close(model);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150})})
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:'local-only',MODEL_BASE_URL:(await listen(model))+'/v1'})
  const {createApiMiddleware}=await import('../server/api.ts?sectionSplitTest')
  app=createServer(createApiMiddleware())
  const base=await listen(app)
  const post=(url,data)=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(15000)})
  for(scenario of ['denied','omit','missing-columns','forbidden','ordinary','full','multi-unequal','full-unequal','wrong-width']) {
    step=0
    const unequal=isUnequal(), full=scenario.startsWith('full'), wrong=scenario==='wrong-width'
    const uploaded=await fetch(base+'/api/documents?name=split.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:unequal?multiSource:source})
    assert.equal(uploaded.status,201)
    const url=base+'/api/documents/'+(await uploaded.json()).id
    const before=Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer()))
    const message=scenario==='denied'?'只把正文设成双栏。':scenario==='forbidden'?'不要插入分节符。'+permission:
      (full?'请全文排版，标题字号18磅，归类不明的段落保持原样。':'')+(unequal?unequalPermission:permission)
    const response=await post(url+'/chat',{message,revision:1})
    assert.equal(response.status,200)
    const events=await response.text()
    if(failure)throw failure
    let {result}=await fetch(url+'/task').then(r=>r.json())
    let output=Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer()))
    if(['denied','omit','forbidden'].includes(scenario)) {
      if(scenario!=='omit')assert.match(events,new RegExp(`"id":"split-${scenario}","state":"error"`))
      if(scenario==='denied') {
        assert.equal(result.state,'partial')
        assert.equal(result.checklist.stopReason,'needs-decision')
        assert.match(result.checklist.items.find(item=>item.id==='structure-body-columns').question,/完整段落原文/u)
      } else if(scenario==='omit') {
        assert.equal(result.state,'partial')
        assert.equal(result.structuralAudit.find(item=>item.id==='structure-split-section').passed,false)
        assert.equal(result.structuralAudit.find(item=>item.id==='structure-body-columns').passed,false)
      } else {
        assert.ok(!result.checklist.items.some(item=>item.id==='structure-split-section'))
      }
      assert.equal(result.committedRevisions.length,0)
      assert.deepEqual(output,before)
      continue
    }
    assert.equal(result.state,scenario==='missing-columns'||wrong?'partial':'complete',JSON.stringify({scenario,revision:result.currentRevision,
      items:result.checklist.items,checks:result.structuralAudit,error:result.error,tools:events.match(/data: \{"id".*$/gmu)}))
    assert.equal(result.structuralAudit.find(item=>item.id==='structure-split-section').passed,true)
    assert.equal(result.structuralAudit.find(item=>item.id==='structure-body-columns')?.passed,scenario!=='missing-columns'&&!wrong)
    assert.deepEqual(result.committedRevisions.map(item=>item.revision),[2])
    let metadata=await fetch(url).then(r=>r.json())
    const incomplete=scenario==='missing-columns'
    const partial=incomplete||wrong
    assert.equal(partial?metadata.activeTask.state:metadata.activeTask,partial?'partial':null)
    if(partial) assert.equal(metadata.activeTask.steps[0].indicesPreserved,false)
    assert.equal(nodes(main(output),'sectPr').length,unequal?3:2)
    if(unequal) {
      assert.equal(canonical(nodes(main(output),'sectPr')[0]),canonical(nodes(main(before),'sectPr')[0]))
      assert.deepEqual(nodes(main(output),'col').map(col=>col.getAttributeNS(W,'w')),wrong?['5426','3000']:['3000','5426'])
    }
    assert.equal(nodes(main(output),'p')[0].textContent,nodes(main(before),'p')[0].textContent)
    if(incomplete) {
      assert.equal(nodes(main(output),'cols').length,0)
      const prior=main(output)
      scenario='resume'; step=0
      const continued=await post(url+'/chat',{message:'继续，只补上正文的分栏。',revision:2,resumeTaskId:result.taskId})
      assert.equal(continued.status,200)
      const stream=await continued.text()
      if(failure)throw failure
      assert.match(stream,/"id":"columns-resume-0","state":"error"/u)
      ;({result}=await fetch(url+'/task').then(r=>r.json()))
      assert.equal(result.state,'complete')
      assert.deepEqual(result.committedRevisions.map(item=>item.revision),[2,3])
      output=Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer()))
      assert.equal(canonical(nodes(main(output),'sectPr')[0]),canonical(nodes(prior,'sectPr')[0]))
      assert.equal(nodes(main(output),'sectPr').length,2)
      metadata=await fetch(url).then(r=>r.json())
      assert.equal(metadata.activeTask,null)
    }
    assert.equal(nodes(main(output),'cols')[0].getAttributeNS(W,'num'),'2')
    assert.deepEqual(Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer())),output)
  }
})

test('Pi checks authorization, picture layout and proportional resize independently of the model', {timeout:30000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'docx-picture-api-'))
  const source=floatingPictureFixture()
  const placed=(await format(source,[{scope:'floatingObjects',objectIndices:[0],objectLayout:'rightSquare',expectedName:pictureName}])).bytes
  const resizeRequest=`将图片“${pictureName}”的宽度调整为6厘米，高度等比变化。保留右对齐、四周环绕和题注。`
  const topRequest=`将图片“${pictureName}”的文字环绕改为上下型环绕，不要改变图片位置。`
  let app, variant, step, failure
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      const {tools,messages}=JSON.parse(Buffer.concat(chunks))
      const name='apply_formatting'
      const resize=variant.startsWith('resize-'), top=variant.startsWith('top-')
      const objectLayout=resize?'resizeToWidth':top&&variant!=='top-wrong-mode'?'topBottom':'rightSquare'
      const operation=declaredDocumentOperations(tools).find(op=>op.name==='format_content').parameters.properties.operations.items.anyOf
        .find(item=>item.properties?.objectLayout?.const===objectLayout || item.properties?.objectLayout?.anyOf?.some(variant=>variant.const===objectLayout))
      assert.ok(operation.required.includes('expectedName'))
      if(resize)assert.ok(operation.required.includes('widthEmu'))
      const turn=step++
      const operations=[{scope:'floatingObjects',objectLayout,expectedName:pictureName,objectIndices:[variant==='wrong-target'?1:0],
        ...(resize&&{widthEmu:variant==='resize-wrong-width'?1800000:2160000})}]
      if(['resize-authorized','top-authorized'].includes(variant) && turn===1)return reply(res,{name:'verify_formatting',id:'resize-readback',args:{revision:2}})
      if(['resize-authorized','top-authorized'].includes(variant) && turn===2) {
        const receipt=messages.find(message=>message.role==='tool'&&message.tool_call_id==='resize-readback')
        assert.ok(receipt,'missing resize readback receipt')
        const content=typeof receipt.content==='string'?receipt.content:receipt.content.map(part=>part.text).join('')
        const {proofs}=JSON.parse(content)
        assert.ok(proofs.length&&proofs.every(proof=>proof.passed))
      }
      if(turn || variant.endsWith('omitted'))return reply(res)
      reply(res,{name,id:`picture-${variant}`,args:{revision:1,operations}})
    } catch(error){failure??=error;res.writeHead(400);res.end()}
  })
  t.after(async()=>{await close(app);await close(model);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150})})
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_BASE_URL:(await listen(model))+'/v1',MODEL_API_KEY:'local-only'})
  const {createApiMiddleware}=await import('../server/api.ts?pictureLayoutTest')
  app=createServer(createApiMiddleware())
  const base=await listen(app)
  const post=(url,data)=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(15000)})
  for(variant of ['omitted','wrong-target','forbidden','authorized','resize-omitted','resize-wrong-width','resize-forbidden','resize-authorized',
    'top-omitted','top-wrong-mode','top-forbidden','top-authorized']) {
    step=0
    const resize=variant.startsWith('resize-'), top=variant.startsWith('top-'), forbidden=variant.endsWith('forbidden')
    const upload=await fetch(base+'/api/documents?name=picture.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:resize?placed:source})
    assert.equal(upload.status,201)
    const url=base+'/api/documents/'+(await upload.json()).id
    const read=async()=>Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer()))
    const before=await read()
    const message=(forbidden?(resize?'不要修改图片尺寸。':top?'不要修改文字环绕。':'不要改变图片位置或环绕。'):'')+(resize?resizeRequest:top?topRequest:pictureRequest)
    const res=await post(url+'/chat',{message,revision:1})
    assert.equal(res.status,200)
    const trace=await res.text()
    if(failure)throw failure
    const {result}=await fetch(url+'/task').then(r=>r.json())
    if(variant.endsWith('authorized')) {
      assert.equal(result.state,'complete')
      assert.deepEqual(result.structuralAudit.map(x=>x.passed),resize||top?[true]:[true,true])
      if(top)assert.equal(main(await read()).getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing','wrapTopAndBottom').length,1)
      if(resize) {
        const extent=main(await read()).getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing','extent')[0]
        assert.equal(extent.getAttribute('cx'),'2160000')
        assert.equal(extent.getAttribute('cy'),'2160000')
      }
      assert.deepEqual(result.committedRevisions.map(x=>x.revision),[2])
      assert.equal((await fetch(url).then(r=>r.json())).activeTask,null)
      assert.notDeepEqual(unpack(await read()),unpack(before))
    } else {
      if(!variant.endsWith('omitted'))assert.match(trace,new RegExp(`"id":"picture-${variant}","state":"error"`))
      if(!forbidden) {
        assert.equal(result.state,'partial')
        assert.deepEqual(result.structuralAudit.map(x=>x.passed),resize||top?[false]:[false,false])
      }
      assert.equal(result.committedRevisions.length,0)
      assert.deepEqual(await read(),before)
    }
  }
})

test('Pi audits requested note attributes without touching references or the other story', {timeout:30000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'docx-notes-api-'))
  let app, variant, step, failure
  const fragment='adjacent note'
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      const {tools,messages}=JSON.parse(Buffer.concat(chunks))
      const operation=declaredDocumentOperations(tools).find(op=>op.name==='format_content').parameters.properties.operations.items.anyOf
        .find(item=>item.properties?.scope?.const==='notes')
      assert.ok(operation?.required.includes('kind'))
      assert.equal(operation.properties.noteId?.type,'string')
      assert.equal(operation.properties.noteText?.type,'string')
      const byText=variant.startsWith('text-'), targeted=variant.startsWith('single-')||byText
      const successful=['footnote','endnote','single-target','text-target'].includes(variant)
      const op={scope:'notes',kind:variant==='wrong-kind'||variant==='endnote'?'endnote':'footnote',font:{size:9},
        ...(byText&&{noteText:variant==='text-missing'?'未出现的原文':fragment}),
        ...(targeted&&!byText&&variant!=='single-broad'&&{noteId:variant==='single-wrong-id'?'1':'7'}),
        ...(variant!=='omit-spacing'&&!byText&&{paragraph:{spaceAfter:0}})}
      const turn=step++
      if(turn===0)return reply(res,{name:'inspect_document',id:'notes-inspection',args:{view:'notes'}})
      if(turn===1){
        const receipt=messages.find(message=>message.role==='tool'&&message.tool_call_id==='notes-inspection')
        const content=typeof receipt?.content==='string'?receipt.content:receipt?.content.map(part=>part.text).join('')
        assert.deepEqual(JSON.parse(content).items.map(item=>[item.kind,item.id]),targeted
          ? [['footnote','1'],['footnote','7'],['endnote','1']] : [['footnote','1'],['endnote','1']])
        if(variant==='single-omitted')return reply(res)
        return reply(res,{name:'apply_formatting',id:'notes-write',args:{revision:1,operations:[op]}})
      }
      if(turn===2&&successful)return reply(res,{name:'verify_formatting',id:'notes-verify',args:{revision:2}})
      if(turn===3&&successful){
        const receipt=messages.find(message=>message.role==='tool'&&message.tool_call_id==='notes-verify')
        const content=typeof receipt?.content==='string'?receipt.content:receipt?.content.map(part=>part.text).join('')
        assert.ok(JSON.parse(content).proofs.some(proof=>proof.id.startsWith('structure-notes-')&&proof.passed))
      }
      reply(res)
    }catch(error){failure??=error;res.writeHead(400);res.end()}
  })
  t.after(async()=>{await close(app);await close(model);await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150})})
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_BASE_URL:(await listen(model))+'/v1',MODEL_API_KEY:'local-only'})
  const {createApiMiddleware}=await import('../server/api.ts?notesTest')
  app=createServer(createApiMiddleware())
  const base=await listen(app)
  const post=(url,data)=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(15000)})
  for(variant of ['footnote','endnote','omit-spacing','wrong-kind','complex','forbidden','single-target','single-omitted','single-wrong-id','single-broad',
    'text-target','text-duplicate','text-missing']){
    step=0
    const byText=variant.startsWith('text-'), targeted=variant.startsWith('single-')||byText
    let source=noteFixture({complex:variant==='complex'||variant==='single-target',second:targeted})
    if(variant==='text-duplicate') {
      const parts=unpack(source), path='word/footnotes.xml'
      parts[path]=Buffer.from(Buffer.from(parts[path]).toString('utf8').replace('footnote content',fragment))
      source=zipSync(parts)
    }
    const upload=await fetch(base+'/api/documents?name=notes.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:source})
    assert.equal(upload.status,201)
    const url=base+'/api/documents/'+(await upload.json()).id
    const read=async()=>unpack(Buffer.from(await fetch(url+'/file').then(res=>res.arrayBuffer())))
    const before=await read(), kind=variant==='endnote'?'endnote':'footnote'
    const message=byText?`只把包含‘${variant==='text-missing'?'未出现的原文':fragment}’的那条脚注改成9磅，其他保持不变。`:
      (variant==='forbidden'?'不要修改脚注。':'')+`${kind==='footnote'?'脚注':'尾注'}${targeted?' ID 7 ':''}正文：字号9磅，段后0磅。`
    const response=await post(url+'/chat',{message,revision:1})
    assert.equal(response.status,200)
    const trace=await response.text()
    if(failure)throw failure
    const {result}=await fetch(url+'/task').then(res=>res.json()), after=await read()
    const successful=variant===kind||['single-target','text-target'].includes(variant), committed=successful||variant==='omit-spacing'
    assert.equal(result.state,successful?'complete':'partial',variant)
    assert.deepEqual(result.committedRevisions.map(item=>item.revision),committed?[2]:[])
    const check=result.structuralAudit.find(item=>byText?item.id.startsWith('structure-notes-footnote-text-'):item.id===`structure-notes-${kind}${targeted?'-7':''}`)
    assert.equal(check?.passed,successful)
    if(variant==='text-missing'||variant==='text-duplicate') {
      assert.equal(check.needsDecision,true)
      assert.match(check.reason,variant==='text-missing'?/未找到/u:/匹配多条/u)
    }
    if(committed){
      for(const path of Object.keys(before).filter(path=>path!==`word/${kind}s.xml`))assert.deepEqual(after[path],before[path])
      if(targeted) {
        const entries=parts=>[...xml(parts['word/footnotes.xml']).getElementsByTagNameNS(W,'footnote')]
        assert.deepEqual(entries(after).slice(0,2).map(node=>canonical(node)),entries(before).slice(0,2).map(node=>canonical(node)))
      }
      assert.deepEqual(await read(),after)
    }else{
      if(variant!=='single-omitted')assert.match(trace,/"id":"notes-write","state":"error"/u)
      assert.deepEqual(after,before)
    }
  }
})

test('explicit paragraph authorization confines direct writes and rejects unresolved targets', async t=>{
  const root=await mkdtemp(join(tmpdir(),'docx-paragraph-scope-'))
  let app, action, calls=0
  const model=createServer(async(req,res)=>{
    for await(const _chunk of req) { /* consume mock request */ }
    if(calls++===0)return reply(res,action)
    reply(res)
  })
  t.after(async()=>{await close(app);await close(model);await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150})})
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:'local-test-only',MODEL_BASE_URL:(await listen(model))+'/v1',MODEL_ID:'test'})
  const {createApiMiddleware}=await import('../server/api.ts?paragraphScopeTest')
  app=createServer(createApiMiddleware());const base=await listen(app)
  const type='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const op=index=>({scope:'indices',indices:[index],font:{size:18}})
  const direct=operation=>({name:'apply_formatting',id:'scope-test',args:{revision:1,operations:[operation]}})
  const plan={name:'apply_formatting',id:'scope-test',args:{revision:1,operations:[op(0),op(1)],batches:[{label:'正确目标',end:1},{label:'错误目标',end:2}]}}
  const local={name:'apply_local_format',id:'scope-test',args:{revision:1}}
  const line='只把第一段改成18磅，第二段保持原样。'
  const identifiedTitle='只把本文第一段合同总标题（以“First”开头）的字号设为18磅。保留标题原有文字、换行、字体和其他格式。其他各段、表格、页眉页脚以及签字盖章栏原样保留。请执行并回读核验。'
  const selection={index:0,paragraph:'First token',text:'First'}
  const cases=[
    [line,direct(op(1)),true], [line,plan,true], [line,local,true],
    ['只把第一段改成18磅并居中。',local,true],
    ['只把第一段的文字颜色改为红色，其余保持不变。',local,true],
    ['只把第一段改成18磅并整理其他段落。',local,false],
    [identifiedTitle,local,true], [identifiedTitle,direct(op(1)),true],
    [identifiedTitle.replace('“First”','“Second”'),local,false],
    [identifiedTitle.replace('其他格式','原有字号'),local,false],
    [identifiedTitle.replace('字号设为18磅','字体设为宋体'),local,false],
    [identifiedTitle.replace('回读核验','回读核验其他各段字号'),local,false],
    ['只把包含“token”的段落设为18磅。',local,false],
    ['仅将“First token”改为18磅。',local,true],
    ['把选中的文字设为18磅。',direct(op(0)),true,selection],
    ['把选中的文字设为18磅。',local,true,selection],
    ['把选中的文字设为18磅。',local,false,{...selection,paragraph:'Stale content'}],
  ]
  const source=documentFixture(richParagraph('First token')+richParagraph('Second token'))
  for(const [message,call,commits,selection] of cases){
    action=call;calls=0
    const upload=await fetch(base+'/api/documents?name=scope.docx',{method:'POST',headers:{'content-type':type},body:source})
    assert.equal(upload.status,201)
    const url=base+'/api/documents/'+(await upload.json()).id
    const response=await fetch(url+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message,revision:1,selection})})
    assert.equal(response.status,200)
    const trace=await response.text()
    assert.equal(trace.includes('event: document'),commits,message)
    if (commits) assert.equal(calls,0,message)
    const saved=Buffer.from(await (await fetch(url+'/file')).arrayBuffer())
    const paragraphs=nodes(main(saved),'p')
    if(!commits)assert.deepEqual(saved,Buffer.from(source),message)
    else {
      if (message.includes('红色')) assert.equal(nodes(paragraphs[0],'color')[0].getAttributeNS(W,'val'),'FF0000')
      else assert.equal(nodes(paragraphs[0],'sz')[0].getAttributeNS(W,'val'),'36')
      if (message.includes('并居中')) assert.equal(nodes(paragraphs[0],'jc')[0].getAttributeNS(W,'val'),'center')
      assert.equal(canonical(paragraphs[1]),canonical(nodes(main(source),'p')[1]))
    }
  }
})
