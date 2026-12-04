import test from 'node:test'
import assert from 'node:assert/strict'
import {consumeEvents} from '../src/lib/api.ts'
import {createDraftRefreshQueue} from '../src/lib/editor-events.ts'
import {mergeExtractedRules} from '../src/lib/template-rule-merge.ts'
import {applyAgentActivity} from '../src/composables/workspace-reply-stream.ts'
import {createPublicReplyText,publicReplyText} from '../server/public-reply-text.ts'
import {parseUserMessage} from '../shared/chat-user-message.ts'

test('history and live chat can display the same original user text',()=>{
 const envelope='\n[宿主模板任务：{"name":"报告","version":3}]\n内部规则'
 const selected='[当前编辑器选区提示：此处是提示，按全文执行。]\n'
 assert.deepEqual(parseUserMessage(selected+'只改第二段'+envelope),{text:'只改第二段',template:{name:'报告',version:3}})
 assert.equal(parseUserMessage('[继续同一任务；内部状态\n[/宿主继续上下文]\n继续剩余项').text,'继续剩余项')
 const old='[继续同一任务；内部状态，不重复已提交的操作。]\n原请求\n新补充'
 assert.equal(parseUserMessage(old,['原请求']).text,'新补充')
 const literal='保持原样\n[宿主模板任务：无效]\n后续原文'
 assert.deepEqual(parseUserMessage(literal),{text:literal,template:undefined})
})

test('SSE preserves Chinese across byte boundaries and CRLF events',async()=>{
 const bytes=new TextEncoder().encode('event: text\r\ndata: {"delta":"中文输出"}\r\n\r\nevent: done\ndata: {"state":"complete"}\n\n')
 const stream=new ReadableStream({start(c){for(const b of bytes)c.enqueue(new Uint8Array([b]));c.close()}})
 const events=[];await consumeEvents(new Response(stream),(event,data)=>events.push({event,data}))
 assert.deepEqual(events,[{event:'text',data:{delta:'中文输出'}},{event:'done',data:{state:'complete'}}])
})
test('SSE propagates HTTP errors instead of presenting success',async()=>{
 await assert.rejects(()=>consumeEvents(new Response(JSON.stringify({error:'服务不可用'}),{status:503}),()=>{}),/服务不可用/)
})

test('working draft refresh coalesces notifications without loading intermediate revisions',async()=>{
 const entered=Promise.withResolvers(),gate=Promise.withResolvers(),seen=[]
 let wanted=2,loaded=1
 const queue=createDraftRefreshQueue(async()=>{
   const requested=wanted
   seen.push(requested)
   if(requested===2){entered.resolve();await gate.promise}
   if(requested===wanted)loaded=requested
 },()=>loaded<wanted)
 const first=queue()
 await entered.promise
 wanted=3
 const second=queue()
 wanted=4
 const third=queue()
 gate.resolve()
 await Promise.all([first,second,third])
 assert.deepEqual(seen,[2,4])
 assert.equal(loaded,4)
})

test('SSE does not block later UI events behind a slow document callback',async()=>{
 const encoder=new TextEncoder()
 const stream=new ReadableStream({start(controller){
  controller.enqueue(encoder.encode('event: document\ndata: {"revision":2}\n\n'))
  controller.enqueue(encoder.encode('event: text\ndata: {"delta":"已继续输出"}\n\n'))
  controller.enqueue(encoder.encode('event: done\ndata: {"state":"complete"}\n\n'))
  controller.close()
 }})
 let releaseSlowDocument
 const slowDocument=new Promise(resolve=>{releaseSlowDocument=resolve})
 const events=[]
 const consuming=consumeEvents(new Response(stream),async(event)=>{
  events.push(`${event}:start`)
  if(event==='document') await slowDocument
  events.push(`${event}:end`)
 })
 await new Promise(resolve=>setTimeout(resolve,0))
 try {
  assert.deepEqual(events,['document:start','text:start','text:end','done:start','done:end'])
 } finally { releaseSlowDocument() }
 await consuming
 assert.equal(events.at(-1),'document:end')
})

