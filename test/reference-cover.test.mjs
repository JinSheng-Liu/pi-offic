import test from 'node:test'
import assert from 'node:assert/strict'
import {documentFixture,paragraph,paragraphDocument,richParagraph,table} from './helpers/docx-fixture.mjs'
import {unzipSync,zipSync} from 'fflate'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {referenceRegion,restoreReferenceCover} from '../server/document/front-matter/reference-cover.mjs'
import {DocumentStore} from '../server/store.mjs'
import {xml,W,canonical} from '../server/document/package.mjs'
import {auditFrontMatter} from '../server/document/front-matter/front-matter-audit.mjs'
import {applySampleFrontMatter,sampleFrontMatterRegions} from '../server/document/front-matter/sample-front-matter.mjs'
import {sameDocumentParts} from '../server/document/package.mjs'
import {textOf} from '../server/document/ooxml-reader.mjs'

test('sample front matter maps report and contract fields without copying values or section settings', async () => {
  const fixture = (title, field, value, styled, titleStyle = 'Title') => {
    const parts = unzipSync(documentFixture(
      richParagraph(title, `<w:pStyle w:val="${titleStyle}"/>` + (styled ? '<w:jc w:val="center"/>' : '')) +
      `<w:p><w:r><w:t>${field}:</w:t></w:r><w:r>${styled ? '<w:rPr><w:u w:val="single"/></w:rPr>' : ''}<w:t>${value}</w:t></w:r></w:p>` +
      richParagraph('',`<w:sectPr><w:pgSz w:w="${styled ? 11906 : 12000}" w:h="16838"/></w:sectPr>`) +
      paragraph('其余正文保持')))
    parts['word/styles.xml'] = Buffer.from(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="${titleStyle}"><w:name w:val="${titleStyle}"/></w:style></w:styles>`)
    return zipSync(parts)
  }
  const root = await mkdtemp(join(tmpdir(),'sample-front-matter-'))
  try {
    const store = new DocumentStore(root)
    for (const [title,field] of [['季度报告','Prepared by'],['服务合同','Party A']]) {
      const source = fixture(title,field,'RECIPIENT',false,'AppliedTitle')
      const sample = fixture(title,field,'SAMPLE',true)
      assert.deepEqual(sampleFrontMatterRegions(source),[])
      const noBoundary = paragraphDocument([title,`${field}: RECIPIENT`,'其余正文保持'])
      assert.equal(applySampleFrontMatter(noBoundary,sample).verification[0].state,'pending')
      const target = await store.create(title+'.docx',source)
      const hash = await store.saveSampleSource(sample)
      const result = await new DocumentStore(root).workflow.execute(target.id,1,{kind:'sample-front-matter',sourceHash:hash})
      assert.deepEqual(result.verification,[{region:'cover',state:'applied'}])
      const original = xml(unzipSync(source)['word/document.xml'])
      const bytes = await store.bytes(target.id,2)
      const updated = xml(unzipSync(bytes)['word/document.xml'])
      assert.equal(textOf(updated),textOf(original))
      assert.equal(updated.getElementsByTagNameNS(W,'jc')[0].getAttributeNS(W,'val'),'center')
      assert.equal(updated.getElementsByTagNameNS(W,'u').length,1)
      assert.equal(canonical(updated.getElementsByTagNameNS(W,'sectPr')[0]),canonical(original.getElementsByTagNameNS(W,'sectPr')[0]))
      const repeat = await store.workflow.execute(target.id,2,{kind:'sample-front-matter',sourceHash:hash})
      assert.equal(repeat.document.revision,2)
      const incompatible = applySampleFrontMatter(source,fixture(title,'Unknown field','SAMPLE',true))
      assert.equal(incompatible.verification[0].state,'pending')
      assert.ok(sameDocumentParts(source,incompatible.bytes))
    }
  } finally { await rm(root,{recursive:true,force:true}) }
})

test('sample cover retains placeholder underlines and aligns wrapped field lines', () => {
  const field = (properties, runs) => `<w:p><w:pPr>${properties}</w:pPr>${runs}</w:p>`
  const run = (value, properties = '') =>
    `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${value}</w:t></w:r>`
  const fixture = (fields) => {
    const parts = unzipSync(documentFixture(
      richParagraph('季度报告', '<w:pStyle w:val="Title"/>') + fields +
      richParagraph('', '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>') +
      paragraph('其余正文保持')))
    parts['word/styles.xml'] = Buffer.from(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style></w:styles>`)
    return zipSync(parts)
  }
  const recipient = 'An organization with a long legal name'
  const source = fixture(
    field('', run('编制人：') + run('  ') + run('张三') + run('  ')) +
    field('', run('Prepared for: ') + run(recipient)))
  const sample = fixture(
    field('', run('编制人：') + run('******', '<w:u w:val="single"/>')) +
    field('<w:ind w:firstLine="1440" w:firstLineChars="600" w:right="2160"/>', run('Prepared for: __________')))

  const result = applySampleFrontMatter(source, sample)
  assert.deepEqual(result.verification, [{ region: 'cover', state: 'applied' }])
  const doc = xml(unzipSync(result.bytes)['word/document.xml'])
  const chineseField = doc.getElementsByTagNameNS(W, 'p')[1]
  assert.equal(textOf(chineseField), '编制人：  张三  ')
  const underline = chineseField.getElementsByTagNameNS(W, 'u')
  assert.equal(underline.length, 3)
  assert.ok([...underline].every(node => node.getAttributeNS(W, 'val') === 'single'))

  const englishField = doc.getElementsByTagNameNS(W, 'p')[2]
  assert.equal(textOf(englishField), 'Prepared for: ' + recipient)
  const indent = englishField.getElementsByTagNameNS(W, 'ind')[0]
  assert.equal(indent.getAttributeNS(W, 'left'), '1440')
  assert.equal(indent.getAttributeNS(W, 'leftChars'), '600')
  assert.equal(indent.getAttributeNS(W, 'right'), '2160')
  assert.equal(indent.hasAttributeNS(W, 'firstLine'), false)
  assert.equal(indent.hasAttributeNS(W, 'firstLineChars'), false)
  assert.ok(sameDocumentParts(result.bytes, applySampleFrontMatter(result.bytes, sample).bytes))
})

