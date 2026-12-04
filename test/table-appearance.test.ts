import { declaredDocumentOperations, documentModelDelta } from './helpers/document-model-tools.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {zipSync} from 'fflate'
import {canonical,unpack,xml,W} from '../server/document/package.ts'
import {format,inspect} from '../server/engine.ts'
import {auditPlan} from '../server/document/tasks/plan-audit.ts'
import {applyThreeLineTableOOXML} from '../server/document/tables/native-table-borders.ts'
import {computeFullFormat} from '../server/document/tasks/full-format-batch.ts'
import {freezeFullFormat} from '../server/document/tasks/full-format.ts'
import {extractTemplateFromInspection} from '../server/document/templates/template-extract.ts'
import {applyLayoutTemplate} from '../server/document/templates/layout-template.ts'
import {tableAppearanceTargets,auditStructures} from '../server/document/tasks/structural-audit.ts'
import {taskIntent} from '../server/document/tasks/task-intent.ts'

test('explicit full-format intent can target tables alone', () => {
  const request = '只把第1张和第3张表的表头底纹设为 #FFE699。'
  assert.equal(taskIntent('请按全文排版任务执行。'+request).mode,'full')
  assert.equal(taskIntent(request).mode,'ordinary')
  assert.equal(taskIntent('请全文排版，把第3张表加上全网格。').mode,'full')
})
import {DocumentStore} from '../server/store.ts'
import {LayoutTemplateStore} from '../server/layout-templates.ts'
import {mergeExtractedRules} from '../src/lib/template-rule-merge.ts'
import {documentFixture,richParagraph,table} from './helpers/docx-fixture.ts'

const outer=['top','left','bottom','right']
const appearance={borders:Object.fromEntries([...outer,'insideH','insideV'].map(edge=>[edge,{style:'single',widthPt:outer.includes(edge)?2:0.5,color:'#000000'}])),headerFill:'#4472C4'}
const op=(tableIndex=0)=>({scope:'tableAppearance',tableIndex,appearance})
const grid=()=>table([['表头甲','表头乙'],['数据甲','数据乙']])
const get=(node,name)=>Array.from(node.getElementsByTagNameNS(W,name))
const attr=(node,key)=>node.getAttributeNS(W,key)
const parts=bytes=>unpack(bytes)
const main=bytes=>xml(parts(bytes)['word/document.xml'])
const patch=(bytes,fn)=>{const p=parts(bytes);p['word/document.xml']=new TextEncoder().encode(fn(new TextDecoder().decode(p['word/document.xml'])));return zipSync(p)}
function checkGrid(tbl){
  const [borders]=get(tbl,'tblBorders')
  for(const edge of [...outer,'insideH','insideV']){
    const [line]=get(borders,edge)
    assert.equal(attr(line,'val'),'single')
    assert.equal(attr(line,'sz'),outer.includes(edge)?'16':'4')
  }
  const [header]=get(tbl,'tr')
  assert.ok(get(header,'tc').length>0)
  for(const cell of get(header,'tc'))assert.equal(attr(get(cell,'shd')[0],'fill'),'4472C4')
}

