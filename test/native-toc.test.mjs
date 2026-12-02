import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {prepareNativeToc,writeNativeToc,validateNativeToc} from '../server/document/directory/native-toc.mjs'
import {validateTocCacheSource,writeVerifiedTocCache} from '../server/document/directory/toc-cache.mjs'
import {prepareDirectoryExport,writeDirectoryExport} from '../server/document/directory/directory-export.mjs'
import {bindCaptionListPages} from '../server/document/objects/caption-list-pages.mjs'
import {applyThreeLineTableOOXML,validateThreeLineTable} from '../server/document/tables/native-table-borders.mjs'
import {documentFixture,richParagraph,table} from './helpers/docx-fixture.mjs'
import {format,inspect} from '../server/engine.mjs'
import {canonical,digest,unpack,W,xml} from '../server/document/package.mjs'
import {zipSync} from 'fflate'

test('server creates a native directory without fabricating page numbers', async()=>{
 const source = documentFixture(richParagraph('第一章', '<w:outlineLvl w:val="0"/>') + richParagraph('保留正文'))
 const prepared = await prepareNativeToc(source, {mode:'insert',paragraphIndex:0})
 const output = writeNativeToc(prepared)
 const verified=validateNativeToc(prepared.bytes, output, prepared.headings)
 assert.equal(verified.status, 'passed')
 assert.deepEqual(verified.directory,{nativeField:true,resolvedLinks:1,pageFields:1,cachedPageNumbers:0,cacheStatus:'pending-update',previewDisplay:'not-checked',pageAccuracy:'not-verified'})
 const data = await inspect(output)
 assert.equal(data.tocs.length, 1)
 assert.deepEqual(data.paragraphs.map(p => p.text), ['第一章\t','第一章','保留正文'])
 const refreshed = await prepareNativeToc(output, {mode:'refresh',levels:2})
 assert.equal(validateNativeToc(refreshed.bytes, writeNativeToc(refreshed), refreshed.headings, 2).status, 'passed')
})

test('verified directory values fill empty caches without rewriting the rest of the package', async () => {
  const source = documentFixture(richParagraph('第一章','<w:outlineLvl w:val="0"/>') + richParagraph('保留正文'))
  const draft = writeNativeToc(await prepareNativeToc(source,{mode:'insert',paragraphIndex:0}))
  const parts = unpack(draft)
  const main = 'word/document.xml'
  const anchor = xml(parts[main]).getElementsByTagNameNS(W,'hyperlink')[0].getAttributeNS(W,'anchor')
  const evidence = {sourceHash:digest(draft),labels:{[anchor]:'iv'}}
  const result = writeVerifiedTocCache(draft,evidence)
  assert.equal(result.checked,1)
  assert.equal(result.changed,1)
  const output = unpack(result.bytes)
  for (const name of Object.keys(parts)) if (name!==main) assert.deepEqual(output[name],parts[name])
  const updated = xml(output[main])
  const link = updated.getElementsByTagNameNS(W,'hyperlink')[0]
  assert.equal([...link.getElementsByTagNameNS(W,'t')].map(node=>node.textContent).join(''),'第一章iv')
  assert.equal(writeVerifiedTocCache(result.bytes,{...evidence,sourceHash:digest(result.bytes)}).changed,0)
  assert.throws(()=>writeVerifiedTocCache(result.bytes,evidence),/摘要不一致/u)
  assert.throws(()=>writeVerifiedTocCache(draft,{...evidence,labels:{}}),/证据须覆盖/u)
  assert.throws(()=>writeVerifiedTocCache(draft,{...evidence,labels:{[anchor]:'未知'}}),/有效的页码/u)
})

test('original TOC rows with PAGEREF and no explicit hyperlink can be recalculated', async () => {
  const source = documentFixture(richParagraph('第一章','<w:outlineLvl w:val="0"/>') + richParagraph('正文'))
  const draft = writeNativeToc(await prepareNativeToc(source, {mode:'insert',paragraphIndex:0}))
  const parts = unpack(draft)
  const main = 'word/document.xml'
  const markup = new TextDecoder().decode(parts[main])
  const withoutLink = markup.replace(/<w:hyperlink\b[^>]*>|<\/w:hyperlink>/gu, '')
  assert.notEqual(withoutLink, markup)
  const bytes = zipSync({...parts, [main]:new TextEncoder().encode(withoutLink)})
  const plan = validateTocCacheSource(bytes)
  assert.equal(plan.kind, 'native')
  assert.equal(plan.anchors.length, 1)
  const result = writeVerifiedTocCache(bytes, {sourceHash:digest(bytes),labels:{[plan.anchors[0]]:'3'}})
  assert.equal(result.changed, 1)
  const withoutTarget = zipSync({...parts,[main]:new TextEncoder().encode(
    withoutLink.replace(/<w:bookmarkStart\b[^>]*\/>/gu, ''))})
  assert.throws(() => validateTocCacheSource(withoutTarget), /目标书签/u)
})

