import { documentModelDelta } from '../test/helpers/document-model-tools.ts'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { documentFixture, richParagraph, paragraphDocument } from '../test/helpers/docx-fixture.ts'
import { readOoxmlDocument } from '../server/document/ooxml-reader.ts'
import { M } from '../server/document/package.ts'
import { linkedDirectoryFixture } from '../test/helpers/linked-directory-fixture.ts'
import { refreshLinkedTocPages } from '../server/document/directory/linked-toc-pages.ts'

const root = await mkdtemp(join(process.env.QA_SCRATCH_DIR || tmpdir(),'home-sample-'))
const type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const secret = 'Synthetic sample text never sent to model'
const requests = []
let model, app, browser
try {
  model = createServer(async (req,res)=>{
    let body=''
    for await(const chunk of req) body+=chunk
    requests.push(body)
    const {messages}=JSON.parse(body)
    const used=messages.some(message=>message.role==='tool')
    const delta=used ? {role:'assistant',content:'已核对样板规则。'} : {role:'assistant',tool_calls:[{
      index:0,id:'apply-sample',type:'function',function:{name:'apply_layout_template',arguments:JSON.stringify({revision:1})},
    }]}
    const frame=(delta,finish_reason)=>`data: ${JSON.stringify({id:'local-sample',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:documentModelDelta(delta),finish_reason}]})}\n\n`
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.end(frame(delta,null)+frame({},used?'stop':'tool_calls')+'data: [DONE]\n\n')
  }).listen(0,'127.0.0.1')
  await once(model,'listening')
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:'local-test-only',MODEL_BASE_URL:`http://127.0.0.1:${model.address().port}/v1`,MODEL_ID:'test'})
  const {createApiMiddleware}=await import('../server/api.ts')
  app=createServer(createApiMiddleware({staticRoot:resolve(process.argv[2] || 'dist')})).listen(0,'127.0.0.1')
  await once(app,'listening')
  const origin=`http://127.0.0.1:${app.address().port}`
  const get=path=>fetch(`${origin}/api/${path}`).then(r=>r.json())
  const {chromium}=await import(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true,args:['--disable-background-networking']})
  const page=await browser.newPage({viewport:{width:1440,height:920},acceptDownloads:true})
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(12000)
  await page.route('**/*',route=>route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort())
  await page.goto(origin)
  const target=page.getByRole('group',{name:'待修改文档',exact:true})
  const sample=page.getByRole('group',{name:'排版模板',exact:true})
  const input=page.getByLabel('排版要求',{exact:true})
  const startFormatting=page.getByRole('button',{name:'开始排版',exact:true})
  const choose=(group,name,bytes)=>group.locator('input[type=file]').setInputFiles({name,mimeType:type,buffer:Buffer.from(bytes)})
  const targetText='Target paragraph stays intact.'
  const targetFile=paragraphDocument([targetText])
  const sampleName='合成排版样板.docx'
  const sampleFile=documentFixture(richParagraph(secret,'<w:jc w:val="center"/>','<w:sz w:val="40"/>'))
  const [left,right,chat]=await Promise.all([target.boundingBox(),sample.boundingBox(),input.boundingBox()])
  assert.ok(left.x<right.x && Math.abs(left.y-right.y)<5 && Math.abs(left.height-right.height)<1 && chat.y>=Math.max(left.y+left.height,right.y+right.height))
  // 核对控件仍位于各自文件夹内，不绑定具体装饰节点。
  async function checkSlotActions(view) {
    for (const [label, action] of [['待修改文档','新建空白文稿'], ['排版模板','从模板库选择']]) {
      const group = view.getByRole('group',{name:label,exact:true})
      const [bounds, button] = await Promise.all([group.boundingBox(),group.getByRole('button',{name:action,exact:true}).boundingBox()])
      assert.ok(bounds && button && button.x>=bounds.x-1 && button.x+button.width<=bounds.x+bounds.width+1)
    }
  }
  await checkSlotActions(page)
  const picker=page.waitForEvent('filechooser')
  const uploadTemplate=sample.getByRole('button',{name:'上传参考文档',exact:true})
  await uploadTemplate.press('Enter')
  await (await picker).setFiles({name:sampleName,mimeType:type,buffer:Buffer.from(sampleFile)})
  await sample.getByRole('button',{name:/^更换排版模板（当前：/u}).waitFor()
  await choose(sample,'错误格式.txt',Buffer.from('wrong format'))
  await sample.getByRole('alert').filter({hasText:'20 MB'}).waitFor()
  assert.equal(await target.getByRole('alert').count(),0)
  await sample.getByText(sampleName,{exact:true}).waitFor()
  assert.equal(await startFormatting.isDisabled(),true)
  await sample.getByRole('button',{name:'移除排版模板',exact:true}).click()
  assert.equal(await uploadTemplate.evaluate(el=>document.activeElement===el),true)
  assert.equal(await sample.getByRole('alert').count(),0)
  await choose(target,'损坏原稿.docx',Buffer.from('not a docx'))
  await page.getByRole('button',{name:'打开文档',exact:true}).click()
  await target.getByRole('alert').filter({hasText:'不是有效的 DOCX'}).waitFor()
  assert.equal(await sample.getByRole('alert').count(),0)
  assert.equal((await get('documents')).documents.length,0)
  await choose(target,'待改文稿.docx',targetFile)
  await choose(sample,'损坏样板.docx',Buffer.from('not a docx'))
  await startFormatting.click()
  await sample.getByRole('alert').filter({hasText:'不是有效的 DOCX'}).waitFor()
  assert.equal(await target.getByRole('alert').count(),0)
  assert.equal((await get('documents')).documents.length,0)
  assert.equal(requests.length,0)
  const drag=await page.evaluateHandle(({name,type,bytes})=>{
    const transfer=new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)],name,{type}))
    return transfer
  },{name:sampleName,type,bytes:[...sampleFile]})
  await sample.dispatchEvent('dragenter',{dataTransfer:drag})
  assert.equal(await sample.evaluate(el=>el.classList.contains('is-dragging')),true)
  assert.equal(await target.evaluate(el=>el.classList.contains('is-dragging')),false)
  await sample.dispatchEvent('drop',{dataTransfer:drag})
  await sample.getByText(sampleName,{exact:true}).waitFor()
  await target.getByText('待改文稿.docx',{exact:true}).waitFor()
  const firstPage = group => group.locator('.doc-thumbnail[data-preview-state="ready"] .docx-page[data-page-index="0"]')
  await firstPage(target).getByText(targetText,{exact:true}).first().waitFor()
  await firstPage(sample).getByText(secret,{exact:true}).first().waitFor()
  assert.equal((await get('documents')).documents.length,0)
  assert.equal(await sample.getByRole('alert').count(),0)
  const multiDrop=await page.evaluateHandle(()=>{
    const transfer=new DataTransfer()
    transfer.items.add(new File(['one'],'one.docx'))
    transfer.items.add(new File(['two'],'two.docx'))
    return transfer
  })
  await target.dispatchEvent('drop',{dataTransfer:multiDrop})
  await target.getByRole('alert').filter({hasText:'一份 DOCX'}).waitFor()
  await target.getByText('待改文稿.docx',{exact:true}).waitFor()
  assert.equal(await sample.getByRole('alert').count(),0)
  await multiDrop.dispose()
  await drag.dispose()
  const requestHeight=await input.evaluate(el=>el.clientHeight)
  await input.fill('排版要求\n'.repeat(12))
  assert.ok(await input.evaluate((el,initial)=>el.clientHeight>initial && el.scrollHeight>el.clientHeight,requestHeight))
  await input.fill('正文改为12磅；分节保持原样。')
  await page.route('**/api/documents/*/chat',async route=>{
    if (route.request().method()!=='POST') return route.fallback()
    await route.fulfill({status:503,json:{error:'合成测试：任务启动暂时失败'}})
  })
  await startFormatting.click()
  await page.getByText(/任务启动暂时失败/u).waitFor()
  const [doc]= (await get('documents')).documents
  assert.equal(doc.name,'待改文稿.docx')
  assert.equal(doc.revision,1)
  assert.equal(requests.length,0)
  await page.unroute('**/api/documents/*/chat')
  await page.getByRole('button',{name:'发送',exact:true}).click()
  await page.locator('.agent-end-badge').filter({hasText:/^模板已应用，已保存$/u}).waitFor()
  const task=await get(`documents/${doc.id}/task`)
  assert.equal(task.result.state,'complete')
  assert.equal(task.result.templateApplication.rulesVerified,true)
  assert.equal(task.active,false)
  assert.equal(await page.getByText('模板规则已核验',{exact:true}).count(),0)
  assert.equal(await page.locator('.template-result details[open]').count(),0)
  const [savedDoc]= (await get('documents')).documents
  assert.equal(savedDoc.id,doc.id)
  assert.equal((await get('documents')).documents.length,1)
  assert.deepEqual((await get('templates')).templates,[])
  const response=await fetch(`${origin}/api/documents/${doc.id}/file?revision=${savedDoc.revision}`)
  assert.equal(response.status,200)
  const bytes=Buffer.from(await response.arrayBuffer())
  const saved=readOoxmlDocument(bytes).paragraphs[0]
  assert.equal(saved.text,targetText)
  assert.equal(saved.font.size,12)
  assert.equal(saved.alignment,'Centered')
  assert.equal(requests.length,0)
  assert.equal(task.result.metrics.modelRequests,0)
  assert.equal(task.result.committedRevisions.length,1)
  const reopened=await get(`documents/${doc.id}/chat`)
  assert.equal(reopened.templateResult?.templateApplication?.sample,true)
  assert.equal(reopened.templateResult.currentRevision,savedDoc.revision)
  assert.ok(requests.every(body=>!body.includes(secret) && !body.includes('image_url') && !body.includes(Buffer.from(sampleFile).toString('base64'))))
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('.doc-topbar-right').getByRole('button',{name:'导出',exact:true}).click()])
  assert.deepEqual(await readFile(await download.path()),bytes)
  const mobile=await browser.newPage({viewport:{width:390,height:844}})
  await mobile.goto(origin)
  const boxes=await mobile.locator('.home-file-slot').evaluateAll(elements=>elements.map(el=>({x:el.getBoundingClientRect().x,y:el.getBoundingClientRect().y,width:el.getBoundingClientRect().width})))
  assert.ok(boxes.length===2 && boxes[1].y>boxes[0].y && Math.abs(boxes[1].x-boxes[0].x)<1)
  await checkSlotActions(mobile)
  const mobileLibraryButton=mobile.getByRole('button',{name:'从模板库选择',exact:true})
  await mobileLibraryButton.click()
  const mobileLibrary=mobile.getByRole('dialog',{name:'选择排版模板'})
  await mobileLibrary.waitFor()
  assert.ok(await mobileLibrary.evaluate(el=>{
    const box=el.getBoundingClientRect()
    return box.left>=0 && box.right<=window.innerWidth
  }))
  await mobileLibraryButton.click()
  await mobile.setViewportSize({width:320,height:844})
  const [narrowLeft,narrowRight]=await mobile.locator('.home-file-slot').evaluateAll(elements=>elements.map(el=>el.getBoundingClientRect().y))
  assert.ok(narrowRight>narrowLeft)
  await mobile.setViewportSize({width:390,height:844})
  const longName='合成文稿'.repeat(28)+'.docx'
  const mobileTarget=mobile.getByRole('group',{name:'待修改文档',exact:true})
  await choose(mobileTarget,longName,targetFile)
  const filename=mobileTarget.getByRole('button',{name:longName,exact:true})
  await filename.click()
  assert.equal(await filename.getAttribute('aria-expanded'),'true')
  assert.equal(await filename.evaluate(el=>getComputedStyle(el).whiteSpace),'normal')
  await filename.press('Enter')
  assert.equal(await filename.getAttribute('aria-expanded'),'false')
  assert.ok(await mobile.locator('.home-file-grid').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  const beforeOpen=requests.length
  const openMobile=mobile.getByRole('button',{name:'打开文档',exact:true})
  await openMobile.scrollIntoViewIfNeeded()
  assert.ok(await openMobile.evaluate(el=>el.getBoundingClientRect().bottom<=window.innerHeight))
  const mobileCreated=mobile.waitForResponse(response=>response.request().method()==='POST' && new URL(response.url()).pathname==='/api/documents')
  await openMobile.click()
  const mobileUpload=await mobileCreated
  assert.equal(mobileUpload.status(),201)
  const mobileDoc=await mobileUpload.json()
  await mobile.locator('.main-column .docx-page').getByText(targetText,{exact:true}).waitFor()
  assert.equal(requests.length,beforeOpen)
  const mobileList=await get('documents')
  assert.deepEqual(new Set(mobileList.documents.map(item=>item.id)),new Set([doc.id,mobileDoc.id]))
  const libraryResponse=await fetch(`${origin}/api/templates`,{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({name:'库内合成模板',rules:{body:{font:{size:16},paragraph:{alignment:'Right'}}}}),
  })
  assert.equal(libraryResponse.status,201)
  const library=await libraryResponse.json()
  await page.goto(origin)
  await choose(target,'库内模板待改稿.docx',targetFile)
  const selectLibrary=async()=>{
    await sample.getByRole('button',{name:'从模板库选择',exact:true}).click()
    await sample.getByRole('button',{name:/库内合成模板/}).click()
    await sample.locator('.home-file-name').filter({hasText:/^库内合成模板$/u}).waitFor()
    await sample.locator('.slot-template-paper .preview-sheet').waitFor()
    assert.equal(await sample.locator('.doc-thumbnail').count(),0)
  }
  await choose(sample,sampleName,sampleFile)
  await selectLibrary()
  assert.equal(await sample.getByText(sampleName,{exact:true}).count(),0)
  await choose(sample,sampleName,sampleFile)
  assert.equal(await sample.locator('.home-file-name').filter({hasText:/^库内合成模板$/u}).count(),0)
  await selectLibrary()
  const libraryChat=page.waitForRequest(req=>req.method()==='POST' && /\/api\/documents\/[^/]+\/chat$/u.test(req.url()))
  await startFormatting.click()
  const start=(await libraryChat).postDataJSON()
  assert.deepEqual(start.template,{id:library.id,version:library.version})
  assert.equal(start.sampleTemplate,undefined)
  await page.locator('.agent-end-badge').filter({hasText:/^模板已应用，已保存$/u}).waitFor()
  const {documents}=await get('documents')
  assert.equal(documents.length,3)
  const libraryDoc=documents.find(item=>item.name==='库内模板待改稿.docx')
  assert.equal(libraryDoc.revision,2)
  const libraryTask=await get(`documents/${libraryDoc.id}/task`)
  assert.equal(libraryTask.result.state,'complete')
  assert.equal(libraryTask.result.templateApplication.rulesVerified,true)
  const libraryFile=await fetch(`${origin}/api/documents/${libraryDoc.id}/file?revision=2`)
  assert.equal(libraryFile.status,200)
  const libraryParagraph=readOoxmlDocument(Buffer.from(await libraryFile.arrayBuffer())).paragraphs[0]
  assert.equal(libraryParagraph.text,targetText)
  assert.equal(libraryParagraph.font.size,16)
  assert.equal(libraryParagraph.alignment,'Right')
  assert.deepEqual((await get('templates')).templates,[library])

  const openBlank=page.getByRole('button',{name:'新建空白文稿',exact:true})
  const blankPage=page.locator('.main-column .docx-page').first()
  const back=page.getByRole('button',{name:'返回',exact:true})
  const countDocuments=async()=>(await get('documents')).documents.length
  await back.click()
  await openBlank.click()
  await blankPage.waitFor()
  assert.equal(await countDocuments(),3)
  await back.click()
  await openBlank.waitFor()
  assert.equal(await countDocuments(),3)

  await openBlank.click()
  await blankPage.click({position:{x:90,y:90}})
  const blankText='临时空白文稿保存测试'
  await page.keyboard.insertText(blankText)
  await blankPage.getByText(blankText,{exact:true}).waitFor()
  await page.getByText('请先保存文档。',{exact:true}).waitFor()
  await back.click()
  await page.getByRole('button',{name:'取消',exact:true}).click()
  const [blankDownload]=await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button',{name:'导出',exact:true}).click(),
  ])
  const exportedBlank=readOoxmlDocument(await readFile(await blankDownload.path()))
  assert.equal(exportedBlank.paragraphs[0].text,blankText)
  assert.equal(await countDocuments(),3)

  await page.keyboard.press('Control+s')
  await page.getByRole('button',{name:'已保存',exact:true}).waitFor()
  const savedBlank=(await get('documents')).documents.find(item=>item.name==='未命名文档.docx')
  assert.equal(await countDocuments(),4)
  assert.equal(savedBlank?.revision,1)
  const savedBlankResponse=await fetch(`${origin}/api/documents/${savedBlank.id}/file`)
  assert.equal(savedBlankResponse.status,200)
  assert.equal(readOoxmlDocument(Buffer.from(await savedBlankResponse.arrayBuffer())).paragraphs[0].text,blankText)
  await blankPage.getByText(blankText,{exact:true}).waitFor()
  const {linked,heading}=linkedDirectoryFixture('<w:pageBreakBefore/><w:outlineLvl w:val="0"/>')
  const directory=await refreshLinkedTocPages(documentFixture(linked+heading))
  const directoryName='目录实时页码.docx'
  const uploaded=await fetch(`${origin}/api/documents?name=${encodeURIComponent(directoryName)}`,{
    method:'POST',headers:{'content-type':type},body:Buffer.from(directory.bytes),
  })
  assert.equal(uploaded.status,201)
  const {id: directoryId} = await uploaded.json()
  await page.goto(origin)
  await page.locator(`.sidebar-doc-btn[title="${directoryName}"]`).click()
  const tocPage=page.locator('.docx-editor__scroll-container .docx-page[data-page-index="0"]')
  await tocPage.getByText(/第一章 绪论\s*2$/u).first().waitFor()
  assert.equal(await tocPage.getByText(/987/u).count(),0)
  const targetPage=page.locator('.docx-editor__scroll-container .docx-page[data-page-index="1"]')
  await targetPage.getByText('第一章 绪论',{exact:true}).first().waitFor()
  assert.equal((await get(`documents/${directoryId}`)).revision,1)
  const directoryTask = page.waitForResponse(response => response.url().endsWith('/task-directory-layout') && response.request().method() === 'PUT')
  await page.getByRole('textbox',{name:'输入排版要求',exact:true}).fill('重算目录页码')
  await page.getByRole('button',{name:'发送',exact:true}).click()
  assert.equal((await directoryTask).status(),202)
  await page.getByRole('button',{name:'暂停处理',exact:true}).waitFor({state:'hidden'})
  const directoryResult = (await get(`documents/${directoryId}/task`)).result
  assert.equal(directoryResult.state,'complete')
  assert.equal(directoryResult.currentRevision,2)

  // 多行公式的高度必须计入正文布局，等号位置以真实绘制坐标为准。
  const mathRun=text=>`<m:r><m:t>${text}</m:t></m:r>`
  const fraction=`<m:f><m:num>${mathRun('p')}</m:num><m:den>${mathRun('q')}</m:den></m:f>`
  const equationRows=['a','bb','ccc'].map((label,index)=>`<m:e>
    ${mathRun(label+'&amp;=')}${fraction}${mathRun('&amp;d&amp;='+index)}
  </m:e>`.replace(/>\s+</gu,'><')).join('')
  const nextParagraph='Text just after the equation.'
  const equationDoc=documentFixture(`<w:p><m:oMathPara xmlns:m="${M}"><m:oMath><m:eqArr>${equationRows}</m:eqArr></m:oMath></m:oMathPara></w:p>`
    +richParagraph(nextParagraph))
  const equationName='多行公式预览.docx'
  const formulaUpload=await fetch(`${origin}/api/documents?name=${encodeURIComponent(equationName)}`,{
    method:'POST',headers:{'content-type':type},body:Buffer.from(equationDoc),
  })
  assert.equal(formulaUpload.status,201)
  await page.goto(origin)
  await page.locator(`.sidebar-doc-btn[title="${equationName}"]`).click()
  const formula=tocPage.getByRole('math')
  await formula.waitFor()
  const following=tocPage.getByText(nextParagraph,{exact:true})
  await following.waitFor()
  const painted=await formula.evaluate(element=>{
    const bounds=element.getBoundingClientRect(), line=element.closest('.docx-line').getBoundingClientRect()
    const equals=[...element.querySelectorAll('.docx-equation-node')].filter(node=>node.textContent.startsWith('='))
    return { text:element.textContent, bottom:bounds.bottom, fitsLine:bounds.top>=line.top-1 && bounds.bottom<=line.bottom+1,
      equals:equals.map(node=>Math.round(node.getBoundingClientRect().left)) }
  })
  assert.equal(painted.text.includes('&'),false)
  assert.ok(painted.fitsLine)
  assert.deepEqual(painted.equals,[painted.equals[0],painted.equals[1],painted.equals[0],painted.equals[1],painted.equals[0],painted.equals[1]])
  assert.ok(painted.equals[1]>painted.equals[0])
  const followingTop=await following.evaluate(element=>element.closest('.docx-line').getBoundingClientRect().top)
  assert.ok(painted.bottom<=followingTop+1)
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({desktopSideBySide:true,mobileStack:true,narrowStack:true,longNameFits:true,filenameExpansion:true,promptGrows:true,isolatedFileErrors:true,singleFileNoModel:true,keyboardPicker:true,dropRoles:true,invalidSampleNoDraft:true,sameDraftRetry:true,noLibrarySave:true,sampleTextNotSent:true,bodySize:saved.font.size,alignment:saved.alignment,exportExact:true,linkedPageFieldMatchesLayout:true,nativeEquationArrayFits:true,templateSourcesExclusive:true,libraryTemplateApplied:{size:libraryParagraph.font.size,alignment:libraryParagraph.alignment}}))
} finally {
  await browser?.close()
  for(const server of [app,model])if(server?.listening){server.closeAllConnections();await new Promise(done=>server.close(done))}
  await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150})
}