test('table index from inspection targets the same table; legacy overrides and merged cells survive only where authorized',async()=>{
  const nested=table([['嵌套一'],['嵌套二']])
  const parent=grid().replace('</w:tc>',nested+'<w:p/></w:tc>')
  const target=grid().replace(/<w:tr>.*?<\/w:tr>/u,
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并表头</w:t></w:r></w:p></w:tc></w:tr>')
  const original=documentFixture(parent+target+table([['第三张'],['保留']]))
  const source=applyThreeLineTableOOXML(original,2)
  const before=get(main(source),'tbl')
  assert.equal(get(before[2],'tblBorders').length,1)
  assert.equal(get(before[3],'tblBorders').length,0)
  assert.match((await inspect(source)).tables[2].text,/数据乙/u)
  const output=await format(source,[op(2)])
  const after=get(main(output.bytes),'tbl')
  checkGrid(after[2]);assert.equal(get(after[2],'bottom').length,1)
  assert.equal(attr(get(after[2],'gridSpan')[0],'val'),'2')
  assert.equal(after[2].textContent,before[2].textContent)
  for(const index of [0,1,3])assert.equal(canonical(after[index]),canonical(before[index]))
  for(const [name,bytes] of Object.entries(parts(source)))if(name!=='word/document.xml')assert.deepEqual(parts(output.bytes)[name],bytes)
  assert.equal((await format(output.bytes,[op(2)])).hasChanges,false)
  const audit=await auditPlan(output.bytes,[{label:'边框和底纹',operations:[op(2)]}])
  assert.equal(audit.planTargetsVerified,true);assert.equal(audit.verifiedTargets.length,7)
  const changed=patch(output.bytes,text=>text.replace('w:fill="4472C4"','w:fill="FF0000"'))
  assert.deepEqual((await auditPlan(changed,[{label:'底纹回读',operations:[op(2)]}])).failedTargets,['table:2.headerFill'])
})

test('explicit borders override ordinary table style without editing the shared definition',async()=>{
  const styled=grid().replace('<w:tblPr>','<w:tblPr><w:tblStyle w:val="AuditGrid"/>')
  const p=parts(documentFixture(styled))
  const styles=new TextDecoder().decode(p['word/styles.xml'])
  p['word/styles.xml']=new TextEncoder().encode(styles.replace('</w:styles>','<w:style w:type="table" w:styleId="AuditGrid"><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="000000"/></w:tblBorders></w:tblPr></w:style></w:styles>'))
  const source=zipSync(p)
  const extracted=extractTemplateFromInspection(await inspect(source),'继承表格.docx',source)
  assert.ok(extracted.issues.some(item=>JSON.stringify(item).includes('表格边框')))
  const result=await format(source,[op()])
  checkGrid(get(main(result.bytes),'tbl')[0])
  assert.deepEqual(parts(result.bytes)['word/styles.xml'],p['word/styles.xml'])
  assert.equal(attr(get(main(result.bytes),'tblStyle')[0],'val'),'AuditGrid')
})

test('header fill does not cross a vertical merge that continues into data rows',async()=>{
  const rows=grid().replace('</w:tcPr>','<w:vMerge w:val="restart"/></w:tcPr>')
    .replace(/(<w:tr>[^]*?<\/w:tr><w:tr>[^]*?)<\/w:tcPr>/u,'$1<w:vMerge/></w:tcPr>')
  const source=documentFixture(rows)
  const operation={scope:'tableAppearance',tableIndex:0,appearance:{headerFill:'#4472C4'}}
  await assert.rejects(format(source,[operation]),/纵向合并跨过表头边界/u)
  const result=await format(source,[{...operation,appearance:{...operation.appearance,headerRows:2}}])
  assert.equal(get(main(result.bytes),'vMerge').length,2)
  assert.equal(get(main(result.bytes),'shd').length,4)

  const fullCell = { ...operation, appearance: { ...operation.appearance, includeMergedHeaderCells: true } }
  const merged = await format(source, [fullCell])
  const [, dataRow] = get(main(merged.bytes), 'tr')
  const [continuation, ordinaryCell] = get(dataRow, 'tc')
  assert.equal(attr(get(continuation,'shd')[0],'fill'),'4472C4')
  assert.equal(get(ordinaryCell,'shd').length,0)
  assert.equal(get(main(merged.bytes),'vMerge').length,2)
  const steps = [{ label: '完整合并单元格底纹', operations: [fullCell] }]
  assert.equal((await auditPlan(merged.bytes,steps)).planTargetsVerified,true)
  const broken = patch(merged.bytes,text=>text.replace(/(<w:vMerge\/>[^]*?w:fill=")4472C4/u,'$1FF0000'))
  assert.deepEqual((await auditPlan(broken,steps)).failedTargets,['table:0.headerFill'])
  const targets = await tableAppearanceTargets(source,'表头底纹设为 #4472C4，包含跨行合并单元格。')
  assert.equal((await auditStructures(merged.bytes,targets))[0].passed,true)
  assert.equal((await auditStructures(broken,targets))[0].passed,false)
  assert.equal((await format(merged.bytes,[fullCell])).hasChanges,false)
})

test('a template finishes independent tables when one header crosses a vertical merge', async t => {
  const merged = grid().replace('</w:tcPr>', '<w:vMerge w:val="restart"/></w:tcPr>')
    .replace(/(<w:tr>[^]*?<\/w:tr><w:tr>[^]*?)<\/w:tcPr>/u, '$1<w:vMerge/></w:tcPr>')
  const source = documentFixture(grid() + merged + grid())
  const root = await mkdtemp(join(tmpdir(), 'table-template-partial-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }))
  const store = new DocumentStore(root)
  const doc = await store.create('测试.docx', source)
  const template = { name: '表头底纹', rules: { tableLayout: { appearance: { headerFill: '#4472C4' } } } }
  const options = { store, id: doc.id, args: { scope: { kind: 'document' } }, persist: async () => {} }
  const apply = revision => applyLayoutTemplate({ ...options, revision, application: { template, skip: [] } })
  const result = await apply(1)
  const report = result.results.find(rule => rule.id === 'tableLayout')
  assert.equal(report.state, 'needsDecision')
  assert.equal(report.total, 3)
  assert.equal(report.verified, 2)
  assert.match(report.reason, /第 2 张表格.*纵向合并/u)
  const saved = get(main(await store.bytes(doc.id)), 'tbl')
  assert.equal(canonical(saved[1]), canonical(get(main(source), 'tbl')[1]))
  for (const index of [0, 2]) assert.equal(attr(get(saved[index], 'shd')[0], 'fill'), '4472C4')
  assert.equal((await apply(result.revision)).revision, result.revision)
})

test('full format composes table typography and appearance in one verified candidate',async()=>{
  const bytes=documentFixture(richParagraph('第一章 示例','<w:outlineLvl w:val="0"/>')+grid())
  const rules=[{role:'tableText',font:{name:'宋体',size:10.5},paragraph:{alignment:'Centered'}}]
  const manifest=freezeFullFormat(bytes,await inspect(bytes),rules,1,{atomic:true,structure:{tables:[{tableIndex:0,appearance}]}})
  const result=await computeFullFormat(bytes,manifest)
  assert.equal(result.verification.coveragePassed,true)
  assert.equal(result.verification.structures[0].verifiedTargets.length,7)
  assert.equal(result.verification.groups[0].passed,4)
  checkGrid(get(main(result.bytes),'tbl')[0])
})

test('sample extraction and template application round trip grid and header fill; mixed appearances are disclosed',async t=>{
  const source=documentFixture(grid()), sample=(await format(source,[op()])).bytes
  const extracted=extractTemplateFromInspection(await inspect(sample),'样板.docx',sample)
  assert.deepEqual(extracted.rules.tableLayout.appearance,appearance)
  const mixed=documentFixture(grid()+grid().replace('</w:tblPr>','<w:tblBorders><w:top w:val="single" w:sz="8" w:color="000000"/></w:tblBorders></w:tblPr>'))
  assert.ok(extractTemplateFromInspection(await inspect(mixed),'样板.docx',mixed).issues.some(item=>JSON.stringify(item).includes('表格边框')))
  const existing={tableLayout:{threeLine:true,fitWidth:true,appearance:{headerFill:'#FFFFFF'}}}
  const merged=mergeExtractedRules(existing,{tableLayout:extracted.rules.tableLayout})
  assert.deepEqual(merged.tableLayout,{fitWidth:true,appearance})
  const root=await mkdtemp(join(tmpdir(),'table-template-'));t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}))
  const store=new DocumentStore(join(root,'documents')), templates=new LayoutTemplateStore(join(root,'templates'))
  const template=await templates.save({name:'网格样板',rules:{tableLayout:extracted.rules.tableLayout}})
  const doc=await store.create('测试.docx',source)
  const result=await applyLayoutTemplate({store,id:doc.id,revision:1,args:{scope:{kind:'document'}},application:{template,skip:[]},persist:async()=>{}})
  assert.equal(result.results[0].state,'addressed')
  checkGrid(get(main(await store.bytes(doc.id)),'tbl')[0])
})

test('explicit requirements cannot pass on a different table or a merely approximate blue',async()=>{
  const source=documentFixture(grid()+table([['另一表头','数值'],['内容','数据']]))
  const prompt='把第2张表格改成全网格，外框加粗到2磅，表头加蓝底 #4472C4。'
  const targets=await tableAppearanceTargets(source,prompt)
  assert.equal(targets.length,3)
  const wrong=(await format(source,[op()])).bytes
  assert.ok((await auditStructures(wrong,targets)).every(x=>!x.passed))
  const right=(await format(source,[op(1)])).bytes
  assert.ok((await auditStructures(right,targets)).every(x=>x.passed))
  const shade=patch(right,text=>text.replaceAll('w:fill="4472C4"','w:fill="4472C5"'))
  assert.deepEqual((await auditStructures(shade,targets)).map(x=>x.passed),[true,true,false])
  assert.ok((await auditStructures(right,await tableAppearanceTargets(source,'表头加蓝底')))[0].needsDecision)
  assert.deepEqual(await tableAppearanceTargets(source,'检查原有边框，不要把表格改成全网格。'),[])
})

test('HTTP format saves an exact target, rejects stale revisions, and is idempotent',async t=>{
  const root=await mkdtemp(join(tmpdir(),'table-http-'))
  process.env.DOCX_DATA_DIR=root
  const {createApiMiddleware}=await import('../server/api.ts?tableAppearance')
  const server=createServer(createApiMiddleware()).listen(0,'127.0.0.1');await once(server,'listening')
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100})})
  const base=`http://127.0.0.1:${server.address().port}/api/documents`
  const response=await fetch(base+'?name=table.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:documentFixture(grid())})
  assert.equal(response.status,201)
  const url=base+'/'+(await response.json()).id
  const write=revision=>fetch(url+'/format',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision,operations:[op()]})})
  const saved=await write(1);assert.equal(saved.status,200);assert.equal((await saved.json()).document.revision,2)
  assert.equal((await write(1)).status,409)
  const repeated=await write(2);assert.equal(repeated.status,200);assert.equal((await repeated.json()).document.revision,2)
  checkGrid(get(main(Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer()))),'tbl')[0])
})

