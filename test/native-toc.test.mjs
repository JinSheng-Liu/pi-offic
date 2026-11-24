import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {prepareNativeToc,writeNativeToc,validateNativeToc} from '../server/document/native-toc.mjs'
import {prepareThreeLineTable,applyThreeLineTableOOXML,protectThreeLineTableWrite,validateThreeLineTable} from '../server/document/native-table-borders.mjs'
import {documentFixture,richParagraph,table} from './helpers/docx-fixture.mjs'
import {format,inspect} from '../server/engine.mjs'
import {unpack} from '../server/document/package.mjs'
import {zipSync} from 'fflate'

test('server creates a native directory without fabricating page numbers', async()=>{
 const source = documentFixture(richParagraph('第一章', '<w:outlineLvl w:val="0"/>') + richParagraph('保留正文'))
 const prepared = await prepareNativeToc(source, {mode:'insert',paragraphIndex:0})
 const output = writeNativeToc(prepared)
 assert.equal(validateNativeToc(prepared.bytes, output, prepared.headings).status, 'passed')
 const data = await inspect(output)
 assert.equal(data.tocs.length, 1)
 assert.deepEqual(data.paragraphs.map(p => p.text), ['第一章','第一章','保留正文'])
 const refreshed = await prepareNativeToc(output, {mode:'refresh',levels:2})
 assert.equal(validateNativeToc(refreshed.bytes, writeNativeToc(refreshed), refreshed.headings, 2).status, 'passed')
})
test('manual TOC replacement removes only matching contiguous entries',async()=>{
 const bytes=documentFixture(richParagraph('目录')+richParagraph('1. 章节甲')+richParagraph('2. 章节乙')+richParagraph('一、章节甲','<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/>')+richParagraph('保留正文')+richParagraph('二、章节乙','<w:pStyle w:val="Heading1"/><w:outlineLvl w:val="0"/>'))
 const prepared=await prepareNativeToc(bytes,{mode:'replace',indices:[1,2]})
 assert.deepEqual((await inspect(prepared.bytes)).paragraphs.map(p=>p.text),['目录','一、章节甲','保留正文','二、章节乙'])
 await assert.rejects(prepareNativeToc(bytes,{mode:'replace',indices:[3,4]}),/对应/)
 assert.throws(()=>validateNativeToc(prepared.bytes,prepared.bytes),/无效/)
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
 const {structuralTargets,auditStructures}=await import('../server/document/structural-audit.mjs')
 const {format}=await import('../server/engine.mjs')
 const source=documentFixture(richParagraph('问题\t形成原因\t影响')+richParagraph('甲\t乙\t丙'))
 const targets=await structuralTargets(source,'帮我整理这个文档')
 assert.equal(targets.length,1)
 assert.equal((await auditStructures(source,targets))[0].passed,false)
 const result=await format(source,[{scope:'tabularText',indices:[0,1]}])
 assert.equal((await auditStructures(result.bytes,targets))[0].passed,true)
 assert.deepEqual(await structuralTargets(source,'只检查，不要修改'),[])
})

test('three-line table preparation assigns a stable paragraph anchor and validates only editor output',()=>{
 const source=documentFixture(table([['表头一','表头二'],['内容一','内容二']]))
 const prepared=prepareThreeLineTable(source,0)
 assert.match(prepared.paraId,/^[0-9A-F]{8}$/)
 assert.throws(()=>validateThreeLineTable(prepared.bytes,prepared.bytes,0),/边框回读失败/)
 assert.throws(()=>prepareThreeLineTable(source,1),/目标不存在/)
})

test('three-line table OOXML fallback writes and validates a real three-line table',()=>{
 const source=documentFixture(table([['表头一','表头二'],['内容一','内容二']]))
 const prepared=prepareThreeLineTable(source,0)
 const output=applyThreeLineTableOOXML(prepared.bytes,0)
 const validation=validateThreeLineTable(prepared.bytes,output,0)
 assert.equal(validation.status,'passed')
 assert.doesNotThrow(()=>protectThreeLineTableWrite(prepared.bytes,output,0))
 const changed=unpack(output)
 changed['word/document.xml']=new TextEncoder().encode(new TextDecoder().decode(changed['word/document.xml']).replace('内容一','其他文字'))
 assert.throws(()=>protectThreeLineTableWrite(prepared.bytes,zipSync(changed),0),/受保护|正文/)
})
