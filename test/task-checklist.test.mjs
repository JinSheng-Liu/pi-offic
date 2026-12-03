import test from 'node:test'
import assert from 'node:assert/strict'
import {createChecklist,resumeChecklist,updateChecklist,runToTaskBoundary} from '../server/task-checklist.mjs'
const proof = (toolCallId, revision, kind = 'commit') => ({toolCallId, revision, kind, targets: ['paragraph:0']})

test('whole-document work remains pending after a partial model summary',async()=>{
  const checklist=planned(),messages=[];let rev=1
  await runToTaskBoundary({checklist,request:'整理',revision:async()=>rev,revalidate:async item=>item.id==='body',hasCommits:()=>rev>1,persist:async()=>{},prompt:async message=>{
    messages.push(message);rev++
    const targets=checklist.items.slice(0,1)
    updateChecklist(checklist,targets.map(i=>({...i,state:'addressed',revision:rev,reason:'已检查并提交对应范围',evidenceId:'write',target:'paragraph:0'})),rev,[proof('write',rev)])
  }})
  assert.deepEqual(messages,['整理']);assert.deepEqual(checklist.items.map(x=>x.state),['addressed','pending']);assert.equal(checklist.stopReason,'scope-pending')
})
test('blocked region leaves the other item pending',async()=>{
  const checklist=planned();let turns=0
  await runToTaskBoundary({checklist,request:'整理',revision:async()=>1,hasCommits:()=>false,persist:async()=>{},prompt:async()=>{
    turns++;const targets=checklist.items.slice(0,1)
    updateChecklist(checklist,targets.map(i=>({...i,state:'blocked',revision:1,reason:'实际结构检查依据',evidenceId:'failed-tool',target:'目录条目'})),1,[{toolCallId:'failed-tool',toolName:'apply_formatting',isError:true,revision:1},proof('read',1,'inspection')])
  }})
  assert.equal(turns,1);assert.equal(checklist.stopReason,'scope-pending')
})
test('an empty result leaves the current checklist pending',async()=>{
  const checklist=planned();let turns=0
  await runToTaskBoundary({checklist,request:'整理',revision:async()=>1,hasCommits:()=>false,persist:async()=>{},prompt:async()=>{turns++}})
  assert.equal(turns,1);assert.equal(checklist.stopReason,'scope-pending');assert.ok(checklist.items.every(i=>i.state==='pending'))
})
test('ledger preserves omitted pending items and rejects stale or unexplained closure',()=>{
  const checklist=planned(),first=checklist.items[0]
  assert.throws(()=>updateChecklist(checklist,[{...first,state:'addressed',revision:1,reason:'checked'}],2),/当前版本/)
  assert.throws(()=>updateChecklist(checklist,[{...first,state:'blocked',revision:2}],2),/具体检查/)
  updateChecklist(checklist,[{...first,state:'addressed',revision:2,reason:'checked',evidenceId:'write',target:'paragraph:0'}],2,[proof('write',2)])
  assert.equal(checklist.items.length,2);assert.equal(checklist.items[1].state,'pending')
})
test('read-only conversations do not trigger unsolicited work',async()=>{
  const checklist=createChecklist('这个字体是什么');let turns=0
  await runToTaskBoundary({checklist,request:'咨询',revision:async()=>1,hasCommits:()=>false,persist:async()=>{},prompt:async()=>turns++})
  assert.equal(turns,1)
  assert.equal(createChecklist('只分析全文排版问题，不需要修改').items.length,0)
})

test('cancellation prevents another model call and leaves remaining items intact',async()=>{
  const checklist=planned(),controller=new AbortController();let turns=0
  await assert.rejects(runToTaskBoundary({checklist,request:'整理',revision:async()=>1,hasCommits:()=>false,persist:async()=>{},signal:controller.signal,prompt:async()=>{turns++;controller.abort()}}),{name:'AbortError'})
  assert.equal(turns,1);assert.ok(checklist.items.every(i=>i.state==='pending'))
})