test('refreshing an unchanged native TOC returns the current revision without a commit', async()=>{
 const {executeNativeToc}=await import('../server/document/structure-operations.mjs')
 const source=documentFixture(richParagraph('第一章', '<w:outlineLvl w:val="0"/>')+richParagraph('正文'))
 let bytes=writeNativeToc(await prepareNativeToc(source,{mode:'insert',paragraphIndex:0})),revision=1
 const store={exclusive:(_id,_rev,run)=>run({}),assertWritable(){},bytes:()=>bytes,taskContext:{getStore(){}},
   commit(_meta,output){bytes=output;return {revision:++revision}}}
 // One refresh may normalize a newly inserted field. The next must not save again.
 await executeNativeToc(store,'fixture',{revision,mode:'refresh'})
 const current=revision
 const receipt=await executeNativeToc(store,'fixture',{revision:current,mode:'refresh'})
 assert.equal(receipt.writeOutcome,'unchanged')
 assert.equal(receipt.revision,current)
 assert.equal(revision,current)
})

test('directory and figure list caches use the same hash-bound pagination evidence', async () => {
  const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')
  const list = '<w:sdt><w:sdtContent><w:p><w:r><w:t>图 1-1：结构</w:t></w:r>' +
    '<w:r><w:tab/></w:r><w:r><w:t>19</w:t></w:r></w:p></w:sdtContent></w:sdt>'
  const source = documentFixture(richParagraph('目录') + heading('插图') + list +
    heading('第一章 绪论') + richParagraph('图 1-1：结构'))
  const bound = await bindCaptionListPages(source)
  const draft = writeNativeToc(await prepareNativeToc(bound.bytes, {mode:'insert',paragraphIndex:1}))
  const part = 'word/document.xml'
  const parts = unpack(draft)
  const doc = xml(parts[part])
  const bookmarks = Array.from(doc.getElementsByTagNameNS(W,'bookmarkStart'), node => node.getAttributeNS(W,'name'))
  const directoryAnchors = Array.from(doc.getElementsByTagNameNS(W,'hyperlink'), node => node.getAttributeNS(W,'anchor'))
  const captionAnchors = bookmarks.filter(name => name.startsWith('PiCaptionPage'))
  assert.equal(captionAnchors.length, 1)
  const labels = Object.fromEntries([...directoryAnchors, ...captionAnchors].map((name,index) => [name, String(index+2)]))
  const evidence = {sourceHash:digest(draft), labels}
  const result = writeVerifiedTocCache(draft, evidence, captionAnchors)
  assert.equal(result.checked, directoryAnchors.length + 1)
  assert.equal(result.captionListChecked, 1)
  assert.doesNotMatch(Buffer.from(unpack(result.bytes)[part]).toString(), />19<\/w:t>/u)
  assert.throws(() => writeVerifiedTocCache(draft,{...evidence,labels:{...labels,[captionAnchors[0]]:undefined}},captionAnchors),/证据须覆盖/u)
  assert.equal(writeVerifiedTocCache(result.bytes,{...evidence,sourceHash:digest(result.bytes)},captionAnchors).changed,0)
})

test('verified figure list pages can be saved when the main directory is unresolved', async () => {
  const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')
  const list = '<w:sdt><w:sdtContent><w:p><w:r><w:t>图 1-1：结构</w:t></w:r>' +
    '<w:r><w:tab/></w:r><w:r><w:t>19</w:t></w:r></w:p></w:sdtContent></w:sdt>'
  const source = documentFixture(richParagraph('目录') + richParagraph('第一章  1') + heading('插图') + list +
    heading('第一章 绪论') + richParagraph('图 1-1：结构'))
  const {bytes, anchors} = await bindCaptionListPages(source)
  assert.equal(anchors.length, 1)
  assert.throws(() => validateTocCacheSource(bytes,{optional:true}), /目录/u)

  const evidence = {sourceHash:digest(bytes),labels:{[anchors[0]]:'3'}}
  const result = writeVerifiedTocCache(bytes,evidence,anchors,{skipDirectory:true})
  assert.equal(result.checked,1)
  assert.equal(result.captionListChecked,1)
  assert.equal(result.changed,1)
  const main = 'word/document.xml'
  const parts = unpack(bytes)
  const updated = unpack(result.bytes)
  for (const name of Object.keys(parts)) if (name !== main) assert.deepEqual(updated[name],parts[name])
  const restored = xml(updated[main])
  const page = [...restored.getElementsByTagNameNS(W,'t')].find(node => node.textContent === '3')
  assert.ok(page)
  page.textContent = '19'
  assert.equal(canonical(restored.documentElement),canonical(xml(parts[main]).documentElement))
  assert.throws(() => validateTocCacheSource(result.bytes,{optional:true}), /目录/u)
  assert.throws(() => writeVerifiedTocCache(bytes,{...evidence,labels:{...evidence.labels,other:'4'}},anchors,
    {skipDirectory:true}), /证据须覆盖/u)
})

