import test from 'node:test'
import assert from 'node:assert/strict'
import { applySectionOperations } from '../server/document/sections/ooxml-sections.mjs'
import { documentFixture, paragraph, paragraphDocument, richParagraph } from './helpers/docx-fixture.mjs'
import { canonical, unpack, xml, W } from '../server/document/package.mjs'
import { format } from '../server/document/format.mjs'
import { auditPlan } from '../server/document/tasks/plan-audit.mjs'
import { auditStructures, sectionSplitTargets } from '../server/document/tasks/structural-audit.mjs'
import { zipSync } from 'fflate'
import { mergeSectionColumns } from '../server/document/sections/section-columns.mjs'

test('fixed single-column conversion requires an explicit single-column request', () => {
  const single = { equalWidth: false, count: 1, items: [{ widthTwips: 8505 }], separator: false }
  assert.deepEqual(mergeSectionColumns(single, { count: 1, spacingTwips: 0 }),
    { equalWidth: true, count: 1, spacingTwips: 0, separator: false })
  assert.throws(() => mergeSectionColumns(single, { count: 2 }), /不能/)
  assert.throws(() => mergeSectionColumns({ equalWidth: false, explicit: true }, { count: 1 }), /不能/)
  assert.throws(() => mergeSectionColumns({ ...single, count: 2, items: [{ widthTwips: 3000 }, { widthTwips: 5000 }] }, { count: 1 }), /不能/)
})

for (const gutter of [undefined, 0, 240]) {
  test(`page settings preserve content with gutter=${gutter}`, () => {
    const source = paragraphDocument(['原文 English 123'])
    const result = applySectionOperations(source, [{
      sectionIndices: [0],
      page: { widthTwips: 11906, heightTwips: 16838, orientation: 'portrait' },
      margins: { top: 1501, left: 1800, ...(gutter === undefined ? {} : { gutter }) },
    }])
    const document = xml(unpack(result.bytes)['word/document.xml'])
    const margin = document.getElementsByTagNameNS(W, 'pgMar')[0]
    assert.equal(margin.getAttributeNS(W, 'top'), '1501')
    assert.equal(margin.getAttributeNS(W, 'left'), '1800')
    if (gutter !== undefined) assert.equal(margin.getAttributeNS(W, 'gutter'), String(gutter))
    assert.equal([...document.getElementsByTagNameNS(W, 't')].map(n => n.textContent).join(''), '原文 English 123')
  })
}

test('gutter-only edits retain the page settings', () => {
  const source = paragraphDocument(['仅修改装订线'])
  const result = applySectionOperations(source, [{ sectionIndices: [0], margins: { gutter: 120 } }])
  const document = xml(unpack(result.bytes)['word/document.xml'])
  assert.equal(document.getElementsByTagNameNS(W, 'pgMar')[0].getAttributeNS(W, 'gutter'), '120')
  assert.equal(document.getElementsByTagNameNS(W, 't')[0].textContent, '仅修改装订线')
})

test('equal columns change only the selected existing section and are independently audited', async () => {
  const page = '<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/>'
  const base = documentFixture(richParagraph('第一节原文', `<w:sectPr><w:type w:val="nextPage"/>${page}<w:cols w:num="2" w:equalWidth="0"><w:col w:w="3000" w:space="600"/><w:col w:w="5426"/></w:cols></w:sectPr>`) + paragraph('第二节原文'))
  const parts = unpack(base)
  parts['word/document.xml'] = Buffer.from(Buffer.from(parts['word/document.xml']).toString('utf8').replace('</w:sectPr></w:body>', '<w:pgNumType w:start="7"/><w:docGrid w:linePitch="300"/></w:sectPr></w:body>'))
  const source = zipSync(parts)
  const operation = {scope:'sections',sectionIndices:[1],columns:{count:2,spacingTwips:600,separator:true}}
  const audit = bytes => auditPlan(bytes, [{label:'第二节分栏',operations:[operation]}])
  assert.equal((await audit(source)).planTargetsVerified,false)
  const {bytes} = await format(source,[operation])
  const read = bytes => xml(unpack(bytes)['word/document.xml'])
  const sections = doc => [...doc.getElementsByTagNameNS(W,'sectPr')]
  const original = read(source), saved = read(bytes)
  const [first,second] = sections(saved)
  assert.equal(canonical(first),canonical(sections(original)[0]))
  const cols = second.getElementsByTagNameNS(W,'cols')[0]
  assert.deepEqual(['num','space','sep','equalWidth'].map(key=>cols.getAttributeNS(W,key)),['2','600','1','1'])
  assert.deepEqual([...second.childNodes].map(node=>node.localName),['pgSz','pgMar','pgNumType','cols','docGrid'])
  assert.equal((await audit(bytes)).planTargetsVerified,true)
  const revised = await format(bytes,[{...operation,columns:{spacingTwips:0,separator:false}}])
  const updated = sections(read(revised.bytes))[1].getElementsByTagNameNS(W,'cols')[0]
  assert.deepEqual(['num','space','sep'].map(key=>updated.getAttributeNS(W,key)),['2','0','0'])
  await assert.rejects(format(source,[{...operation,sectionIndices:[0]}]),/不等宽/)
  await assert.rejects(format(source,[{...operation,columns:{count:2,spacingTwips:9500}}]),/分栏版心/)
  await assert.rejects(format(bytes,[{scope:'sections',sectionIndices:[1],margins:{left:9900}}]),/分栏版心/)
  cols.parentNode.removeChild(cols)
  assert.equal(canonical(saved.documentElement),canonical(original.documentElement))
  for (const name of Object.keys(parts).filter(name=>name!=='word/document.xml')) assert.deepEqual(unpack(bytes)[name],parts[name])
})