test('a commit does not automatically request another Agent run',async()=>{
  const checklist=planned();let rev=1
  await runToTaskBoundary({checklist,request:'整理',revision:async()=>rev,hasCommits:()=>true,persist:async()=>{},prompt:async()=>rev++})
  assert.equal(rev,2);assert.equal(checklist.stopReason,'scope-pending')
})

function planned(){
 const checklist=createChecklist('全文排版')
 updateChecklist(checklist,[{id:'body',label:'用户指定的正文格式',state:'pending'},{id:'toc',label:'实际目录格式',state:'pending'}],1)
 return checklist
}
test('new tasks have no fixed document regions and cannot silently finish without a plan',async()=>{
 const checklist=createChecklist('全文排版');assert.deepEqual(checklist.items,[])
 let turns=0
 await runToTaskBoundary({checklist,request:'全文排版',revision:async()=>1,hasCommits:()=>false,persist:async()=>{},prompt:async()=>turns++})
 assert.equal(turns,1);assert.equal(checklist.stopReason,'scope-pending')
})
test('unexamined work cannot be marked blocked without current tool failure evidence',()=>{
 const checklist=planned(),item={...checklist.items[0],state:'blocked',reason:'尚未全量检查',revision:2,target:'正文',evidenceId:'fake'}
 assert.throws(()=>updateChecklist(checklist,[item],2),/真实失败/)
 assert.throws(()=>updateChecklist(checklist,[item],2,[{toolCallId:'fake',toolName:'apply_formatting',isError:true,revision:1}]),/真实失败/)
 assert.equal(checklist.items[0].state,'pending')
 updateChecklist(checklist,[{...item,state:'awaitingVerification'}],2)
 assert.equal(checklist.items[0].state,'awaitingVerification')
})
test('awaiting verification remains pending without another prompt',async()=>{
 const checklist=createChecklist('修改正文');let turns=0
 updateChecklist(checklist,[{id:'body',label:'正文字体',state:'awaitingVerification',reason:'已提交，待回读',revision:2}],2)
 await runToTaskBoundary({checklist,request:'检查',revision:async()=>2,hasCommits:()=>true,persist:async()=>{},prompt:async()=>{
  turns++
 }})
 assert.equal(turns,1)
 assert.equal(checklist.items[0].state,'awaitingVerification')
})
test('legacy fixed scopes are not reintroduced on resume',()=>{
 assert.deepEqual(resumeChecklist({items:[{id:'scope-1',label:'页面与分节',state:'blocked'}]},'继续全文排版').items,[])
 const c=planned();c.items[0].state='blocked'
 assert.equal(resumeChecklist(c,'继续').items[0].state,'pending')
})

test('a model assertion or unrelated tool cannot close a document requirement', () => {
  const checklist = createChecklist('设置正文 12 磅')
  const item = { id: 'body', label: '正文 12 磅', state: 'addressed', reason: '字号已设置', revision: 2 }
  assert.throws(() => updateChecklist(checklist, [item], 2), /工具证据/)
  const evidence = [{ toolCallId: 'read', toolName: 'inspect_document', revision: 1, kind: 'inspection' }]
  assert.throws(() => updateChecklist(checklist, [{ ...item, evidenceId: 'read' }], 2, evidence), /工具证据/)
  assert.throws(() => updateChecklist(checklist, [{ ...item, evidenceId: 'write', target: 'paragraph:1' }], 2, [proof('write',2)]), /工具证据/)
  assert.deepEqual(checklist.items, [])
})