test('verified export allows an absent directory and keeps a static directory pending', () => {
  const source = documentFixture(richParagraph('合同正文'))
  const options = {optional:true}
  assert.deepEqual(validateTocCacheSource(source,options), {kind:'none',anchors:[]})
  const result = writeVerifiedTocCache(source,{sourceHash:digest(source),labels:{}},[],options)
  assert.equal(result.bytes,source)
  assert.equal(result.checked,0)
  const withStaticDirectory = documentFixture(richParagraph('目录') + richParagraph('第一章  1'))
  assert.throws(() => validateTocCacheSource(withStaticDirectory,options), /目录/u)
})

test('ordinary report headings do not request caption list processing during finalization', async () => {
  const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')
  const source = documentFixture(heading('目录') + heading('表格') + richParagraph('数据统计说明'))
  const prepared = await bindCaptionListPages(source, undefined, {optional:true})
  assert.deepEqual(prepared.anchors, [])
  assert.equal(prepared.bytes, source)
})

test('export can prepare missing title and caption page fields against the same saved revision', async () => {
  const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')
  const empty = '<w:sdt><w:sdtContent><w:p><w:r><w:instrText> TOC \\o "1-1" </w:instrText></w:r></w:p></w:sdtContent></w:sdt>'
  const figures = '<w:sdt><w:sdtContent><w:p><w:r><w:t>图 1-1：结构</w:t></w:r>' +
    '<w:r><w:tab/></w:r><w:r><w:t>19</w:t></w:r></w:p></w:sdtContent></w:sdt>'
  const source = documentFixture(richParagraph('目录') + empty + heading('插图') + figures +
    heading('第一章 绪论') + richParagraph('图 1-1：结构'))
  const plan = await prepareDirectoryExport(source, true)
  assert.equal(plan.kind, 'native')
  assert.equal(plan.prepared, true)
  assert.equal(plan.captionAnchors.length, 1)
  const labels = Object.fromEntries([...plan.anchors, ...plan.captionAnchors].map(name=>[name,'4']))
  const result = await writeDirectoryExport(source, { sourceHash:plan.sourceHash, labels })
  assert.equal(result.checked, plan.anchors.length + 1)
  assert.equal(result.captionListChecked, 1)
  assert.ok(!Buffer.from(unpack(source)['word/document.xml']).toString().includes('PAGEREF'))
  await assert.rejects(writeDirectoryExport(result.bytes, {sourceHash:plan.sourceHash, labels}), /摘要不一致/u)
  const captionField = documentFixture(empty.replace('\\o "1-1"', '\\c "Figure"') + heading('第一章 绪论'))
  const preserved = await prepareDirectoryExport(captionField, true)
  assert.equal(preserved.kind, 'none')
  assert.match(preserved.captionReason, /原生图表清单/u)
  assert.equal(preserved.bytes, captionField)
})

test('a native figure list and table list can coexist with the main directory', async () => {
  const heading = richParagraph('Chapter One','<w:outlineLvl w:val="0"/>')
  const source = documentFixture(heading + richParagraph('Main text'))
  const native = writeNativeToc(await prepareNativeToc(source, {mode:'insert', paragraphIndex:0}))
  const parts = unpack(native), main = 'word/document.xml'
  const fields = ['Figure','Table'].map((type, index) => {
    const bookmark = '_TocCaption' + index
    return '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\c "' + type + '" </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>' + type + ' 1</w:t></w:r><w:r><w:tab/></w:r>' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGEREF ' + bookmark + ' \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>5</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:bookmarkStart w:id="' + (100+index) + '" w:name="' + bookmark +
      '"/><w:r><w:t>' + type + ' 1</w:t></w:r><w:bookmarkEnd w:id="' + (100+index) + '"/></w:p>'
  })
  const markup = Buffer.from(parts[main]).toString().replace('</w:body>', fields.join('') + '</w:body>')
  const bytes = zipSync({ ...parts, [main]:Buffer.from(markup) })
  const plan = await prepareDirectoryExport(bytes, true)
  assert.equal(plan.anchors.length, 1)
  assert.deepEqual(plan.captionAnchors, ['_TocCaption0','_TocCaption1'])
  const labels = Object.fromEntries([...plan.anchors,...plan.captionAnchors].map(name => [name,'9']))
  const result = await writeDirectoryExport(bytes, {sourceHash:plan.sourceHash,labels}, plan)
  assert.equal(result.checked, 3)
  assert.equal(result.captionListChecked, 2)
})
test('manual TOC replacement removes only matching contiguous entries',async()=>{
 const bytes=documentFixture(richParagraph('目录')+richParagraph('1. 章节甲')+richParagraph('2. 章节乙')+richParagraph('一、章节甲','<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/>')+richParagraph('保留正文')+richParagraph('二、章节乙','<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/>'))
 const prepared=await prepareNativeToc(bytes,{mode:'replace',indices:[1,2]})
 assert.deepEqual((await inspect(prepared.bytes)).paragraphs.map(p=>p.text),['目录','一、章节甲','保留正文','二、章节乙'])
 await assert.rejects(prepareNativeToc(bytes,{mode:'replace',indices:[3,4]}),/对应/)
 assert.throws(()=>validateNativeToc(prepared.bytes,prepared.bytes),/无效/)
})

