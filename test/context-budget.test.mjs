import test from 'node:test'
import assert from 'node:assert/strict'
import {budgetDocumentContext,inspectModelPayload} from '../server/document/tasks/read-context.mjs'
import {createTaskResultPages,toolResultBytes} from '../server/document/tasks/agent-result-pages.mjs'
import {createTaskReads} from '../server/document/tasks/task-reads.mjs'
const read=(id)=>({role:'toolResult',toolName:'inspect_document',toolCallId:id,details:{payload:'x'.repeat(200)},content:[{type:'text',text:JSON.stringify({revision:1,hash:'abc',view:'paragraphs',items:[{index:id,text:'内容'.repeat(1000)}]})}]})
test('context budget bounds old reads without changing source or tool identities',async()=>{
 const messages=[{role:'user',content:'要求'},read('old'),{role:'toolResult',toolName:'apply_formatting',content:[{type:'text',text:'已提交 V2'}]},read('latest')]
 const saved=structuredClone(messages),result=await budgetDocumentContext(messages,{budgetBytes:8000})
 assert.equal(JSON.parse(result[1].content[0].text).omittedForContextBudget,true)
 assert.deepEqual(result[3],{...messages[3],details:undefined});assert.deepEqual(result[2],messages[2]);assert.deepEqual(messages,saved)
 assert.equal(result[1].toolCallId,'old')
})
test('payload guard counts bytes and rejects excessive payloads before sending',()=>{
 assert.equal(inspectModelPayload({messages:[],tools:[]}).messageCount,0)
 assert.throws(()=>inspectModelPayload({messages:['中'.repeat(210000)]}),/上下文预算/)
})

test('large document projection preserves system instructions and tool declarations',async()=>{
 const system={role:'system',content:'Document safety rules',toolsAdded:[{name:'inspect_document',parameters:{type:'object'}}]}
 const messages=[system,{role:'user',content:'x'.repeat(310000)},read('latest')]
 const projected=await budgetDocumentContext(messages)
 assert.deepEqual(projected[0],system)
 assert.equal(projected[1].content,messages[1].content)
})

test('oversized audits preserve current evidence and every report byte can be retrieved', () => {
 const pages=createTaskResultPages()
 const value={revision:3,evidenceId:'verify',audit:{planTargetsVerified:true,checked:24_000,passed:24_000,
   verifiedTargets:Array.from({length:24_000},(_,i)=>`paragraph:${i}.font.size 校验😀`)}}
 const text=JSON.stringify(value)
 const tool=pages.project({details:value,content:[{type:'text',text}]},'verify_formatting')
 assert.ok(Buffer.byteLength(tool.content[0].text)<=toolResultBytes)
 assert.equal(tool.details.evidenceId,'verify')
 let offset=tool.details.nextOffset, full=''
 while(offset!==null){
   const page=pages.read(tool.details.reportId,offset)
   assert.ok(Buffer.byteLength(JSON.stringify(page))<=toolResultBytes)
   full+=page.fragment;offset=page.nextOffset
 }
 assert.equal(full,text)
 assert.throws(()=>createTaskResultPages().read(tool.details.reportId),/不可用/)
})

test('historical verification and continuation fragments stay under the model transport budget', async () => {
 const tool=(id,toolName,body,isError=false)=>({role:'toolResult',toolName,toolCallId:id,isError,details:body,
   content:[{type:'text',text:JSON.stringify(body)}]})
 const audit=tool('verify','verify_formatting',{revision:9,evidenceId:'verify',audit:{planTargetsVerified:true,checked:1000},verifiedTargets:'x'.repeat(43_000)})
 const validation=tool('validate','validate_document',{revision:9,evidenceId:'validate',reportId:'report',nextOffset:0,coverage:'仅核验属性',plans:['x'.repeat(40_000)]})
 const pages=Array.from({length:32},(_,i)=>tool(`page-${i}`,'read_task_report',{revision:9,reportId:'report',offset:i*6000,nextOffset:(i+1)*6000,fragment:'文'.repeat(6000)}))
 const error=tool('error','read_task_report',{error:'报告已过期'},true)
 const write=tool('write','apply_formatting',{revision:9,validation:{checks:['已提交']}})
 const messages=[audit,validation,...pages,error,write]
 const saved=structuredClone(messages)
 const projected=await budgetDocumentContext(messages)
 assert.ok(inspectModelPayload({messages:projected}).requestBytes<250_000)
 const parse=i=>JSON.parse(projected[i].content[0].text)
 assert.equal(parse(0).evidenceId,'verify')
 assert.equal(parse(0).audit.planTargetsVerified,true)
 assert.equal(parse(1).reportId,'report')
 assert.equal(parse(1).nextOffset,0)
 assert.equal(parse(2).offset,0)
 assert.equal(parse(2).nextOffset,6000)
 assert.equal(parse(2).fragment,undefined)
 assert.equal(parse(33).fragment,pages.at(-1).details.fragment)
 assert.deepEqual(projected.slice(-2),[error,write])
 assert.deepEqual(messages,saved)
})

