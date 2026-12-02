import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { zipSync } from 'fflate'
import { paragraphDocument } from '../test/helpers/docx-fixture.mjs'
import { format } from '../server/engine.mjs'
import { readOoxmlDocument } from '../server/document/ooxml-reader.mjs'
import { unpack } from '../server/document/package.mjs'

const root = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(),'docx-style-gallery-'))
Object.assign(process.env,{PI_DOCX_DATA_DIR:root,OPENAI_API_KEY:''})
const { chromium } = await import(process.env.PI_PLAYWRIGHT_CORE || 'playwright-core')
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
let server, browser, model
const batchEntered=Promise.withResolvers(), releaseBatch=Promise.withResolvers()
try {
  model = createServer(async (req,res)=>{
    let body=''
    for await (const chunk of req) body+=chunk
    const request=JSON.parse(body)
    const hasToolResult=request.messages.some(message=>message.role==='tool')
    if (hasToolResult) {
      batchEntered.resolve()
      await releaseBatch.promise
    }
    const call={index:0,id:'style-test-format',type:'function',function:{name:'apply_formatting',arguments:JSON.stringify({revision:1,operations:[{scope:'indices',indices:[0],font:{size:16}}]})}}
    const frame=(delta,finish_reason=null)=>`data: ${JSON.stringify({id:'mock-reply',object:'chat.completion.chunk',created:1,model:'test-model',choices:[{index:0,delta,finish_reason}]})}\n\n`
    res.writeHead(200,{'content-type':'text/event-stream'})
    const end=hasToolResult
    res.write(end ? frame({role:'assistant',content:'本次只调整了首段字号。'}) : frame({role:'assistant',tool_calls:[call]}))
    res.end(frame({},end?'stop':'tool_calls')+'data: [DONE]\n\n')
  }).listen(0,'127.0.0.1')
  await once(model,'listening')
  Object.assign(process.env,{OPENAI_API_KEY:'synthetic-only',PI_API_BASE_URL:`http://127.0.0.1:${model.address().port}/v1`,PI_MODEL:'test-model'})
  const { createApiMiddleware } = await import('../server/api.mjs')
  server = createServer(createApiMiddleware({staticRoot:resolve(process.argv[2] || 'dist')})).listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  const role = {scope:'namedStyle',styleName:'报告·正文'}
  let fixture = paragraphDocument(['History first','History second','Common choice','Apply here'])
  for (const index of [0,1,2]) fixture = (await format(fixture,[{...role,indices:[index],font:{size:10+index,color:'#225588'}}])).bytes
  const parts = unpack(fixture)
  parts['word/styles.xml'] = new TextEncoder().encode(new TextDecoder().decode(parts['word/styles.xml']).replace('</w:styles>', '<w:style w:type="paragraph" w:styleId="ImportedSame"><w:name w:val="报告·正文"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style></w:styles>'))
  fixture = Buffer.from(zipSync(parts))
  const ids = readOoxmlDocument(fixture).paragraphs.map(p=>p.styleId)
  const fileName = 'synthetic-style-gallery.docx'
  const uploaded = await fetch(`${origin}/api/documents?name=${fileName}`,{method:'POST',headers:{'content-type':type},body:fixture})
  assert.equal(uploaded.status,201)
  const url = `${origin}/api/documents/${(await uploaded.json()).id}`
  const legacyId = '00000000-0000-4000-8000-000000000001'
  const invalidId = '00000000-0000-4000-8000-000000000002'
  for (const [id, metadata] of [[legacyId, JSON.stringify({id:legacyId,name:'合成旧版文稿.docx',schema:'working-document'})], [invalidId, '{']]) {
    const folder = join(root,id)
    await mkdir(folder)
    await writeFile(join(folder,'metadata.json'),metadata,'utf8')
  }
  const listing = await fetch(`${origin}/api/documents`).then(response=>response.json())
  assert.deepEqual(listing.unavailable.map(({id,reason})=>[id,reason]),[[legacyId,'legacy'],[invalidId,'invalid']])
  const read = async revision => {
    const response = await fetch(`${url}/file?revision=${revision}`)
    assert.equal(response.status,200)
    return Buffer.from(await response.arrayBuffer())
  }
  browser = await chromium.launch({executablePath:process.env.PI_CHROME,headless:true,args:['--disable-background-networking']})
  const page = await browser.newPage({viewport:{width:1620,height:1000},acceptDownloads:true})
  page.setDefaultTimeout(8000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.route('**/*',route=>route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort())
  // Mock the settings response only; the test server never enables screenshot capture.
  await page.route(`${origin}/api/settings/model`,route=>route.fulfill({json:{
    configured:true,model:'test-model',baseUrl:`http://127.0.0.1:${model.address().port}/v1`,
  }}),{times:1})
  await page.goto(origin)
  await page.getByText('1 份文稿暂不可打开，原文件未改动。',{exact:true}).waitFor()
  assert.equal(await page.getByText(/合成旧版文稿|旧版存储格式/).count(),0)
  await page.getByRole('button',{name:'模型服务设置',exact:true}).click()
  const settings = page.getByRole('dialog',{name:'模型设置',exact:true})
  await settings.getByRole('button',{name:'取消',exact:true}).click()
  await settings.waitFor({state:'hidden'})
  await page.locator(`.sidebar-doc-btn[title="${fileName}"]`).click()
  const editor = page.locator('.docx-page[data-page-index="0"]')
  await editor.getByText('History first',{exact:true}).waitFor()
  const select = text=>editor.getByText(text,{exact:true}).click()
  const trigger = page.locator('.studio-style-picker .docx-toolbar__style-trigger:visible')
  const revealStyles = async () => {
    if (!(await trigger.isVisible())) await page.locator('button.docx-toolbar__more-trigger:visible').click()
    await trigger.waitFor()
  }
  await select('History first')
  await revealStyles()
  await trigger.click()
  const list=page.getByRole('listbox').filter({has:page.getByRole('group',{name:'常用样式'})})
  const old=list.getByRole('group',{name:'当前段落使用的旧样式'}).getByRole('option')
  assert.equal(await old.getAttribute('aria-selected'),'true')
  const common=list.getByRole('group',{name:'常用样式'}).getByRole('option',{name:'报告·正文',exact:true})
  assert.equal(await common.locator('span').first().evaluate(node=>getComputedStyle(node).color),'rgb(34, 85, 136)')
  assert.equal(await list.getByRole('group',{name:'文档其他样式'}).getByRole('option',{name:'报告·正文',exact:true}).count(),1)
  assert.ok((await read(1)).equals(fixture))
  await list.focus()
  await page.keyboard.press('ArrowDown')
  assert.equal(await old.evaluate(node=>node===document.activeElement),true)
  await page.keyboard.press('Escape')
  await select('Apply here')
  await revealStyles()
  if (!(await list.isVisible())) await trigger.click()
  await common.click()
  const save=page.locator('.doc-topbar-right').getByRole('button',{name:'保存',exact:true})
  const saved = page.waitForResponse(response=>response.url()===`${url}/file` && response.request().method()==='PUT')
  await save.click()
  const saveResponse = await saved
  assert.equal(saveResponse.status(),200,await saveResponse.text())
  assert.equal((await saveResponse.json()).revision,2)
  let bytes=await read(2)
  assert.deepEqual(readOoxmlDocument(bytes).paragraphs.map(p=>p.styleId),[ids[0],ids[1],ids[2],ids[2]])
  assert.equal(readOoxmlDocument(bytes).paragraphs[0].font.size,10)
  const openActions = async () => {
    await revealStyles()
    const actions=page.locator('.studio-style-actions:visible')
    if (!(await actions.evaluate(node=>node.open))) await actions.locator('summary').click()
  }
  const update=async()=>{
    await select('Common choice'); await openActions()
    await page.getByRole('button',{name:'更新当前样式…',exact:true}).click()
    const dialog=page.getByRole('dialog',{name:'更新当前样式'})
    await dialog.getByRole('spinbutton').fill('18')
    await dialog.getByText(/主文档有 2 处引用/).waitFor()
    return dialog
  }
  await (await update()).getByRole('button',{name:'取消',exact:true}).click()
  assert.ok((await read(2)).equals(bytes))
  await (await update()).getByRole('button',{name:'更新并保存',exact:true}).click()
  await page.getByRole('dialog',{name:'更新当前样式'}).waitFor({state:'hidden'})
  bytes=await read(3)
  assert.deepEqual(readOoxmlDocument(bytes).paragraphs.map(p=>p.font.size),[10,11,18,18])
  await select('Apply here'); await openActions()
  await page.getByRole('button',{name:'另存为样式',exact:true}).click()
  const create=page.getByRole('dialog',{name:'另存为样式'})
  await create.waitFor({ timeout:2500 }).catch(async cause=>{
    throw new Error(`另存弹窗未打开：${(await page.getByRole('alert').allTextContents()).join(' / ')}；${errors.join(' / ')}`,{cause})
  })
  await create.getByLabel('样式名称').fill('单段强调')
  await create.getByRole('spinbutton').fill('16')
  await create.getByRole('button',{name:'保存并应用'}).click()
  await create.waitFor({state:'hidden'})
  bytes=await read(4)
  assert.deepEqual(readOoxmlDocument(bytes).paragraphs.map(p=>p.font.size),[10,11,18,16])
  const download=page.waitForEvent('download')
  await page.locator('.doc-topbar-right').getByRole('button',{name:'导出',exact:true}).click()
  assert.ok((await readFile(await (await download).path())).equals(bytes))
  const mobile=await browser.newPage({viewport:{width:1440,height:960},acceptDownloads:true})
  mobile.setDefaultTimeout(8000)
  await mobile.route('**/*',route=>route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort())
  await mobile.goto(origin)
  await mobile.locator(`.sidebar-doc-btn[title="${fileName}"]`).click()
  await mobile.locator('.docx-page').first().waitFor()
  await mobile.setViewportSize({width:420,height:860})
  const closeOutline=mobile.getByRole('button',{name:'收起目录',exact:true})
  if (await closeOutline.isVisible()) await closeOutline.click()
  await mobile.locator('.outline-drawer-backdrop').waitFor({state:'hidden'})
  await mobile.getByRole('button',{name:'更多选项',exact:true}).click()
  const exportItem=mobile.getByRole('menuitem',{name:'导出 DOCX',exact:true})
  const requests=[]
  mobile.on('request', request=>{if(request.url().includes('/file'))requests.push(request.url())})
  const downloaded=mobile.waitForEvent('download').catch(()=>null)
  await exportItem.click()
  const mobileDownload=await downloaded
  assert.ok(mobileDownload,JSON.stringify({requests,visible:await exportItem.isVisible(),alerts:await mobile.getByRole('alert').allTextContents()}))
  assert.ok((await readFile(await mobileDownload.path())).equals(bytes))
  const top=page.locator('.doc-topbar-right')
  await select('Apply here')
  await page.keyboard.press('End')
  await page.keyboard.insertText(' manual')
  const [manualDownload]=await Promise.all([page.waitForEvent('download'),top.getByRole('button',{name:'保存并导出',exact:true}).click()])
  const manual=await read(5)
  assert.ok((await readFile(await manualDownload.path())).equals(manual))
  assert.match(readOoxmlDocument(manual).text,/Apply here manual/)
  assert.equal(await page.getByRole('tab',{name:'版本',exact:true}).count(),0)
  assert.equal(await page.getByText('排版检查详情',{exact:true}).count(),0)
  assert.equal(await page.getByRole('button',{name:'检查当前页面',exact:true}).count(),0)
  assert.equal((await fetch(`${url}/file?revision=1`)).status,409)
  const templateCount=async()=> (await (await fetch(`${origin}/api/templates`)).json()).templates.length
  const beforeTemplates=await templateCount()
  await page.goto(origin)
  await page.getByRole('button',{name:'管理排版模板',exact:true}).click()
  const importSample=()=>page.locator('.templates-page input[type=file]').first().setInputFiles({name:'样式验收.docx',mimeType:type,buffer:manual})
  await importSample()
  await page.getByText('已填入，待保存',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'清除此规则',exact:true}).count(),1)
  assert.equal(await templateCount(),beforeTemplates)
  const backToLibrary = page.getByRole('button',{name:'模板库',exact:true})
  const leave = page.getByRole('dialog',{name:'返回前保存模板？',exact:true})
  const continueEditing = leave.getByRole('button',{name:'继续编辑',exact:true})
  const saveAndReturn = leave.getByRole('button',{name:'保存并返回',exact:true})
  await backToLibrary.click()
  await leave.waitFor()
  assert.equal(await leave.evaluate(dialog=>dialog.matches(':modal')),true)
  assert.equal(await continueEditing.evaluate(button=>document.activeElement===button),true)
  await page.keyboard.press('Control+s')
  await page.keyboard.press('Escape')
  await leave.waitFor({state:'hidden'})
  assert.equal(await backToLibrary.evaluate(button=>document.activeElement===button),true)
  await backToLibrary.click()
  await continueEditing.click()
  await leave.waitFor({state:'hidden'})
  await page.getByText('已填入，待保存',{exact:true}).waitFor()
  await backToLibrary.click()
  await leave.getByRole('button',{name:'放弃修改',exact:true}).click()
  await page.getByRole('heading',{name:'排版模板',exact:true}).waitFor()
  assert.equal(await templateCount(),beforeTemplates)

  await importSample()
  await page.getByText('已填入，待保存',{exact:true}).waitFor()
  await backToLibrary.click()
  const saveEntered = Promise.withResolvers()
  const releaseSave = Promise.withResolvers()
  await page.route(`${origin}/api/templates`,async route=>{
    saveEntered.resolve()
    await releaseSave.promise
    await route.fulfill({status:503,json:{error:'合成测试：模板暂时无法保存'}})
  },{times:1})
  try {
    await saveAndReturn.click()
    await saveEntered.promise
    assert.equal(await continueEditing.isDisabled(),true)
    await page.keyboard.press('Escape')
    assert.equal(await leave.isVisible(),true)
  } finally { releaseSave.resolve() }
  await leave.getByRole('alert').filter({hasText:'合成测试：模板暂时无法保存'}).waitFor()
  assert.equal(await templateCount(),beforeTemplates)
  const templateSaved=page.waitForResponse(r=>r.url()===`${origin}/api/templates` && r.request().method()==='POST')
  await saveAndReturn.click()
  const createdTemplate = await templateSaved
  assert.equal(createdTemplate.status(),201)
  const firstTemplate = await createdTemplate.json()
  assert.equal(await templateCount(),beforeTemplates+1)
  await leave.waitFor({state:'hidden'})
  await page.getByRole('heading',{name:'排版模板',exact:true}).waitFor()
  const secondTemplate = await fetch(`${origin}/api/templates`,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'替换测试模板',rules:{body:{font:{size:15}}}})})
  assert.equal(secondTemplate.status,201)
  const stoppedName='synthetic-partial-task.docx'
  const stoppedSource=paragraphDocument(['Editable after task','Unchanged paragraph'])
  const stoppedUpload=await fetch(`${origin}/api/documents?name=${stoppedName}`,{method:'POST',headers:{'content-type':type},body:stoppedSource})
  assert.equal(stoppedUpload.status,201)
  const stoppedUrl=`${origin}/api/documents/${(await stoppedUpload.json()).id}`
  await page.goto(origin)
  await page.locator(`.sidebar-doc-btn[title="${stoppedName}"]`).click()
  await editor.getByText('Editable after task',{exact:true}).waitFor()
  const templateButton = page.getByRole('button',{name:'引用排版模板',exact:true})
  const composer = page.getByRole('textbox',{name:'输入排版要求',exact:true})
  const selectTemplate = async name => {
    await templateButton.click()
    const choice = page.getByRole('dialog',{name:'选择要引用的排版模板'}).getByRole('button').filter({has:page.getByText(name,{exact:true})})
    await choice.press('Enter')
    await page.locator('.template-ref-name-btn').getByText(name,{exact:true}).waitFor()
    assert.equal(await templateButton.innerText(),'模板')
    assert.ok(!(await composer.getAttribute('placeholder')).includes(name))
  }
  await selectTemplate(firstTemplate.name)
  await selectTemplate('替换测试模板')
  await page.getByRole('button',{name:'移除本次模板',exact:true}).click()
  await page.locator('.template-ref-name-btn').waitFor({state:'detached'})
  assert.equal(await page.getByRole('button',{name:'应用模板',exact:true}).count(),0)
  const exportUrl=`${stoppedUrl}/file?revision=1`
  await page.route(`${stoppedUrl}/directory-pages?revision=1`, route => route.fulfill({
    status:404, contentType:'application/json', body:JSON.stringify({error:'API 路径不存在'}),
  }), {times:1})
  const downloadEntered=Promise.withResolvers(), releaseDownload=Promise.withResolvers()
  await page.route(exportUrl,async route=>{
    const response=await route.fetch()
    downloadEntered.resolve()
    await releaseDownload.promise
    await route.fulfill({response})
  },{times:1})
  const racingDownload=page.waitForEvent('download')
  await top.getByRole('button',{name:'导出',exact:true}).click()
  await Promise.race([downloadEntered.promise,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('导出请求未发出')),8000);timer.unref()})])
  try {
    const other=page.locator(`.sidebar-doc-btn[title="${fileName}"]`)
    if (!(await other.isVisible())) await page.getByRole('button',{name:/展开文稿列表/}).first().click()
    await other.click()
    await select('History first')
  } finally { releaseDownload.resolve() }
  const originalDownload=await racingDownload
  assert.equal(originalDownload.suggestedFilename(),stoppedName)
  assert.deepEqual(await readFile(await originalDownload.path()),Buffer.from(stoppedSource))
  await page.goto(origin)
  await page.locator(`.sidebar-doc-btn[title="${stoppedName}"]`).click()
  const send = page.getByRole('button',{name:'发送',exact:true})
  const emptyComposerHeight = await composer.evaluate(el=>el.clientHeight)
  await composer.fill(Array(12).fill('调整首段字号').join('\n'))
  assert.ok(await composer.evaluate(el=>el.clientHeight)>emptyComposerHeight)
  assert.ok(await composer.evaluate(el=>el.clientHeight)<=140)
  await composer.fill('调整首段字号并检查全文。')
  await composer.dispatchEvent('keydown',{key:'Enter',isComposing:true})
  assert.ok(await send.isVisible())
  await composer.press('Shift+Enter')
  assert.equal(await composer.inputValue(),'调整首段字号并检查全文。\n')
  await composer.press('Enter')
  await Promise.race([batchEntered.promise,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('未进入普通排版的下一轮')),8000);timer.unref()})])
  try {
    assert.equal((await (await fetch(`${stoppedUrl}/task`)).json()).active,true)
    assert.equal(await page.getByText('正在处理，可先输入下一条需求',{exact:true}).count(),0)
    assert.ok(await page.getByRole('button',{name:'暂停处理',exact:true}).isVisible())
    const liveTrace = page.locator('details.agent-trace').filter({hasText:'正在处理文档'})
    const indicator = liveTrace.locator(':scope > summary .activity-indicator')
    await indicator.waitFor()
    const dots = indicator.locator('.ring-dot')
    assert.equal(await dots.count(),8)
    assert.match(await dots.first().evaluate(el=>getComputedStyle(el).animationName),/^orb-ring-chase/u)
    assert.equal(await dots.first().evaluate(el=>getComputedStyle(el).animationDuration),'1.6s')
    await page.emulateMedia({reducedMotion:'reduce'})
    assert.equal(await dots.first().evaluate(el=>getComputedStyle(el).animationName),'none')
    assert.equal(await liveTrace.getAttribute('open'),'')
    const progressText = page.locator('.agent-progress-text')
    await progressText.filter({hasText:'已保存到工作稿（格式调整：1 项操作）'}).waitFor()
    const traceToggle = liveTrace.locator(':scope > summary')
    await traceToggle.click()
    assert.equal(await liveTrace.getAttribute('open'),null)
    assert.equal(await progressText.isVisible(),true)
    await traceToggle.click()
    const stages = liveTrace.getByRole('list',{name:'处理阶段',exact:true})
    await stages.getByText('已保存修改',{exact:false}).waitFor()
    assert.equal(await stages.getByText('读取文档',{exact:true}).count(),0)
    const saveStep = stages.locator('summary').filter({hasText:'已保存修改'})
    await saveStep.press('Enter')
    await stages.getByText('格式调整：1 项操作',{exact:true}).waitFor()
    if (process.env.PI_AGENT_PANEL_SHOT) {
      await saveStep.evaluate(element=>element.blur())
      await page.locator('.assistant-panel').screenshot({path:process.env.PI_AGENT_PANEL_SHOT})
    }
    const [batchDownload]=await Promise.all([page.waitForEvent('download'),top.getByRole('button',{name:'导出',exact:true}).click()])
    const revision2=await fetch(`${stoppedUrl}/file?revision=2`)
    assert.equal(revision2.status,200)
    assert.equal(batchDownload.suggestedFilename(),stoppedName)
    const downloaded = Buffer.from(await revision2.arrayBuffer())
    assert.deepEqual(await readFile(await batchDownload.path()),downloaded)
    assert.equal(readOoxmlDocument(downloaded).paragraphs[0].font.size,16)
    assert.equal((await (await fetch(`${stoppedUrl}/task`)).json()).active,true)
    assert.equal(await top.getByRole('button',{name:'已保存',exact:true}).isDisabled(),true)
  } finally { releaseBatch.resolve() }
  await page.getByRole('button',{name:'继续处理上次未完成项',exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'保留部分结果',exact:true}).count(),0)
  const finishedTrace = page.locator('details.agent-trace').last()
  assert.equal(await page.locator('.agent-progress-text').count(),0)
  const taskResult=(await (await fetch(`${stoppedUrl}/task`)).json()).result
  assert.equal(taskResult.state,'partial')
  assert.deepEqual(taskResult.committedRevisions.map(item=>item.revision),[2])
  assert.equal(await page.getByText('部分完成 · 修改已保存',{exact:true}).count(),1)
  assert.equal(await page.locator('.assistant-panel .commit-receipt-pill').count(),0)
  await select('Editable after task')
  await page.keyboard.press('End')
  await page.keyboard.insertText(' edited')
  const [unlockedDownload]=await Promise.all([page.waitForEvent('download'),top.getByRole('button',{name:'保存并导出',exact:true}).click()])
  const stoppedSaved=await fetch(`${stoppedUrl}/file?revision=3`)
  assert.equal(stoppedSaved.status,200)
  const stoppedBytes=Buffer.from(await stoppedSaved.arrayBuffer())
  assert.ok((await readFile(await unlockedDownload.path())).equals(stoppedBytes))
  const stoppedReadback=readOoxmlDocument(stoppedBytes)
  assert.equal(stoppedReadback.paragraphs[0].text,'Editable after task edited')
  assert.equal(stoppedReadback.paragraphs[0].font.size,16)
  const stoppedMeta=await (await fetch(stoppedUrl)).json()
  assert.equal(stoppedMeta.activeTask,null)
  assert.ok(!('versions' in stoppedMeta))
  assert.equal((await fetch(`${stoppedUrl}/file?revision=2`)).status,409)

  const resultCases = [
    {text:'合成完成',status:'校排已完成',savedChanges:true},
    {text:'合成暂停',status:'已暂停',savedChanges:true},
    {text:'',status:'未完成',taskNote:'合成失败：请重试'},
    {text:'合成部分完成',status:'部分完成',savedChanges:true,steps:[
      {id:'sample-tool-a',category:'tool',state:'complete',label:'读取文档'},
      {id:'sample-tool-b',category:'tool',state:'complete',label:'读取文档'},
      {id:'sample-tool-error',category:'tool',state:'error',label:'读取文档'},
      {id:'sample-tool-c',category:'tool',state:'complete',label:'读取文档'},
      {id:'requirement-proof',category:'checklist',state:'addressed',label:'标题字号',detail:'已回读确认'},
      {id:'requirement-sample',category:'checklist',state:'needsDecision',label:'正文分节',detail:'请确认正文起点'},
    ]},
  ]
  await page.route(`${stoppedUrl}/chat`,route=>route.fulfill({json:{messages:resultCases.map(result=>({role:'assistant',...result}))}}),{times:1})
  await page.goto(origin)
  await page.locator(`.sidebar-doc-btn[title="${stoppedName}"]`).click()
  await page.getByText('合成部分完成',{exact:true}).waitFor()
  for (const label of ['校排完成，已保存','已暂停 · 修改已保存','未完成','部分完成 · 修改已保存']) {
    assert.equal(await page.locator('.agent-end-badge').getByText(label,{exact:true}).count(),1)
  }
  assert.equal(await page.getByRole('alert').filter({hasText:'合成失败：请重试'}).count(),1)
  await page.getByRole('list',{name:'待处理事项',exact:true}).getByText('请确认正文起点',{exact:true}).waitFor()
  const trace = page.locator('.turn-row').filter({hasText:'合成部分完成'}).locator('details.agent-trace')
  assert.equal(await trace.getAttribute('open'),null)
  assert.ok(await trace.evaluate(trace=>trace.nextElementSibling?.textContent.includes('合成部分完成')))
  await trace.locator(':scope > summary').press('Enter')
  const stages = trace.getByRole('list',{name:'处理阶段',exact:true})
  assert.deepEqual(await stages.locator('.trace-stage').evaluateAll(rows=>rows.map(row=>row.dataset.state)),['error','complete','pending'])
  await stages.locator('summary').filter({hasText:'处理文档'}).press('Enter')
  await stages.getByText('有操作未完成：读取文档',{exact:true}).waitFor()
  await stages.locator('summary').filter({hasText:'核对排版要求'}).press('Enter')
  await stages.getByText(/标题字号：已回读确认/u).waitFor()
  await page.emulateMedia({reducedMotion:'no-preference'})
  const pendingRing = stages.locator('.trace-stage[data-state="pending"] .ring-dot').first()
  assert.equal(await pendingRing.evaluate(el=>getComputedStyle(el).animationName),'none')
  if (process.env.PI_AGENT_PANEL_RESULT_SHOT) {
    await page.evaluate(()=>document.activeElement?.blur())
    await trace.screenshot({path:process.env.PI_AGENT_PANEL_RESULT_SHOT})
  }
  assert.equal(await page.getByText('请确认正文起点',{exact:true}).count(),1)
  const pauseSent = Promise.withResolvers()
  await page.route(`${stoppedUrl}/chat`, async route=>{
    if (route.request().method()!=='POST') return route.fallback()
    await pauseSent.promise
    await route.fulfill({contentType:'text/event-stream', body:'event: done\ndata: {"state":"paused"}\n\n'})
  })
  await page.route(`${stoppedUrl}/pause`, async route=>{
    await route.fulfill({json:{}})
    pauseSent.resolve()
  },{times:1})
  try {
    await composer.fill('检查下一项')
    await send.click()
    await page.getByRole('button',{name:'暂停处理',exact:true}).click()
    await page.getByText('已暂停',{exact:true}).waitFor()
  } finally { pauseSent.resolve() }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({history:2,importedSameName:true,openUntouched:true,applyExisting:true,keyboard:true,cancelUntouched:true,confirmedReferences:2,createScoped:true,exportExact:true,mobileExportExact:true,saveAndExport:true,noVersionHistory:true,noManualLayoutReview:true,templateDraftBeforeSave:true,templateSelectionAndRemoval:true,partialUnlocked:true,exportDuringFormatting:true,exportBoundAcrossSwitch:true}))
} finally {
  releaseBatch.resolve()
  await browser?.close()
  if (server?.listening) { server.closeAllConnections(); await new Promise(done=>server.close(done)) }
  if (model?.listening) { model.closeAllConnections(); await new Promise(done=>model.close(done)) }
  await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150})
}