test('split before the exact body paragraph, preserving cover layout, original text and other parts', async()=>{
  const source=documentFixture(paragraph('封面')+richParagraph('正文起点','<w:outlineLvl w:val="0"/>')+paragraph('正文内容'))
  const operation={scope:'splitSection',paragraphIndex:1,expectedText:'正文起点',columns:{count:2,spacingTwips:600,separator:true}}
  const {bytes}=await format(source,[operation])
  const read=bytes=>xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W,'body')[0]
  const before=read(source), after=read(bytes)
  const [cover,body]=after.getElementsByTagNameNS(W,'sectPr')
  const paragraphs=[...after.getElementsByTagNameNS(W,'p')]
  assert.equal(cover.parentNode.parentNode,paragraphs[0])
  assert.equal(canonical(cover),canonical(before.getElementsByTagNameNS(W,'sectPr')[0]))
  assert.equal(body.parentNode,after)
  assert.equal(body.getElementsByTagNameNS(W,'type')[0].getAttributeNS(W,'val'),'nextPage')
  const cols=body.getElementsByTagNameNS(W,'cols')[0]
  assert.deepEqual(['num','space','sep'].map(key=>cols.getAttributeNS(W,key)),['2','600','1'])
  assert.deepEqual(paragraphs.map(p=>p.textContent),['封面','正文起点','正文内容'])
  assert.equal((await auditPlan(bytes,[{label:'正文分节',operations:[operation]}])).planTargetsVerified,true)
  assert.equal((await auditPlan(source,[{label:'正文分节',operations:[operation]}])).planTargetsVerified,false)
  for(const [name,part] of Object.entries(unpack(source))) if(name!=='word/document.xml') assert.deepEqual(unpack(bytes)[name],part)
  await assert.rejects(format(source,[{...operation,expectedText:'其他段落'}]),/原文/)
  await assert.rejects(format(bytes,[operation]),/已有分节/)
  const withBreak=documentFixture(paragraph('封面')+richParagraph('正文起点','<w:pageBreakBefore/>'))
  await assert.rejects(format(withBreak,[operation]),/分页/)
})

test('split within a middle section preserves both neighbors and the original numbering start', async()=>{
  const page='<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/>'
  const source=documentFixture(richParagraph('前置节',`<w:sectPr>${page}<w:pgNumType w:fmt="lowerRoman"/></w:sectPr>`)+
    paragraph('正文前半')+paragraph('正文后半。')+richParagraph('正文末尾',`<w:sectPr>${page}<w:pgNumType w:fmt="decimal" w:start="7"/></w:sectPr>`)+paragraph('附录'))
  const op={scope:'splitSection',paragraphIndex:2,expectedText:'正文后半。',columns:{count:2,spacingTwips:500}}
  const read=bytes=>xml(unpack(bytes)['word/document.xml'])
  const sections=doc=>[...doc.getElementsByTagNameNS(W,'sectPr')]
  const original=read(source), {bytes,validation}=await format(source,[op]), saved=read(bytes)
  const before=sections(original), after=sections(saved)
  assert.equal(after.length,4)
  for(const [i,j] of [[0,0],[1,1],[2,3]])assert.equal(canonical(after[j]),canonical(before[i]))
  assert.equal(after[1].parentNode.parentNode.textContent,'正文前半')
  assert.equal(after[2].parentNode.parentNode.textContent,'正文末尾')
  assert.equal(after[2].getElementsByTagNameNS(W,'pgNumType')[0].hasAttributeNS(W,'start'),false)
  assert.equal(after[2].getElementsByTagNameNS(W,'pgNumType')[0].getAttributeNS(W,'fmt'),'decimal')
  assert.equal(saved.documentElement.textContent,original.documentElement.textContent)
  assert.deepEqual(validation.verifiedTargets,['section:2.start','section:2.columns.count','section:2.columns.spacingTwips'])
  assert.equal((await auditPlan(bytes,[{label:'正文后半',operations:[op]}])).planTargetsVerified,true)
  await assert.rejects(format(bytes,[op]),/已有分节/)
})