test('repeated identical skills are projected once without dropping changed guidance or errors',async()=>{
 const skill=(toolCallId,content,isError=false)=>({role:'toolResult',toolName:'load_document_skill',toolCallId,isError,
   content:[{type:'text',text:JSON.stringify({name:'docx-objects',content})}]})
 const messages=[skill('older','边框旧规则'),skill('duplicate','边框新规则'),skill('latest','边框新规则'),skill('error','边框新规则',true)]
 const saved=structuredClone(messages), result=await budgetDocumentContext(messages)
 assert.equal(JSON.parse(result[0].content[0].text).content,'边框旧规则')
 assert.equal(JSON.parse(result[1].content[0].text).identicalReadAvailableAt,'latest')
 assert.equal(JSON.parse(result[2].content[0].text).content,'边框新规则')
 assert.deepEqual(result[3],messages[3])
 assert.deepEqual(messages,saved)
})

test('a repeated inspection restores evidence removed from model context without recomputing',async()=>{
 const cache=createTaskReads()
 const data={revision:1,hash:'abc',view:'paragraphs',pagination:{returned:1},items:[{index:0,text:'原文'.repeat(1000)}]}
 let executions=0
 const execute=async()=>{executions++;return {details:data,content:[{type:'text',text:JSON.stringify(data)}]}}
 await cache.run(1,{},'original',execute)
 const old={role:'toolResult',toolName:'inspect_document',toolCallId:'original',content:[{type:'text',text:JSON.stringify(data)}]}
 const projected=await budgetDocumentContext([old,read('latest')],{budgetBytes:1})
 assert.equal(JSON.parse(projected[0].content[0].text).omittedForContextBudget,true)
 const recovered=await cache.run(1,{},'recovered',execute)
 assert.equal(recovered.reused,true)
 assert.deepEqual(recovered.result.items,data.items)
 assert.equal(recovered.result.identicalReadAvailableAt,'original')
 recovered.result.items[0].text='mutated'
 assert.equal((await cache.run(1,{},'again',execute)).result.items[0].text,data.items[0].text)
 assert.equal(executions,1)
 await cache.run(2,{},'new-version',execute)
 assert.equal(executions,2)
})

test('inspection cache evicts bounded results and recovered large reads retain repeat metadata',async()=>{
 const cache=createTaskReads(),pages=createTaskResultPages()
 const execute=async()=>({details:{revision:1,pagination:{returned:1},items:['x'.repeat(1_100_000)]}})
 await cache.run(1,{offset:0},'first',execute)
 await cache.run(1,{offset:1},'second',execute)
 const hit=await cache.run(1,{offset:1},'repeat',execute)
 assert.equal(hit.reused,true)
 const projected=pages.project({details:hit.result,content:[{type:'text',text:JSON.stringify(hit.result)}]},'inspect_document')
 assert.equal(projected.details.identicalReadAvailableAt,'second')
 assert.ok(Buffer.byteLength(projected.content[0].text)<=toolResultBytes)
 assert.equal((await cache.run(1,{offset:0},'evicted',execute)).reused,false)
 const oversized=async()=>({details:{revision:1,pagination:{returned:1},items:['x'.repeat(2_000_001)]}})
 await cache.run(1,{offset:2},'large',oversized)
 assert.equal((await cache.run(1,{offset:2},'large-again',oversized)).reused,false)
})
