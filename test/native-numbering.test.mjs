import test from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, strFromU8, zipSync } from 'fflate'
import { applyNativeNumbering } from '../server/document/native-numbering.mjs'
import { documentFixture, paragraph, richParagraph } from './helpers/docx-fixture.mjs'
import { unpack, xml, W } from '../server/document/package.mjs'
import { readOoxmlDocument as readEditorDocument } from '../server/document/ooxml-reader.mjs'
import { formatChineseCounting } from '../shared/chinese-numbering.mjs'

const level = { numbering: 'ChineseCounting', formatString: [0, '、'], startingNumber: 1 }
const group = items => ({ levels: [level], items })
const item = (index, removePrefix) => ({ index, level: 0, ...(removePrefix ? { removePrefix } : {}) })
test('Chinese display fallback handles digit boundaries without implementing list counters', () => {
  for (const [number, text] of [[0,'零'],[10,'十'],[11,'十一'],[20,'二十'],[101,'一百零一'],[110,'一百一十'],[1001,'一千零一'],[10001,'一万零一'],[100000001,'一亿零一']]) {
    assert.equal(formatChineseCounting(number), text)
  }
})
function markers(bytes) {
  return readEditorDocument(bytes, { resolveListMarkers: true }).paragraphs.map(p => p.listMarker)
}

function firstListLevel(bytes) {
  const doc = xml(unpack(bytes)['word/numbering.xml'])
  return doc.getElementsByTagNameNS(W, 'lvlOverride')[0].getElementsByTagNameNS(W, 'lvl')[0]
}

test('converting a manual prefix does not introduce list indentation or a suffix tab', () => {
  const source = documentFixture(richParagraph('一、要求。正文继续。', '<w:ind w:firstLine="640"/>'))
  const result = applyNativeNumbering(source, { groups: [group([item(0, '一、')])] })
  const level = firstListLevel(result.bytes)
  assert.equal(level.getElementsByTagNameNS(W, 'ind').length, 0)
  assert.equal(level.getElementsByTagNameNS(W, 'tabs').length, 0)
  assert.equal(level.getElementsByTagNameNS(W, 'suff')[0]?.getAttributeNS(W, 'val'), 'nothing')
  assert.deepEqual(readEditorDocument(result.bytes).paragraphs[0].paragraph,
    readEditorDocument(source).paragraphs[0].paragraph)
})

test('conversion keeps the exact whitespace after the manual marker', () => {
  for (const gap of [' ', '　', '\t']) {
    const source = documentFixture(richParagraph(`一、${gap}要求。`))
    const result = applyNativeNumbering(source, { groups: [group([item(0, `一、${gap}`)])] })
    assert.equal(readEditorDocument(result.bytes).paragraphs[0].text, `${gap}要求。`)
  }
})

test('automatic marker inherits the manual prefix character style', () => {
  const source = documentFixture(richParagraph(
    '一、加粗条款。',
    '',
    '<w:rFonts w:ascii="黑体" w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/>',
  ))
  const result = applyNativeNumbering(source, { groups: [group([item(0, '一、')])] })
  const level = firstListLevel(result.bytes)
  const rPr = level.getElementsByTagNameNS(W, 'rPr')[0]
  assert.equal(rPr.getElementsByTagNameNS(W, 'b').length, 1)
  assert.equal(rPr.getElementsByTagNameNS(W, 'sz')[0].getAttributeNS(W, 'val'), '32')
  assert.equal(rPr.getElementsByTagNameNS(W, 'rFonts')[0].getAttributeNS(W, 'eastAsia'), '黑体')
})