test('Pi can format table appearance in either mode and cannot complete with an omitted requirement', {timeout:25000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'table-pi-'))
  const listen=async server=>{
    server.listen(0,'127.0.0.1');await once(server,'listening')
    return `http://127.0.0.1:${server.address().port}`
  }
  let app, fullMode, omitFill, callCount=0, modelError
  const model=createServer(async(req,res)=>{
    try {
      const chunks=[];for await(const chunk of req)chunks.push(chunk)
      const data=JSON.parse(Buffer.concat(chunks))
      const name=fullMode?'apply_full_format':'apply_formatting'
      const declaredName=fullMode?'apply_template':'format_content'
      const tool=declaredDocumentOperations(data.tools).find(entry=>entry.name===declaredName)
      const schema=(tool?.parameters as any)?.properties
      assert.ok(fullMode ? schema?.structure.properties.tables : schema?.operations.items.anyOf.some((variant: any)=>variant.properties?.scope?.const==='tableAppearance'))
      let delta={role:'assistant',content:'本次排版已保存。'}, finish='stop'
      if(callCount++===0){
        const selected={...appearance}
        if(omitFill)delete selected.headerFill
        const args=fullMode ? {revision:1,rules:[{role:'heading1',paragraph:{alignment:'Centered'}}],structure:{tables:[{tableIndex:0,appearance:selected}]},skipUncertain:true}
          : {revision:1,operations:[{...op(),appearance:selected}]}
        delta=documentModelDelta({role:'assistant',tool_calls:[{index:0,id:'table-write',type:'function',function:{name,arguments:JSON.stringify(args)}}]})
        finish='tool_calls'
      }
      res.writeHead(200,{'content-type':'text/event-stream'})
      for(const [chunk,reason] of [[delta,null],[{},finish]])res.write(`data: ${JSON.stringify({id:'table-test',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta:chunk,finish_reason:reason}]})}\n\n`)
      res.end('data: [DONE]\n\n')
    } catch(error){modelError=error;res.writeHead(400);res.end()}
  })
  t.after(async()=>{
    for(const server of [app,model])if(server?.listening){server.closeAllConnections();await new Promise(r=>server.close(r))}
    await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})
  })
  Object.assign(process.env,{DOCX_DATA_DIR:root,MODEL_API_KEY:'test-local',MODEL_BASE_URL:(await listen(model))+'/v1'})
  const {createApiMiddleware}=await import('../server/api.ts?tableAppearancePi')
  app=createServer(createApiMiddleware())
  const base=(await listen(app))+'/api/documents'
  for(const scenario of [{full:false,omit:false},{full:true,omit:false},{full:true,omit:true}]){
    fullMode=scenario.full; omitFill=scenario.omit
    callCount=0
    const source=documentFixture(richParagraph('示例标题','<w:outlineLvl w:val="0"/>')+grid())
    const upload=await fetch(base+'?name=table-format.docx',{method:'POST',headers:{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document'},body:source})
    assert.equal(upload.status,201)
    const url=base+'/'+(await upload.json()).id
    const message=(fullMode?'请全文排版：标题居中。':'')+'把表格改成全网格，外框加粗到2磅，表头加蓝底 #4472C4。'
    const response=await fetch(url+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:1,message})})
    assert.equal(response.status,200)
    const stream=await response.text()
    if(modelError)throw modelError
    const {result}=await fetch(url+'/task').then(r=>r.json())
    assert.match(stream,new RegExp(`event: done\\ndata: .*${omitFill?'partial':'complete'}`))
    assert.equal(result.committedRevisions.length,1)
    assert.deepEqual(result.structuralAudit.map(item=>item.passed),[true,true,!omitFill])
    const tbl=get(main(Buffer.from(await fetch(url+'/file').then(r=>r.arrayBuffer()))),'tbl')[0]
    if(omitFill)assert.equal(get(tbl,'shd').length,0)
    else checkGrid(tbl)
  }
})
