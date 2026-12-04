import test from 'node:test'
import assert from 'node:assert/strict'
import {zipSync} from 'fflate'
import {documentFixture,richParagraph,table} from './helpers/docx-fixture.ts'
import {format,inspect} from '../server/engine.ts'
import {unpack,xml,W} from '../server/document/package.ts'
import {executeFormatPlan} from '../server/document/tasks/format-plan.ts'
import { resolveOrdinaryOperations as ordinaryToolNames } from '../server/pi/guards/ordinary-operations.ts'
import { authorizeDocumentOperation } from '../server/pi/guards/scope.guard.ts'

const authorizeDocumentTool = (options: any, operationName: string, args: any) =>
  authorizeDocumentOperation({ ...options, documentId: options.id, operationName, args })
import {structuralTargets,auditStructures} from '../server/document/tasks/structural-audit.ts'
import {encodeXml} from '../server/document/word-parts.ts'

test('a three-line table request enables and verifies conversion of a recognized data block',async()=>{
  const request='表格需要是三线表，正文需要首行缩进，标题需要自动编号'
  const rows=['问题\t形成原因\t影响','甲\t乙\t丙']
  const source=documentFixture(rows.map(row=>richParagraph(row)).join('')+richParagraph('正文')+
    richParagraph('姓名\t日期\t地点')+richParagraph('丁\t戊\t己'))
  const targets=await structuralTargets(source,request)
  const task={authorizationText:request,intent:{mode:'ordinary',restrictions:[]},targets,requirements:[]}
  const options={store:{bytes:async()=>source},id:'test',task,readInspection:inspect}
  assert.ok(ordinaryToolNames(request).includes('convert_tabular_text'))
  assert.ok(!ordinaryToolNames('不要转成表格，表格需要是三线表').includes('convert_tabular_text'))
  assert.equal(targets.length,1)
  assert.equal((await auditStructures(source,targets))[0].passed,false)
  const args={revision:1,indices:[0,1]}
  await authorizeDocumentTool(options,'convert_tabular_text',args)
  await assert.rejects(authorizeDocumentTool(options,'convert_tabular_text',{revision:1,indices:[3,4]}),/数据表/u)
  const result=await format(source,[{scope:'tabularText',indices:args.indices,threeLine:true}])
  const saved=await inspect(result.bytes)
  assert.equal(saved.tables.length,1)
  assert.equal(saved.tables[0].appearance.threeLine,true)
  assert.deepEqual(saved.cells.map(cell=>cell.text),rows.flatMap(row=>row.split('\t')))
  assert.equal((await auditStructures(result.bytes,targets))[0].passed,true)
  const parts = unpack(result.bytes)
  const document = xml(parts['word/document.xml'])
  const columns = document.getElementsByTagNameNS(W,'gridCol')
  const [first,second] = saved.tables[0].gridWidthsTwips
  columns[0].setAttributeNS(W,'w:w',String(first+1))
  columns[1].setAttributeNS(W,'w:w',String(second-1))
  const shifted = zipSync({...parts,'word/document.xml':encodeXml(document)})
  assert.equal((await auditStructures(shifted,targets))[0].passed,false)
})

test('an existing lookalike table and duplicate source rows cannot satisfy conversion', async () => {
  const rows = [['存在问题','原因分析','主要影响'], ['甲','乙','丙']]
  const tabularText = rows.map(row=>richParagraph(row.join('\t'))).join('')
  const request = '表格需要是三线表'
  const source = documentFixture(tabularText + table(rows))
  const targets = await structuralTargets(source, request)
  const unrelated = await format(source, [{
    scope:'tableAppearance',tableIndex:0,appearance:{preset:'threeLine'},
  }])
  assert.equal(targets.length, 1)
  assert.equal((await auditStructures(unrelated.bytes, targets))[0].passed, false)

  const duplicates = documentFixture(tabularText + richParagraph('分隔段') + tabularText)
  const duplicateTargets = await structuralTargets(duplicates, request)
  const checks = await auditStructures(duplicates, duplicateTargets)
  assert.equal(checks.length, 2)
  assert.ok(checks.every(check=>check.needsDecision && !check.passed))
})