test('explicit unequal column dimensions round-trip and protect the text area', async()=>{
  const base=documentFixture(paragraph('正文前')+paragraph('正文后'))
  const columns={items:[{widthTwips:3000,spacingTwips:600},{widthTwips:5426}],separator:true}
  const op={scope:'sections',sectionIndices:[0],columns}
  const {bytes}=await format(base,[op])
  const doc=xml(unpack(bytes)['word/document.xml']), cols=doc.getElementsByTagNameNS(W,'cols')[0]
  assert.equal(cols.getAttributeNS(W,'equalWidth'),'0')
  assert.equal(cols.getAttributeNS(W,'sep'),'1')
  const [left,right]=cols.getElementsByTagNameNS(W,'col')
  assert.deepEqual([left.getAttributeNS(W,'w'),left.getAttributeNS(W,'space'),right.getAttributeNS(W,'w')],['3000','600','5426'])
  assert.equal(right.hasAttributeNS(W,'space'),false)
  const audit=async operation=>(await auditPlan(bytes,[{label:'逐栏回读',operations:[operation]}])).planTargetsVerified
  assert.equal(await audit(op),true)
  assert.equal(await audit({...op,columns:{items:[{widthTwips:5426,spacingTwips:600},{widthTwips:3000}]}}),false)
  assert.equal(await audit({...op,columns:{count:2}}),false)
  const withoutLine=await format(bytes,[{...op,columns:{separator:false}}])
  const lineAudit=await auditPlan(withoutLine.bytes,[{label:'保留逐栏尺寸',operations:[{...op,columns:{items:columns.items,separator:false}}]}])
  assert.equal(lineAudit.planTargetsVerified,true)
  const request='第1节是正文。正文设为不等宽双栏。\n正文设为不等宽分栏：栏宽 3000、5426 twips，栏距 600 twips。'
  assert.equal((await auditStructures(bytes,sectionSplitTargets(request)))[0].passed,true)
  assert.equal((await auditStructures(bytes,sectionSplitTargets(request.replace('双栏','三栏'))))[0].needsDecision,true)
  await assert.rejects(format(base,[{...op,columns:{items:[{widthTwips:100,spacingTwips:0},{widthTwips:100}]}}]),/版心/)
  await assert.rejects(format(bytes,[{scope:'sections',sectionIndices:[0],margins:{left:1500}}]),/版心/)
  await assert.rejects(format(base,[{...op,columns:{...columns,count:2}}]),/不能/)
  const split={scope:'splitSection',paragraphIndex:1,expectedText:'正文后',columns}
  const {bytes:separated}=await format(base,[split])
  assert.equal((await auditPlan(separated,[{label:'新节不等宽',operations:[split]}])).planTargetsVerified,true)
})

test('paper resize preserves a WPS explicit single column without treating it as a multi-column grid', async()=>{
  const parts=unpack(documentFixture(paragraph('保留文稿')))
  parts['word/document.xml']=Buffer.from(Buffer.from(parts['word/document.xml']).toString().replace('</w:sectPr>',
    '<w:cols w:equalWidth="0" w:num="1"><w:col w:w="9100"/></w:cols></w:sectPr>'))
  const source=zipSync(parts)
  const operation={scope:'sections',sectionIndices:[0],page:{widthTwips:11920,heightTwips:16840,orientation:'portrait'}}
  const {bytes}=await format(source,[operation])
  const cols=b=>xml(unpack(b)['word/document.xml']).getElementsByTagNameNS(W,'cols')[0]
  assert.equal(canonical(cols(bytes)),canonical(cols(source)))
  assert.equal((await auditPlan(bytes,[{label:'纸型',operations:[operation]}])).planTargetsVerified,true)
})