test('native numbering converts Chinese prefixes, restarts attachments and preserves mixed prose', () => {
  const source = documentFixture(
    '<w:p><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>一、要求。</w:t></w:r><w:r><w:t>正文不能改成标题。</w:t></w:r></w:p>' +
    paragraph('三、另一个要求') + paragraph('附件') + paragraph('一、附件标题') + paragraph('二、附件要求'))
  const result = applyNativeNumbering(source, { groups: [
    group([item(0, '一、'), item(1, '三、')]),
    group([item(3, '一、'), item(4, '二、')]),
  ] })
  const data = readEditorDocument(result.bytes)
  assert.equal(data.paragraphs[0].text, '要求。正文不能改成标题。')
  assert.equal(data.paragraphs[0].runs[0].font.bold, true)
  assert.equal(data.paragraphs[0].runs.at(-1).font.bold, false)
  assert.equal(data.paragraphs[2].text, '附件')
  const doc = xml(unpack(result.bytes)['word/document.xml'])
  const ps = [...Array.from(doc.getElementsByTagNameNS(W, 'p'))]
  const numId = index => ps[index].getElementsByTagNameNS(W, 'numId')[0]?.getAttributeNS(W, 'val')
  assert.equal(numId(0), numId(1))
  assert.equal(numId(3), numId(4))
  assert.notEqual(numId(0), numId(3))
  assert.equal(numId(2), undefined)
  assert.equal(ps[0].getElementsByTagNameNS(W, 'pStyle').length, 0)
  assert.equal(ps[0].getElementsByTagNameNS(W, 'outlineLvl').length, 0)
  const numbering = xml(unpack(result.bytes)['word/numbering.xml'])
  assert.equal([...numbering.getElementsByTagNameNS(W, 'numFmt')].filter(n => n.getAttributeNS(W, 'val') === 'chineseCounting').length, 2)
  assert.equal(result.affected, 4)
  assert.deepEqual(markers(result.bytes), ['一、', '二、', undefined, '一、', '二、'])
})

test('native multilevel numbering can be extended after reopen', () => {
  const result = applyNativeNumbering(documentFixture(paragraph('绪论') + paragraph('背景') + paragraph('方法')), {
    groups: [{ levels: [
      { numbering: 'Arabic', formatString: [0, '.'] },
      { numbering: 'Arabic', formatString: [0, '.', 1] },
    ], items: [{ index: 0, level: 0 }, { index: 1, level: 1 }, { index: 2, level: 0 }] }],
  })
  assert.deepEqual(markers(result.bytes), ['1.', '1.1', '2.'])
  const parts = unpack(result.bytes)
  parts['word/document.xml'] = strToU8(strFromU8(parts['word/document.xml']).replace('<w:sectPr>', paragraph('新章节') + '<w:sectPr>'))
  const extended = applyNativeNumbering(zipSync(parts), {groups:[{ levels:[
    {numbering:'Arabic',formatString:[0,'.']}, {numbering:'Arabic',formatString:[0,'.',1]},
  ],items:[0,1,0,0].map((level,index) => ({level,index})) }]})
  assert.deepEqual(markers(extended.bytes), ['1.','1.1','2.','3.'])
})

test('native numbering refuses ambiguous deletion, duplicate targets and incomplete existing lists', () => {
  const source = documentFixture(paragraph('一、标题') + paragraph('二、正文'))
  assert.throws(() => applyNativeNumbering(source, { groups: [group([item(0, '二、')])] }), /前缀/)
  assert.throws(() => applyNativeNumbering(source, { groups: [group([item(0), item(0)])] }), /重复/)
  assert.throws(() => applyNativeNumbering(source, { groups: [group([item(0, '一、标题')])] }), /前缀/)
  const numbered = applyNativeNumbering(source, { groups: [group([item(0, '一、'), item(1, '二、')])] })
  assert.throws(() => applyNativeNumbering(numbered.bytes, { groups: [group([item(0)])] }), /已有.*列表/)
  const controller = new AbortController()
  controller.abort()
  assert.throws(() => applyNativeNumbering(source, { groups: [group([item(0)])] }, controller.signal), /abort/i)
})

test('complete existing lists can be reformatted without duplicate list definitions', () => {
  const first = applyNativeNumbering(documentFixture(paragraph('甲') + paragraph('乙')), { groups: [group([item(0), item(1)])] })
  const changed = applyNativeNumbering(first.bytes, { groups: [{
    levels: [{ numbering: 'ChineseCounting', formatString: ['（', 0, '）'], startingNumber: 3 }],
    items: [item(0), item(1)],
  }] })
  assert.deepEqual(markers(changed.bytes), ['（三）', '（四）'])
  const numbering = xml(unpack(changed.bytes)['word/numbering.xml'])
  assert.equal(numbering.getElementsByTagNameNS(W, 'num').length, 1)
})