test('an unclassified data block cannot shift a requested group ordinal', async () => {
  const rows = ['姓名\t日期\t地点','甲\t乙\t丙','分隔段','指标\t公开数据\t分析含义','丁\t戊\t己']
  const source = documentFixture(rows.map(row=>richParagraph(row)).join(''))
  const targets = await structuralTargets(source,'将第一组数据做成三线表。')
  assert.deepEqual(targets.map(target=>target.kind),['tabularScope'])
  assert.equal((await auditStructures(source,targets))[0].needsDecision,true)
})

test('TOC layout formats all native entries at section width and preserves page text',async()=>{
  const source=documentFixture(richParagraph('目录')+richParagraph('第一章\t1','<w:pStyle w:val="TOC1"/>')+richParagraph('1.1 背景\t2','<w:pStyle w:val="TOC2"/>')+richParagraph('正文\t3'))
  const result=await format(source,[{scope:'tocEntries'}]),data=await inspect(result.bytes)
  for(const p of data.paragraphs.slice(1,3))assert.deepEqual(p.tabStops.direct,[{positionTwips:9026,alignment:'right',leader:'dot'}])
  assert.deepEqual(data.paragraphs.map(p=>p.text),(await inspect(source)).paragraphs.map(p=>p.text))
  assert.equal(data.paragraphs[3].tabStops.direct.length,0)
  const again=await format(result.bytes,[{scope:'tocEntries'}])
  assert.deepEqual((await inspect(again.bytes)).paragraphs.map(p=>p.tabStops),data.paragraphs.map(p=>p.tabStops))
})

test('explicit single-column width governs table fitting, text conversion and directory tabs', async () => {
  const parts = unpack(documentFixture(
    richParagraph('章节甲\t9','<w:pStyle w:val="TOC1"/>') +
    richParagraph('参数\t说明') + richParagraph('温度\t室温') +
    table([['字段','值'],['a','b']])
  ))
  const source = xml(parts['word/document.xml'])
  const section = source.getElementsByTagNameNS(W,'sectPr')[0]
  const columns = source.createElementNS(W,'w:cols')
  columns.setAttributeNS(W,'w:equalWidth','0')
  const column = source.createElementNS(W,'w:col')
  column.setAttributeNS(W,'w:w','6400')
  columns.appendChild(column)
  section.appendChild(columns)
  const bytes = zipSync({...parts,'word/document.xml':encodeXml(source)})

  assert.equal((await inspect(bytes)).tables[0].availableWidthTwips,6400)
  const fitted = await format(bytes,[{scope:'fitTableWidth',tableIndex:0}])
  assert.equal((await inspect(fitted.bytes)).tables[0].declaredWidth.twips,6400)
  const fittedParts = unpack(fitted.bytes)
  const malformed = xml(fittedParts['word/document.xml'])
  malformed.getElementsByTagNameNS(W,'tcW')[0].setAttributeNS(W,'w:w','7000')
  const widerCell = zipSync({...fittedParts,'word/document.xml':encodeXml(malformed)})
  const {auditPlan} = await import('../server/document/tasks/plan-audit.ts')
  const plan = [{label:'表格版心',operations:[{scope:'fitTableWidth',tableIndex:0}]}]
  assert.equal((await auditPlan(fitted.bytes,plan)).planTargetsVerified,true)
  assert.equal((await auditPlan(widerCell,plan)).planTargetsVerified,false)
  const converted = await format(bytes,[{scope:'tabularText',indices:[1,2]}])
  assert.equal((await inspect(converted.bytes)).tables[0].declaredWidth.twips,6400)
  const directory = await format(bytes,[{scope:'tocEntries'}])
  assert.equal((await inspect(directory.bytes)).paragraphs[0].tabStops.direct[0].positionTwips,6400)
})

test('tabular text becomes independent wrapping cells preserving runs and surrounding content',async()=>{
  const rows=['问题\t形成原因\t影响','目录质量不高\t编目与业务脱节、更新机制弱\t数据难发现、共享申请反复沟通','标准碎片化\t部门系统长期独立建设\t跨系统关联、统计和核验成本高']
  const source=documentFixture(richParagraph('前文')+rows.map(s=>richParagraph(s,'','<w:rFonts w:eastAsia="宋体"/><w:b/>')).join('')+richParagraph('后文'))
  const out=await format(source,[{scope:'tabularText',indices:[1,2,3]}]),data=await inspect(out.bytes)
  assert.equal(data.tables.length,1)
  assert.deepEqual(data.cells.map(c=>c.text),rows.flatMap(s=>s.split('\t')))
  assert.equal(data.paragraphs[0].text,'前文');assert.equal(data.paragraphs.at(-1).text,'后文')
  const doc=xml(unpack(out.bytes)['word/document.xml'])
  assert.equal(doc.getElementsByTagNameNS(W,'tab').length,0)
  assert.equal(doc.getElementsByTagNameNS(W,'b').length,9)
  assert.equal(doc.getElementsByTagNameNS(W,'tblW')[0].getAttributeNS(W,'w'),'9026')
  assert.equal(doc.getElementsByTagNameNS(W,'noWrap').length,0)
})