test('refreshing a linked WPS directory upgrades page fields without rebuilding rows', async()=>{
 const {executeNativeToc}=await import('../server/document/structure-operations.mjs')
 const {structuralTargets,auditStructures}=await import('../server/document/tasks/structural-audit.mjs')
 const {computeFullFormat,preflightFullStructure}=await import('../server/document/tasks/full-format-batch.mjs')
 const {freezeFullFormat}=await import('../server/document/tasks/full-format.mjs')
 const {applyTemplateStructure}=await import('../server/document/templates/layout-template-structure.mjs')
 const heading=richParagraph('第一章 绪论','<w:outlineLvl w:val="0"/>').replace('<w:r>','<w:bookmarkStart w:id="12" w:name="_Toc12_WPSOffice_Level1"/><w:r>').replace('</w:p>','<w:bookmarkEnd w:id="12"/></w:p>')
 const linked='<w:sdt><w:sdtPr/><w:sdtContent>'+richParagraph('目录')+
   '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK \\l _Toc12_WPSOffice_Level1</w:instrText></w:r>'+
   '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:sdt><w:sdtContent><w:r><w:t>第一章 绪论</w:t></w:r></w:sdtContent></w:sdt>'+
   '<w:r><w:tab/></w:r><w:bookmarkStart w:id="13" w:name="_Toc12_WPSOffice_Level1Page"/><w:r><w:t>987</w:t></w:r><w:bookmarkEnd w:id="13"/><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>'
 const invalid=[linked.replace('第一章 绪论','第二章 方法'),linked.replace(/987/u,'正文')]
 for(const [input,target,levels] of [[linked,heading,1],...invalid.map(text=>[text,heading,1]),
   [linked,heading.replace('<w:bookmarkEnd w:id="12"/>',''),1],[linked,heading,3]]){
   let bytes=documentFixture(input+target),revision=1
   const store={exclusive:(_id,_rev,run)=>run({}),withStep:(_label,run)=>run(),assertWritable(){},bytes:()=>bytes,taskContext:{getStore(){}},commit(_meta,output){bytes=output;return {revision:++revision}}}
   const run=()=>executeNativeToc(store,'fixture',{revision,mode:'refresh',levels})
   if(input!==linked||target!==heading||levels!==1){await assert.rejects(run(),/目录/u);assert.equal(revision,1);continue}
   const source=bytes
   const anchor = '_Toc12_WPSOffice_Level1'
   const cache = writeVerifiedTocCache(source, {sourceHash:digest(source),labels:{[anchor]:'7'}})
   assert.equal(cache.checked,1)
   assert.equal(cache.changed,1)
   const cacheParts = unpack(cache.bytes)
   const cacheMain = new TextDecoder().decode(cacheParts['word/document.xml'])
   assert.match(cacheMain,/HYPERLINK \\l _Toc12_WPSOffice_Level1/u)
   assert.match(cacheMain,/>7<\/w:t>/u)
   for (const [name, part] of Object.entries(unpack(source))) {
     if (name !== 'word/document.xml') assert.deepEqual(cacheParts[name], part)
   }
   assert.equal(writeVerifiedTocCache(cache.bytes, {sourceHash:digest(cache.bytes),labels:{[anchor]:'7'}}).changed,0)
   const refresh=await structuralTargets(source,'请刷新现有目录。')
   const generate=await structuralTargets(source,'请生成原生目录。')
   assert.equal((await auditStructures(source,refresh))[0].passed,false)
   const receipt=await run()
   assert.equal(receipt.nativeToc,false)
   assert.equal(receipt.directory.pageFields,1)
   assert.equal(receipt.pageNumbersUpdated,false)
   const main=Buffer.from(unpack(bytes)['word/document.xml']).toString()
   assert.match(main,/PAGEREF _Toc12_WPSOffice_Level1/u)
   assert.match(main,/>987</u)
   assert.equal((await auditStructures(bytes,refresh))[0].passed,true)
   assert.equal((await auditStructures(bytes,generate))[0].passed,false)
   const structure={tocLevels:1}
   const manifest=freezeFullFormat(source,await inspect(source),[],1,{structure})
   manifest.structurePreflight=await preflightFullStructure(source,structure)
   const result=await computeFullFormat(source,manifest)
   assert.equal(result.verification.coveragePassed,true)
   assert.deepEqual(result.verification.structures[0].directory,receipt.directory)
   assert.deepEqual(unpack(result.bytes),unpack(bytes))
   assert.equal((await run()).writeOutcome,'unchanged')
   assert.equal(revision,2)
   const expected=bytes
   bytes=source;revision=1
   const application={template:{rules:{toc:{levels:1}}},results:[{id:'toc',state:'pending'}],questions:[]}
   assert.equal(await applyTemplateStructure({store,id:'fixture',revision,application,persist:async()=>{}}),2)
   assert.equal(application.results[0].state,'addressed')
   assert.deepEqual(unpack(bytes),unpack(expected))
 }
})

