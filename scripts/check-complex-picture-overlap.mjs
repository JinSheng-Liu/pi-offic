// Offline synthetic geometry proof. This is kernel acceptance, not Agent acceptance.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {visualFixture} from '../test/helpers/visual-fixture.mjs'
import {canonical,digest,unpack,xml} from '../server/document/package.mjs'
import {WP} from '../server/document/objects/object-flow.mjs'

const root=await mkdtemp(join(process.env.QA_SCRATCH_DIR||tmpdir(),'complex-picture-'))
const assets=resolve(process.argv[2]||'dist')
Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:''})
const type='application/vnd.openxmlformats-officedocument.wordprocessingml.document'
let app,browser
try {
  const {createApiMiddleware}=await import('../server/api.mjs')
  app=createServer(createApiMiddleware({staticRoot:assets})).listen(0,'127.0.0.1')
  await once(app,'listening')
  const base=`http://127.0.0.1:${app.address().port}`
  const original=Buffer.from(visualFixture(8,[2,5],true))
  const uploaded=await fetch(base+'/api/documents?name=complex-picture.docx',{method:'POST',headers:{'content-type':type},body:original})
  assert.equal(uploaded.status,201)
  const {id}=await uploaded.json(),url=base+'/api/documents/'+id
  let bytes=original
  const {chromium}=await import(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core')
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true})
  const page=await browser.newPage({viewport:{width:1440,height:1240},serviceWorkers:'block'})
  await page.route('**/*',route=>{
    const target=route.request().url()
    if(target===base+'/__visual-document.docx')return route.fulfill({body:bytes,contentType:type})
    return target.startsWith(base+'/')?route.continue():route.abort()
  })
  const scan=async()=>{
    await page.goto(base+'/test/fixtures/browser-preview.html')
    await page.waitForFunction(()=>window.visualPagination?.()?.pages>0)
    const count=await page.evaluate(()=>window.visualPagination().pages),images=[],overlaps=[]
    for(let n=1;n<=count;n++){
      await page.waitForFunction(n=>window.revealVisualPage?.(n),n)
      const sheet=page.locator(`.docx-page[data-page-index="${n-1}"]`)
      await sheet.locator('.docx-page-content').waitFor()
      const result=await sheet.evaluate(async paper=>{
        await Promise.all([...paper.querySelectorAll('img')].map(img=>img.decode()))
        const pictures=[...paper.querySelectorAll('img')]
        const texts=[]
        const walker=document.createTreeWalker(paper.querySelector('.docx-page-content'),NodeFilter.SHOW_TEXT)
        while(walker.nextNode()){
          const node=walker.currentNode
          if(!node.textContent.trim()||!node.parentElement.closest('.docx-line'))continue
          const range=document.createRange();range.selectNodeContents(node)
          for(const rect of range.getClientRects())texts.push({rect,text:node.textContent.trim().slice(0,90)})
        }
        return pictures.map(img=>{
          const box=img.getBoundingClientRect()
          return {width:box.width,height:box.height,overlaps:texts.filter(({rect})=>
            Math.min(box.right,rect.right)-Math.max(box.left,rect.left)>2&&
            Math.min(box.bottom,rect.bottom)-Math.max(box.top,rect.top)>2).map(({text})=>text)}
        })
      })
      for(const image of result){images.push({page:n,width:image.width,height:image.height});if(image.overlaps.length)overlaps.push({page:n,text:image.overlaps})}
    }
    return {pages:count,images,overlaps}
  }
  const before=await scan()
  assert.equal(before.images.length,2)
  assert.equal(before.overlaps.length,2,JSON.stringify(before))
  let revision=1
  for(const [index,expectedName] of ['目标示意图','对照示意图'].entries()){
    const response=await fetch(url+'/format',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision,
      operations:[{scope:'floatingObjects',objectLayout:'topBottom',objectIndices:[index],expectedName}]})})
    assert.equal(response.status,200,await response.clone().text())
    revision=(await response.json()).document.revision
  }
  const download=await fetch(url+`/file?revision=${revision}`)
  assert.equal(download.status,200)
  bytes=Buffer.from(await download.arrayBuffer())
  assert.deepEqual(bytes,await readFile(join(root,id,'working.docx')))
  const after=await scan()
  assert.deepEqual(after.overlaps,[],JSON.stringify(after))
  assert.deepEqual(after.images.map(({width,height})=>({width,height})),before.images.map(({width,height})=>({width,height})))
  const a=unpack(original),b=unpack(bytes)
  assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort())
  for(const key of Object.keys(a))if(key!=='word/document.xml')assert.equal(digest(a[key]),digest(b[key]),key)
  const docs=[a,b].map(parts=>xml(parts['word/document.xml']))
  for(const [i,doc] of docs.entries())for(const anchor of doc.getElementsByTagNameNS(WP,'anchor')){
    const wrap=[...anchor.childNodes].filter(n=>n.namespaceURI===WP&&n.localName.startsWith('wrap'))
    assert.equal(wrap.length,1)
    assert.equal(wrap[0].localName,i?'wrapTopAndBottom':'wrapNone')
    anchor.removeChild(wrap[0])
  }
  assert.equal(canonical(docs[0].documentElement),canonical(docs[1].documentElement))
  const submit=(rv,name)=>fetch(url+'/format',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:rv,
    operations:[{scope:'floatingObjects',objectLayout:'topBottom',objectIndices:[0],expectedName:name}]})})
  const repeated=await submit(revision,'目标示意图')
  assert.equal(repeated.status,200)
  assert.equal((await repeated.json()).document.revision,revision)
  assert.equal((await submit(1,'目标示意图')).status,409)
  assert.equal((await submit(revision,'错误对象名')).status,422)
  assert.deepEqual(await readFile(join(root,id,'working.docx')),bytes)
  console.log(JSON.stringify({before,after,revision,wrapOnly:true,otherPartsUnchanged:true,exportExact:true,noReplay:true,rejectsStaleAndWrongTarget:true,agentAcceptance:false}))
} finally {
  await browser?.close()
  if(app?.listening){app.closeAllConnections();await new Promise(resolve=>app.close(resolve))}
  await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150})
}