test('tabular conversion rejects ambiguous, noncontiguous, and complex content',async()=>{
  for(const blocks of [richParagraph('a\tb')+richParagraph('c\td\te'),richParagraph('a\tb','<w:pStyle w:val="TOC1"/>')+richParagraph('c\td'),richParagraph('a\tb').replace('</w:p>','<w:bookmarkStart w:id="1" w:name="keep"/></w:p>')+richParagraph('c\td')]){
    await assert.rejects(format(documentFixture(blocks),[{scope:'tabularText',indices:[0,1]}]))
  }
  await assert.rejects(format(documentFixture(richParagraph('a\tb')+richParagraph('中间')+richParagraph('c\td')),[{scope:'tabularText',indices:[0,2]}]))
})

test('native TOC fields survive and each section supplies its own right tab position',async()=>{
  const field='<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>'
  const end='<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  const section='<w:sectPr><w:pgSz w:w="10000" w:h="16000"/><w:pgMar w:left="1000" w:right="1000"/></w:sectPr>'
  const source=documentFixture(field+richParagraph('章节甲\t9')+end+richParagraph('分节段落',section)+richParagraph('章节乙\t10','<w:pStyle w:val="TOC1"/>'))
  const out=await format(source,[{scope:'tocEntries'}]),data=await inspect(out.bytes)
  assert.equal(data.paragraphs.find(p=>p.text==='章节甲\t9').tabStops.direct[0].positionTwips,8000)
  assert.equal(data.paragraphs.find(p=>p.text==='章节乙\t10').tabStops.direct[0].positionTwips,9026)
  const doc=xml(unpack(out.bytes)['word/document.xml'])
  assert.equal(doc.getElementsByTagNameNS(W,'fldChar').length,3)
  assert.equal(doc.getElementsByTagNameNS(W,'instrText')[0].textContent,' TOC \\o "1-3" ')
})

test('plans cannot reuse stale paragraph indices after tabular conversion',async()=>{
  await assert.rejects(executeFormatPlan({},'unused',1,[{label:'转表格',operations:[{scope:'tabularText',indices:[0,1]}]}]),/结构转换必须独立执行/)
})

test('TOC styles and static chapter lists are not native directory fields', async () => {
  const {hasNativeToc} = await import('../server/document/directory/toc-layout.ts')
  const source = documentFixture(richParagraph('目录') + richParagraph('1. 研究摘要与方法','<w:pStyle w:val="TOC1"/>'))
  assert.equal(hasNativeToc(source), false)
  const result = await format(source, [{scope:'tocEntries'}])
  assert.equal(result.affected, 0)
  assert.equal(result.validation.status, 'unverified')
  assert.equal(hasNativeToc(documentFixture('<w:p><w:fldSimple w:instr=" TOC "><w:r><w:t>目录结果</w:t></w:r></w:fldSimple></w:p>')), true)
})

for (const headers of [['问题','形成原因','影响'],['指标','公开数据','分析含义']]) {
  test(`tab conversion applies narrative layout atomically: ${headers[0]}`, async () => {
    const source = documentFixture([headers.join('\t'),'甲\t乙\t丙'].map(value=>richParagraph(value)).join(''))
    const result = await format(source,[{scope:'tabularText',indices:[0,1]}])
    const data = await inspect(result.bytes)
    assert.equal(data.tables.length,1)
    assert.ok(data.tables[0].gridWidthsTwips[0]<data.tables[0].gridWidthsTwips[2])
    assert.equal(data.paragraphs.find(p=>p.text==='甲').paragraph.alignment,'Left')
    assert.equal(data.paragraphs.find(p=>p.text===headers[0]).paragraph.alignment,'Centered')
    assert.deepEqual(data.cells.map(c=>c.text),[...headers,'甲','乙','丙'])
  })
}