test('template refresh prepares the selected TOC levels and rejects a mismatched field', async () => {
  const field = '<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:instrText> TOC \\o "1-3" \\h </w:instrText></w:r></w:p></w:sdtContent></w:sdt>'
  const source = documentFixture(field + [0, 1, 2, 3].map(level =>
    richParagraph(`标题${level + 1}`, `<w:outlineLvl w:val="${level}"/>`)).join(''))
  const prepared = await prepareNativeToc(source, { mode: 'refresh', levels: 2 })
  assert.deepEqual(prepared.headings, ['标题1', '标题2'])
  const xml = new TextDecoder().decode(unpack(prepared.bytes)['word/document.xml'])
  assert.ok(xml.includes('\\o "1-2"'))
  assert.throws(() => validateNativeToc(prepared.bytes, source, prepared.headings, 2), /级数回读/)
})

test('native TOC inserts and refreshes a real fourth heading level', async () => {
  const source = documentFixture([0, 3].map(level => richParagraph(`Level ${level + 1}`, `<w:outlineLvl w:val="${level}"/>`)).join(''))
  const inserted = await prepareNativeToc(source, { mode:'insert', paragraphIndex:0, levels:4 })
  assert.deepEqual(inserted.headings, ['Level 1', 'Level 4'])
  const output = writeNativeToc(inserted)
  assert.equal(validateNativeToc(inserted.bytes, output, inserted.headings, 4).status, 'passed')
  const refreshed = await prepareNativeToc(output, { mode:'refresh', levels:4 })
  assert.deepEqual(refreshed.entries.map(entry => entry.level), [1, 4])
})

test('directory refresh preserves a title and note inside the content control and rejects losing either', async () => {
  const title = richParagraph('Table of Contents', '<w:pStyle w:val="TOCHeading"/>')
  const note = richParagraph('目录使用说明')
  const field = '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-3" \\h</w:instrText><w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  const source = documentFixture('<w:sdt><w:sdtPr/><w:sdtContent>' + title + field + note + '</w:sdtContent></w:sdt>'
    + richParagraph('第一章', '<w:outlineLvl w:val="0"/>'))
  const plan = await prepareNativeToc(source, {mode:'refresh',levels:3})
  const bytes = writeNativeToc(plan)
  assert.deepEqual((await inspect(bytes)).paragraphs.map(p=>p.text), ['Table of Contents','第一章\t','目录使用说明','第一章'])
  assert.equal(validateNativeToc(plan.bytes,bytes,plan.headings,3).status,'passed')
  for (const text of ['Table of Contents','目录使用说明']) {
    const parts = unpack(bytes)
    parts['word/document.xml'] = new TextEncoder().encode(new TextDecoder().decode(parts['word/document.xml']).replace(`>${text}</w:t>`,'>异常替换</w:t>'))
    assert.throws(()=>validateNativeToc(plan.bytes,zipSync(parts),plan.headings,3),/非目标正文或格式/)
  }
})

test('directory refresh rejects a field sharing a paragraph with protected text', async () => {
  const source = documentFixture('<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:t>保留标题</w:t><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-3"</w:instrText><w:fldChar w:fldCharType="separate"/><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>'
    + richParagraph('第一章','<w:outlineLvl w:val="0"/>'))
  await assert.rejects(prepareNativeToc(source,{mode:'refresh',levels:3}),/无法安全划分原生目录/)
})