async function fixture(){
  const parts=unzipSync(paragraphDocument(['学生姓名：张三','学号：123','正文保持'])),s=new TextDecoder().decode(parts['word/document.xml'])
  parts['word/document.xml']=new TextEncoder().encode(s.replace('<w:p>','<w:p><w:pPr><w:sectPr/></w:pPr>'))
  return parts
}
test('reference cover preserves body and parts, refuses different personal data and records a version',async()=>{
  const parts=await fixture(),target=zipSync(parts)
  const changed={...parts,'word/document.xml':new TextEncoder().encode(new TextDecoder().decode(parts['word/document.xml']).replace('<w:r>','<w:r><w:rPr><w:sz w:val="36"/><w:u w:val="single"/></w:rPr>'))}
  const reference=zipSync(changed),out=restoreReferenceCover(target,reference)
  const a=xml(parts['word/document.xml']),b=xml(unzipSync(out.bytes)['word/document.xml'])
  assert.equal(b.getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val'),'36')
  assert.equal(canonical(a.getElementsByTagNameNS(W,'p')[2]),canonical(b.getElementsByTagNameNS(W,'p')[2]))
  for(const name of Object.keys(parts))if(name!=='word/document.xml')assert.deepEqual(unzipSync(out.bytes)[name],parts[name])
  const mismatch={...changed,'word/document.xml':new TextEncoder().encode(new TextDecoder().decode(changed['word/document.xml']).replace('张三','李四'))}
  assert.throws(()=>restoreReferenceCover(target,zipSync(mismatch)),/文字不同/)
  const root=await mkdtemp(join(tmpdir(),'reference-cover-'))
  try{
    const store=new DocumentStore(root),doc=await store.create('目标.docx',target),ref=await store.create('参考.docx',reference)
    const result=await store.workflow.execute(doc.id,1,{kind:'referenceCover',referenceId:ref.id,referenceRevision:1})
    assert.equal(result.document.revision,2)
    assert.equal(result.validation.operationReceipt.operations[0].referenceId,ref.id)
    assert.equal(result.validation.operationReceipt.kind,'referenceCover')
  }finally{await rm(root,{recursive:true,force:true})}
})

test('sample cover restores spacing between matched paragraphs while retaining explicit breaks', () => {
  const breakParagraph = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
  const cover = (spacers, breakGap) => documentFixture(paragraph('硕士学位论文') + spacers +
    paragraph('论文题目：排版测试') + breakGap + paragraph('封面日期') +
    richParagraph('', '<w:sectPr/>') + paragraph('正文保持'))
  const empty = '<w:p/>'
  const source = cover(empty.repeat(3), breakParagraph + empty)
  const sample = cover('<w:p><w:pPr><w:spacing w:line="360" w:lineRule="exact"/></w:pPr></w:p>', breakParagraph)
  const result = applySampleFrontMatter(source,sample)
  assert.deepEqual(result.verification,[{region:'cover',state:'applied'}])
  const original = xml(unzipSync(source)['word/document.xml']).getElementsByTagNameNS(W,'p')
  const saved = xml(unzipSync(result.bytes)['word/document.xml']).getElementsByTagNameNS(W,'p')
  assert.equal(saved.length,original.length)
  assert.deepEqual([1,2,3].map(i => saved[i].getElementsByTagNameNS(W,'spacing')[0].getAttributeNS(W,'line')),['360','20','20'])
  for (const index of [5,6,9]) assert.equal(canonical(saved[index]),canonical(original[index]))
  assert.equal(applySampleFrontMatter(result.bytes,sample).bytes,result.bytes)
})

test('sample cover replaces positioning whitespace in paired fields with bounded tab stops', () => {
  const section = richParagraph('', '<w:sectPr><w:pgSz w:w="12000" w:h="16838"/><w:pgMar w:left="1800" w:right="1800"/></w:sectPr>')
  const cover = fields => documentFixture(paragraph('硕士学位论文') + fields + section + paragraph('正文保持'))
  const sample = cover('<w:p><w:r><w:t>编号：</w:t><w:tab/><w:tab/></w:r><w:r><w:t>代码：</w:t></w:r><w:r><w:t>sample</w:t></w:r></w:p>')
  const target = cover(richParagraph('编号：                  \t\t代\t 码：         81576'))
  const result = applySampleFrontMatter(target,sample)
  const saved = xml(unzipSync(result.bytes)['word/document.xml'])
  const row = saved.getElementsByTagNameNS(W,'p')[1]
  const positions = [...row.getElementsByTagNameNS(W,'tab')].map(node => node.getAttributeNS(W,'pos')).filter(Boolean).map(Number)
  assert.equal(textOf(row),'编号：\t\t代码：\t81576\t')
  assert.deepEqual(positions,[1932,4620,6636,8232])
  assert.ok(sameDocumentParts(result.bytes,applySampleFrontMatter(result.bytes,sample).bytes))
})

test('sample statements map spacer styles and keep a matched standalone page boundary without an inline break', () => {
  const declaration = '示例大学学位论文原创性声明'
  const authorization = '示例大学学位论文版权使用声明'
  const pageBreak = styled => '<w:p><w:r><w:br w:type="page"/>' + (styled ? '' : '<w:lastRenderedPageBreak/>') + '</w:r></w:p>'
  const after = paragraph('摘要')
  const fixture = styled => {
    const style = styled ? '<w:pStyle w:val="Statement"/>' : ''
    const spacer = styled ? `<w:p><w:pPr>${style}<w:spacing w:line="260" w:lineRule="exact"/></w:pPr></w:p>` : '<w:p/>'
    const parts = unzipSync(documentFixture(
      richParagraph('封面','<w:sectPr/>') +
      richParagraph(declaration,style) + paragraph('声明正文') + paragraph('作者签名：张三') + spacer +
      richParagraph(authorization,style) + paragraph('授权使用说明') + spacer +
      paragraph('作者签名：张三') + pageBreak(styled) + after))
    parts['word/styles.xml'] = Buffer.from(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Statement"><w:name w:val="Statement"/></w:style></w:styles>`)
    return zipSync(parts)
  }
  const source = fixture(false)
  const sample = fixture(true)
  const result = applySampleFrontMatter(source,sample)
  assert.deepEqual(result.verification,[
    {region:'declaration',state:'applied'},
    {region:'authorization',state:'applied'},
  ])
  const read = bytes => [...xml(unzipSync(bytes)['word/document.xml']).getElementsByTagNameNS(W,'p')]
  const before = read(source)
  const saved = read(result.bytes)
  assert.deepEqual(before.map(node => textOf(node).replaceAll('\f','')),saved.map(node => textOf(node).replaceAll('\f','')))
  for (const index of [4,7]) {
    assert.equal(saved[index].getElementsByTagNameNS(W,'spacing')[0]?.getAttributeNS(W,'line'),'260')
    assert.equal(saved[index].getElementsByTagNameNS(W,'pStyle')[0]?.getAttributeNS(W,'val'),'Statement')
  }
  assert.equal(saved[9].getElementsByTagNameNS(W,'br').length,0)
  assert.equal(saved[9].getElementsByTagNameNS(W,'lastRenderedPageBreak').length,0)
  assert.equal(saved[9].getElementsByTagNameNS(W,'pageBreakBefore').length,1)
  for (const index of [0,10]) assert.equal(canonical(saved[index]),canonical(before[index]))
  assert.equal(referenceRegion(xml(unzipSync(result.bytes)['word/document.xml']),'authorization').blocks.length,4)
  assert.equal(applySampleFrontMatter(result.bytes,sample).bytes,result.bytes)
})

test('sample footer rules remove isolated totals only where all sections using the footer match', () => {
  const relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const footerRef = id => `<w:footerReference w:type="default" r:id="${id}" xmlns:r="${relation}"/>`
  const footer = contents => `<w:ftr xmlns:w="${W}"><w:p>${contents}</w:p></w:ftr>`
  const total = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> NUMPAGES </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>9</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
  const page = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>2</w:t></w:r></w:fldSimple>'
  const fixture = (sample, shared = false, contents = page + (sample ? '' : total)) => {
    const parts = unzipSync(documentFixture(paragraph('交付报告') +
      richParagraph('',`<w:pStyle w:val="Title"/><w:sectPr>${footerRef('rId10')}</w:sectPr>`) +
      paragraph(sample ? '附录样板' : '附录正文') +
      richParagraph('',`<w:sectPr>${shared ? '' : footerRef('rId11')}</w:sectPr>`) + paragraph('说明')))
    const rels = new TextDecoder().decode(parts['word/_rels/document.xml.rels'])
    const relationships = [10,11].map(id => `<Relationship Id="rId${id}" Type="${relation}/footer" Target="footer${id}.xml"/>`).join('')
    parts['word/_rels/document.xml.rels'] = Buffer.from(rels.replace('</Relationships>',relationships+'</Relationships>'))
    parts['word/styles.xml'] = Buffer.from(`<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style></w:styles>`)
    parts['word/footer10.xml'] = Buffer.from(footer(contents))
    parts['word/footer11.xml'] = Buffer.from(footer('<w:r><w:t>附录共</w:t></w:r>' + total + '<w:r><w:t>页</w:t></w:r>'))
    return zipSync(parts)
  }
  const sample = fixture(true)
  const source = fixture(false)
  const result = applySampleFrontMatter(source,sample).bytes
  const original = unzipSync(source)
  const parts = unzipSync(result)
  assert.doesNotMatch(Buffer.from(parts['word/footer10.xml']).toString(),/NUMPAGES/)
  assert.match(Buffer.from(parts['word/footer10.xml']).toString(),/ PAGE /)
  assert.deepEqual(parts['word/footer11.xml'],original['word/footer11.xml'])
  assert.equal(applySampleFrontMatter(result,sample).bytes,result)
  const shared = fixture(false,true)
  assert.deepEqual(unzipSync(applySampleFrontMatter(shared,sample).bytes)['word/footer10.xml'],unzipSync(shared)['word/footer10.xml'])
  const complexPage = total.replace('NUMPAGES','PAGE')
  const mixed = fixture(false,false,complexPage + total)
  const mixedResult = unzipSync(applySampleFrontMatter(mixed,sample).bytes)
  assert.equal(Buffer.from(mixedResult['word/footer10.xml']).toString(),footer(complexPage))
  const meaningful = fixture(false,false,page + '<w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>Appendix 9 pages</w:t></w:r></w:fldSimple>')
  assert.deepEqual(unzipSync(applySampleFrontMatter(meaningful,sample).bytes)['word/footer10.xml'],unzipSync(meaningful)['word/footer10.xml'])
})

test('declaration audit finds missing formatting and restore leaves following body intact',async()=>{
  const parts=await fixture()
  const prefix='<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>封面</w:t></w:r></w:p>'
  const region='<w:p><w:r><w:t>学位论文原创性声明</w:t></w:r></w:p><w:p><w:r><w:t>本人郑重声明：内容不改。</w:t></w:r></w:p><w:p><w:r><w:t>学位论文作者签名：</w:t></w:r></w:p><w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>日期：2026年5月1日</w:t></w:r></w:p>'
  const source=new TextDecoder().decode(parts['word/document.xml']).replace(/<w:body>[\s\S]*<\/w:body>/,`<w:body>${prefix}${region}<w:p><w:r><w:t>正文保持</w:t></w:r></w:p><w:sectPr/></w:body>`)
  const target=zipSync({...parts,'word/document.xml':new TextEncoder().encode(source)})
  const reference=zipSync({...parts,'word/document.xml':new TextEncoder().encode(source.replace('<w:p><w:r><w:t>学位论文原创性声明','<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>学位论文原创性声明'))})
  assert.equal(auditFrontMatter(target,reference).regions[2].status,'format-differences')
  const result=restoreReferenceCover(target,reference,undefined,'declaration')
  assert.equal(auditFrontMatter(result.bytes,reference).regions[2].status,'reference-properties-matched')
  const before=xml(unzipSync(target)['word/document.xml']),after=xml(unzipSync(result.bytes)['word/document.xml'])
  assert.equal(canonical(before.getElementsByTagNameNS(W,'p')[5]),canonical(after.getElementsByTagNameNS(W,'p')[5]))
})

test('a long cover and two signed statements sharing one section resolve independently',async()=>{
  const parts=await fixture()
  const p=(text,properties='')=>`<w:p>${properties}<w:r><w:t>${text}</w:t></w:r></w:p>`
  const section='<w:pPr><w:sectPr/></w:pPr>'
  const pageBreak='<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
  const declaration='示例大学学位论文独创性声明'
  const authorization='示例大学学位论文版权使用声明'
  const body=p('硕士学位论文')+p('论文题目：合成测试')+'<w:p/>'.repeat(35)+p('',section)+
    p(declaration)+p('声明正文')+p('学位论文作者签名：甲')+'<w:p/>'+
    p(authorization)+p('著作权使用正文')+p('学位论文作者签名：乙')+pageBreak+
    p('表格清单必须保留')+p('',section)+p('摘要')+'<w:sectPr/>'
  const source=new TextDecoder().decode(parts['word/document.xml']).replace(/<w:body>[\s\S]*<\/w:body>/,`<w:body>${body}</w:body>`)
  const make=source=>zipSync({...parts,'word/document.xml':new TextEncoder().encode(source)})
  const target=make(source)
  const ref=make(source.replace(p(declaration),p(declaration,'<w:pPr><w:jc w:val="center"/></w:pPr>'))
    .replace(p(authorization),p(authorization,'<w:pPr><w:jc w:val="center"/></w:pPr>')))
  const doc=xml(unzipSync(target)['word/document.xml'])
  assert.equal(referenceRegion(doc,'cover').blocks.length,38)
  assert.deepEqual(['declaration','authorization'].map(region=>referenceRegion(doc,region).blocks.length),[4,3])
  const after=restoreReferenceCover(target,ref,undefined,'declaration').bytes
  const compared=auditFrontMatter(after,ref).regions
  assert.equal(compared.find(r=>r.region==='declaration').status,'reference-properties-matched')
  assert.equal(compared.find(r=>r.region==='authorization').status,'format-differences')
  const final=restoreReferenceCover(after,ref,undefined,'authorization').bytes
  const output=xml(unzipSync(final)['word/document.xml'])
  assert.equal(output.getElementsByTagNameNS(W,'br').length,1)
  assert.equal(output.getElementsByTagNameNS(W,'sectPr').length,3)
  assert.ok(output.documentElement.textContent.includes('表格清单必须保留'))
})


test('sample applies a unique front table heading without replacing its data or the body', () => {
  const make = (label, styled, duplicate = false) => documentFixture(
    richParagraph(label, styled ? '<w:jc w:val="center"/>' : '', styled ? '<w:b/><w:sz w:val="28"/>' : '') +
    table([[styled ? '样板成员' : '目标成员']]) + (duplicate ? paragraph(label) : '') +
    paragraph('摘要') + paragraph('正文中的答辩委员会成员名单'))
  const sample = make('样板答辩委员会成员名单', true)
  const source = make('目标答辩委员会成员名单', false)
  const document = bytes => xml(unzipSync(bytes)['word/document.xml'])
  const result = applySampleFrontMatter(source, sample)
  assert.deepEqual(result.verification, [{region:'panelHeading',state:'applied'}])
  const before = document(source), after = document(result.bytes)
  assert.equal(textOf(after.documentElement), textOf(before.documentElement))
  assert.equal(canonical(after.getElementsByTagNameNS(W,'tbl')[0]), canonical(before.getElementsByTagNameNS(W,'tbl')[0]))
  const heading = referenceRegion(after, 'panelHeading').blocks[0]
  assert.equal(heading.getElementsByTagNameNS(W,'jc')[0].getAttributeNS(W,'val'),'center')
  assert.equal(heading.getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val'),'28')
  const ambiguous = make('目标答辩委员会成员名单', false, true)
  const skipped = applySampleFrontMatter(ambiguous, sample)
  assert.equal(skipped.verification[0].state,'pending')
  assert.equal(skipped.bytes, ambiguous)
})