test('an explicit accurate TOC page-number request stays unresolved', async () => {
  for (const request of ['让目录的页码跟正文对应', '目录页码需与正文一致', '目录页码须和正文实际页码相符']) {
    assert.equal(createChecklist(request).items[0]?.id, 'toc-page-numbers', request)
  }
  const checklist = createChecklist('生成正式目录，目录页码必须准确')
  const item = checklist.items.find(item => item.id === 'toc-page-numbers')
  assert.equal(item?.state, 'blocked')
  assert.throws(() => updateChecklist(checklist, [{ ...item, state: 'addressed', revision: 2, reason: '已生成目录域', evidenceId: 'toc' }], 2,
    [{ toolCallId: 'toc', toolName: 'update_native_toc', revision: 2, kind: 'commit' }]), /目录页码/)
  await runToTaskBoundary({ checklist, request: '生成目录', revision: async () => 2, hasCommits: () => true, persist: async () => {}, prompt: async () => {
    updateChecklist(checklist, [{id:'toc',label:'生成原生目录',state:'addressed',revision:2,reason:'目录域已提交',evidenceId:'toc',target:'paragraph:0'}], 2,[proof('toc',2)])
  } })
  assert.equal(checklist.stopReason, 'blocked')
  assert.equal(checklist.continuations, 0)
  assert.match(checklist.items.find(item => item.id === 'toc-page-numbers').reason, /目录页码尚未通过核验/)
})

test('legacy cover pagination does not hold a formatted task open', async () => {
  const checklist = createChecklist('按样板排版')
  checklist.items = [
    {id:'template-body',label:'正文格式',state:'addressed',revision:2},
    {id:'template-cover-pagination',label:'封面分页',state:'awaitingVerification',revision:2},
  ]
  let turns = 0
  await runToTaskBoundary({checklist,request:'按样板排版',revision:async()=>2,hasCommits:()=>true,
    persist:async()=>{},prompt:async()=>turns++})
  assert.equal(turns,1)
  assert.equal(checklist.stopReason,'scope-addressed')
  assert.deepEqual(checklist.items.map(item=>item.id), ['template-body'])
})

test('leaving existing TOC page numbers alone does not create a blocker', () => {
  for (const request of ['生成目录，不需要更新目录页码', '设置目录标题，目录页码保留', '更新目录条目，目录页码沿用原稿', '只生成正式目录', '调整目录页码字体为宋体', '目录页码靠右']) {
    assert.equal(createChecklist(request).items.length, 0, request)
  }
})

test('an explicitly permitted TOC page-number limitation is not a write blocker', () => {
  const fallback='分别说明目录域、收录层级、链接和实际页码是否已核验。如果项目不能根据实际分页重算页码，明确写「目录页码未核验」，不要填猜测值。'
  assert.equal(createChecklist(fallback).items.length,0)
  assert.equal(createChecklist('目录页码必须准确。'+fallback).items[0]?.id,'toc-page-numbers')
})

test('a checklist cannot close against stale evidence without revalidation', async () => {
  const checklist = createChecklist('设置字号')
  updateChecklist(checklist,[{id:'size',label:'字号',state:'addressed',revision:2,target:'paragraph:0',evidenceId:'a',reason:'已核验'}],2,[proof('a',2)])
  await runToTaskBoundary({checklist,request:'设置字号',revision:async()=>3,hasCommits:()=>true,persist:async()=>{},prompt:async()=>{},maxContinuations:0})
  assert.equal(checklist.items[0].state,'awaitingVerification')
  assert.notEqual(checklist.stopReason,'scope-addressed')
})

test('pending items that depend on a user decision do not prompt again',async()=>{
  const checklist=createChecklist('调整指定表格');let calls=0
  checklist.items=[{id:'choose',label:'确定表格',state:'needsDecision',host:true,revision:1},{id:'apply',label:'设置表头',state:'pending',dependsOn:['choose']}]
  await runToTaskBoundary({checklist,request:'调整',revision:async()=>1,hasCommits:()=>false,persist:async()=>{},prompt:async()=>calls++})
  assert.equal(calls,1);assert.equal(checklist.stopReason,'needs-decision')
})