test('refreshes a body TOC with nested PAGEREF without altering its closing section boundary', async () => {
  const mark = kind => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`
  const code = text => `<w:r><w:instrText>${text}</w:instrText></w:r>`
  const last = '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr>'
    + '<w:r><w:lastRenderedPageBreak/><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  const field = '<w:p>' + mark('begin') + code('TOC \\o "1-2" \\h') + mark('separate')
    + '<w:hyperlink w:anchor="_Toc1"><w:r><w:t>旧条目</w:t><w:tab/></w:r>' + mark('begin')
    + code('PAGEREF _Toc1 \\h') + mark('separate') + '<w:r><w:t>9</w:t></w:r>' + mark('end') + '</w:hyperlink></w:p>'
  const before = documentFixture(richParagraph('目录') + field + last + richParagraph('第一章','<w:outlineLvl w:val="0"/>'))
  const prepared = await prepareNativeToc(before,{mode:'refresh',levels:3})
  const after = writeNativeToc(prepared)
  assert.equal(validateNativeToc(before,after,['第一章'],3).status,'passed')
  const main = new TextDecoder().decode(unpack(after)['word/document.xml'])
  assert.ok(main.includes(last))
  assert.ok(main.includes('>目录</w:t>'))
  assert.doesNotMatch(main, /旧条目|>9<\/w:t>/u)
})

test('refresh carries a uniquely matched legacy linked page label into the new field cache', async () => {
  const mark = kind => '<w:r><w:fldChar w:fldCharType="' + kind + '"/></w:r>'
  const field = text => '<w:r><w:instrText>' + text + '</w:instrText></w:r>'
  const heading = richParagraph('章节甲', '<w:outlineLvl w:val="0"/>')
  const old = '<w:p>' + mark('begin') + field(' TOC \\o "1-3" \\h ') + mark('separate') +
    mark('begin') + field(' HYPERLINK \\l _TocMissing ') + mark('separate') +
    '<w:r><w:t>章节甲</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>3</w:t></w:r>' +
    mark('end') + '<w:r><w:t>4</w:t></w:r>' + mark('end') + '</w:p>'
  for (const headings of [heading, heading + heading]) {
    const source = documentFixture(richParagraph('目录') + old + headings)
    const plan = await prepareNativeToc(source, { mode:'refresh' })
    const output = writeNativeToc(plan)
    const result = validateNativeToc(source, output, plan.headings, 3)
    assert.equal(result.directory.cachedPageNumbers, headings === heading ? 1 : 0)
    assert.equal(result.directory.pageAccuracy, 'not-verified')
    if (headings === heading) assert.match(new TextDecoder().decode(unpack(output)['word/document.xml']), />34<\/w:t>/u)
  }
})

test('refresh preserves valid page fields, caches and tab stops by bookmark in both TOC wrappers', async()=>{
  for(const wrapped of [false,true]){
    const run=value=>`<w:r>${value}</w:r>`
    const mark=kind=>run(`<w:fldChar w:fldCharType="${kind}"/>`)
    const code=value=>run(`<w:instrText>${value}</w:instrText>`)
    const entry=(id,value)=>`<w:hyperlink w:anchor="_Toc${id}">${run('<w:t>旧标题</w:t>')}${run('<w:tab/>')}${mark('begin')}${code(` PAGEREF _Toc${id} \\h `)}${mark('separate')}${run(`<w:t>${value}</w:t>`)}${mark('end')}</w:hyperlink>`
    const tabs='<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="7680"/></w:tabs>'
    const toc=`<w:p><w:pPr>${tabs}</w:pPr>${mark('begin')}${code(' TOC \\o "1-3" \\h ')}${mark('separate')}${entry(2,9)}</w:p><w:p>${entry(1,7)}${mark('end')}</w:p>`
    const heading=(id,value)=>`<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:bookmarkStart w:id="${id}" w:name="_Toc${id}"/>${run(`<w:t>${value}</w:t>`)}<w:bookmarkEnd w:id="${id}"/></w:p>`
    const source=documentFixture(richParagraph('目录')+(wrapped?`<w:sdt><w:sdtContent>${toc}</w:sdtContent></w:sdt>`:toc)+heading(1,'标题甲')+heading(2,'标题乙'))
    const plan=await prepareNativeToc(source,{mode:'refresh',levels:3})
    const bytes=writeNativeToc(plan), main=new TextDecoder().decode(unpack(bytes)['word/document.xml'])
    assert.match(main,/标题甲.*?PAGEREF _Toc1.*?>7<\/w:t>.*?标题乙.*?PAGEREF _Toc2.*?>9<\/w:t>/u)
    assert.ok(main.includes(tabs))
    const result=validateNativeToc(source,bytes,plan.headings,3)
    assert.equal(result.directory.pageFields,2)
    assert.equal(result.directory.cachedPageNumbers,2)
    assert.equal(result.directory.pageAccuracy,'not-verified')
    assert.equal(result.directory.previewDisplay,'not-checked')
    const partsWithoutStyles=unpack(bytes)
    delete partsWithoutStyles['word/styles.xml']
    assert.throws(()=>validateNativeToc(source,zipSync(partsWithoutStyles),plan.headings,3),/丢失文档部分/u)
    const changedRelationship=unpack(bytes), rel='word/_rels/document.xml.rels'
    changedRelationship[rel]=new TextEncoder().encode(new TextDecoder().decode(changedRelationship[rel]).replace('Target="styles.xml"','Target="other.xml"'))
    assert.throws(()=>validateNativeToc(source,zipSync(changedRelationship),plan.headings,3),/非目标部分/u)
    for(const broken of [main.replace(tabs,''),main.replaceAll('_Toc1','_Toc2'),main.replace(/<w:r><w:tab\/><\/w:r><w:r><w:fldChar w:fldCharType="begin"\/><\/w:r><w:r><w:instrText> PAGEREF _Toc1 .*?<w:r><w:fldChar w:fldCharType="end"\/><\/w:r>/u,'')]) {
      assert.notEqual(broken,main)
      const parts=unpack(bytes)
      parts['word/document.xml']=new TextEncoder().encode(broken)
      assert.throws(()=>validateNativeToc(source,zipSync(parts),plan.headings,3),/页码|跳转/)
    }
  }
})

test('directory refresh accepts obsolete TOC bookmarks while protecting links outside the TOC', () => {
  const entry = (name, id) => `<w:p><w:hyperlink w:anchor="_Toc${id}"><w:r><w:t>${name}</w:t></w:r></w:hyperlink></w:p>`
  const toc = names => '<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:instrText> TOC \\o "1-1" \\h </w:instrText></w:r></w:p>'
    + names.map(([name, id]) => entry(name, id)).join('') + '</w:sdtContent></w:sdt>'
  const heading = (name, id) => `<w:p><w:bookmarkStart w:id="${id}" w:name="_Toc${id}"/><w:r><w:t>${name}</w:t></w:r><w:bookmarkEnd w:id="${id}"/></w:p>`
  const external = entry('正文内部链接', 2)
  const original = documentFixture(toc([['正文标题', 1], ['不再列出的标题', 2]]) + heading('正文标题', 1) + heading('不再列出的标题', 2) + external)
  const refreshed = documentFixture(toc([['正文标题', 1]]) + heading('正文标题', 1) + heading('不再列出的标题', 2) + external)
  assert.equal(validateNativeToc(original, refreshed, ['正文标题'], 1).status, 'passed')
  const broken = documentFixture(toc([['正文标题', 1]]) + heading('正文标题', 1) + richParagraph('不再列出的标题') + external)
  assert.throws(() => validateNativeToc(original, broken, ['正文标题'], 1), /非目标正文或格式/)
  const noExternal = documentFixture(toc([['正文标题', 1], ['不再列出的标题', 2]]) + heading('正文标题', 1) + heading('不再列出的标题', 2))
  const lostBookmark = documentFixture(toc([['正文标题', 1]]) + heading('正文标题', 1) + richParagraph('不再列出的标题'))
  assert.throws(()=>validateNativeToc(noExternal,lostBookmark,['正文标题'],1),/非目标正文或格式/)
})

test('directory checks actual native heading numbers and rejects missing or incorrect cached numbers', async () => {
  const heading = (label, id, level) => `<w:p><w:pPr><w:outlineLvl w:val="${level}"/></w:pPr><w:bookmarkStart w:id="${id}" w:name="_Toc${id}"/><w:r><w:t>${label}</w:t></w:r><w:bookmarkEnd w:id="${id}"/></w:p>`
  const document = documentFixture(heading('研究方法', 1, 0) + heading('资料范围', 2, 1) + heading('资料说明', 3, 2))
  const { bytes } = await format(document, [{ scope: 'nativeNumbering', groups: [{
    levels: [0, 1, 2].map(level => ({ numbering: 'Arabic', formatString: [0, '.', 1, '.', 2].slice(0, 2 * level + 1) })),
    items: [0, 1, 2].map(index => ({ index, level: index })),
  }] }])
  const entry = (label, id) => `<w:p><w:hyperlink w:anchor="_Toc${id}"><w:r><w:t>${label}</w:t><w:tab/><w:t>${id}</w:t></w:r></w:hyperlink></w:p>`
  const directory = (first, second) => {
    const parts = unpack(bytes)
    const toc = '<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:instrText> TOC \\o "1-2" \\h </w:instrText></w:r></w:p>'
      + entry(first, 1) + entry(second, 2) + '</w:sdtContent></w:sdt>'
    parts['word/document.xml'] = new TextEncoder().encode(new TextDecoder().decode(parts['word/document.xml']).replace('<w:body>', '<w:body>' + toc))
    return zipSync(parts)
  }
  const prepared = await prepareNativeToc(directory('研究方法', '资料范围'), { mode: 'refresh' })
  assert.deepEqual(prepared.headings, ['1 研究方法', '1.1 资料范围'])
  assert.throws(() => validateNativeToc(prepared.bytes, prepared.bytes, prepared.headings), /自动编号不一致/)
  assert.throws(() => validateNativeToc(prepared.bytes, directory('1 研究方法', '1.2 资料范围'), prepared.headings), /自动编号不一致/)
  assert.equal(validateNativeToc(prepared.bytes, directory('1 研究方法', '1.1 资料范围'), prepared.headings).status, 'passed')
})

test('structural audit follows actual document requirements and rejects static substitutes', async()=>{
 const {structuralTargets,auditStructures}=await import('../server/document/tasks/structural-audit.mjs')
 const {format}=await import('../server/engine.mjs')
 const source=documentFixture(richParagraph('问题\t形成原因\t影响')+richParagraph('甲\t乙\t丙'))
 assert.deepEqual(await structuralTargets(source,'帮我整理这个文档'),[])
 const targets=await structuralTargets(source,'把分列文字转成表格')
 assert.equal(targets.length,1)
 assert.equal((await auditStructures(source,targets))[0].passed,false)
 const result=await format(source,[{scope:'tabularText',indices:[0,1]}])
 assert.equal((await auditStructures(result.bytes,targets))[0].passed,true)
 assert.deepEqual(await structuralTargets(source,'只检查，不要修改'),[])
})

test('tasks without structural targets do not load or parse a DOCX for structural audit', async () => {
  const {structuralTargets, auditStructures} = await import('../server/document/tasks/structural-audit.mjs')
  const load = () => { throw Error('unexpected document read') }
  assert.deepEqual(await structuralTargets(load, '设置正文为宋体小四'), [])
  assert.deepEqual(await auditStructures(undefined, []), [])
})

test('full formatting with a protected TOC does not register a TOC generation requirement', async () => {
  const {structuralTargets} = await import('../server/document/tasks/structural-audit.mjs')
  const source = documentFixture(richParagraph('目录') + richParagraph('正文'))
  const targets = await structuralTargets(source, '请全文排版，目录域及显示内容原样保留。不要插入或更新目录。')
  assert.deepEqual(targets, [])
})

test('three-line table rejects missing targets and verifies saved cell border definitions',()=>{
 const source=documentFixture(table([['表头一','表头二'],['内容一','内容二']]))
 assert.throws(()=>validateThreeLineTable(source,source,0),/边框回读失败/)
 assert.throws(()=>applyThreeLineTableOOXML(source,1),/目标不存在/)
 const output=applyThreeLineTableOOXML(source,0)
 assert.equal(validateThreeLineTable(source,output,0).status,'passed')
 const changed=unpack(output)
 changed['word/document.xml']=new TextEncoder().encode(new TextDecoder().decode(changed['word/document.xml']).replace('<w:tcBorders>','<w:tcBorders><w:right w:val="single" w:sz="16" w:color="000000"/>'))
 assert.throws(()=>validateThreeLineTable(source,zipSync(changed),0),/边框回读失败/)
})

test('explicitly reducing a linked directory keeps chapter headings and refuses referenced removed rows',async()=>{
 const {computeTocRefresh}=await import('../server/document/structure-operations.mjs')
 const row=(level,id,label)=>`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK \\l _Toc${id}_WPSOffice_Level${level}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:sdt><w:sdtContent><w:r><w:t>${label}</w:t></w:r></w:sdtContent></w:sdt><w:r><w:tab/></w:r><w:bookmarkStart w:id="${id+1}" w:name="_Toc${id}_WPSOffice_Level${level}Page"/><w:r><w:t>5</w:t></w:r><w:bookmarkEnd w:id="${id+1}"/><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
 const heading=(level,id,label)=>`<w:p><w:pPr><w:outlineLvl w:val="${level-1}"/></w:pPr><w:bookmarkStart w:id="${id}" w:name="_Toc${id}_WPSOffice_Level${level}"/><w:r><w:t>${label}</w:t></w:r><w:bookmarkEnd w:id="${id}"/></w:p>`
 const blocks='<w:sdt><w:sdtContent>'+richParagraph('目录')+row(1,10,'第一章 绪论')+row(2,20,'1.1 相关工作')+'</w:sdtContent></w:sdt>'+heading(1,10,'第一章 绪论')+heading(2,20,'1.1 相关工作')
 const source=documentFixture(blocks), request={mode:'refresh',levels:1}
 const out=await computeTocRefresh(source,request)
 assert.equal(out.validation.directory.pageFields,1)
 assert.deepEqual((await inspect(out.bytes)).paragraphs.map(p=>p.text),['目录','第一章 绪论\t5','第一章 绪论','1.1 相关工作'])
 assert.equal((await computeTocRefresh(out.bytes,request)).bytes,out.bytes)
 const referenced=documentFixture(blocks+'<w:p><w:hyperlink w:anchor="_Toc20_WPSOffice_Level2Page"><w:r><w:t>保留链接</w:t></w:r></w:hyperlink></w:p>')
 await assert.rejects(computeTocRefresh(referenced,request),/引用/u)
})