test('SSE observes handler failure immediately but waits for in-flight updates before rejecting',async()=>{
 let release
 const gate=new Promise(resolve=>{release=resolve})
 const response=new Response('event: document\ndata: {}\n\nevent: error\ndata: {}\n\n')
 let finished=false
 const consuming=consumeEvents(response,async event=>{
  if(event==='document'){await gate;finished=true}
  else throw Error('模型失败')
 })
 const rejected=assert.rejects(consuming,/模型失败/)
 await new Promise(resolve=>setTimeout(resolve,0))
 assert.equal(finished,false)
 release()
 await rejected
 assert.equal(finished,true)
})

test('SSE network failure drains pending preview work before recovery',async()=>{
 let release,transport
 const gate=new Promise(resolve=>{release=resolve})
 const stream=new ReadableStream({start(controller){transport=controller}})
 let started=false,finished=false,settled=false
 const consuming=consumeEvents(new Response(stream),async()=>{
  started=true;await gate;finished=true
 }).finally(()=>{settled=true})
 const rejected=assert.rejects(consuming,/连接断开/)
 transport.enqueue(new TextEncoder().encode('event: document\ndata: {}\n\n'))
 await new Promise(resolve=>setTimeout(resolve,0))
 assert.equal(started,true)
 transport.error(Error('连接断开'))
 await new Promise(resolve=>setTimeout(resolve,0))
 assert.equal(settled,false)
 release()
 await rejected
 assert.equal(finished,true)
 assert.equal(stream.locked,false)
})

test('sample extraction replaces only supplied attributes and treats line spacing as one setting', () => {
 const draft={body:{font:{name:'宋体',latinName:'Calibri',bold:true},paragraph:{lineSpacing:20,spaceAfter:6}},
   page:{page:{widthTwips:11906,heightTwips:16838,orientation:'portrait'},margins:{left:1800,top:1000}},furniture:{titlePage:true,evenAndOddHeaders:true}}
 const sampled={body:{font:{size:12},paragraph:{lineSpacingMultiple:1.5}},page:{margins:{top:0}},furniture:{titlePage:false}}
 assert.deepEqual(mergeExtractedRules(draft,sampled),{
   body:{font:{name:'宋体',latinName:'Calibri',bold:true,size:12},paragraph:{spaceAfter:6,lineSpacingMultiple:1.5}},
   page:{page:draft.page.page,margins:{left:1800,top:0}},furniture:{titlePage:false,evenAndOddHeaders:true},
 })
 assert.equal(draft.body.paragraph.lineSpacing,20)
 assert.deepEqual(mergeExtractedRules(draft,{body:{font:{name:'黑体'}}}).body.font,{name:'黑体',bold:true})
})


test('public reply hides inline reasoning across streamed tags and in history',()=>{
  const original='已读取<think>内部内容</THINK>。已保存 < 10 项<think>未闭合内容'
  const expected='已读取。已保存 < 10 项'
  assert.equal(publicReplyText(original),expected)
  const stream=createPublicReplyText()
  const chunks=Array.from(original,character=>stream.push(character))
  assert.equal(chunks.join('')+stream.finish(),expected)
  assert.equal(stream.push('普通文本<')+stream.finish(),'普通文本<')
})

test('agent activity stream uses natural Chinese labels and structured tool details', () => {
  const reply: any = { role: 'assistant', text: '' }
  applyAgentActivity(reply, 'reasoning_status', { index: 0, state: 'running' })
  assert.equal(reply.activities[0].label, '分析排版方案')
  assert.equal(reply.activities[0].state, 'running')
  applyAgentActivity(reply, 'reasoning_status', { index: 0, state: 'complete' })
  assert.equal(reply.activities[0].state, 'complete')

  applyAgentActivity(reply, 'tool', {
    id: 'c1',
    name: 'read_context',
    category: 'read',
    label: '查阅「党政机关公文规范」',
    state: 'running',
    input: '{"action":"skill","skill":"official-document"}',
  })
  applyAgentActivity(reply, 'tool', {
    id: 'c1',
    name: 'read_context',
    category: 'read',
    label: '查阅「党政机关公文规范」',
    state: 'complete',
    summary: '已加载规范',
    details: [{ kind: 'kv', label: '参考规范', text: '党政机关公文规范' }],
    output: '{"skill":"official-document"}',
  })
  assert.equal(reply.activities[1].label, '查阅「党政机关公文规范」')
  assert.equal(reply.activities[1].category, 'read')
  assert.equal(reply.activities[1].detail, '已加载规范')
  assert.deepEqual(reply.activities[1].details, [{ kind: 'kv', label: '参考规范', text: '党政机关公文规范' }])
})
