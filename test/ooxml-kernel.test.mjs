import test from 'node:test'
import assert from 'node:assert/strict'
import { readOoxmlDocument } from '../server/document/ooxml-reader.mjs'
import { formatOoxmlParagraphs } from '../server/document/ooxml-format.mjs'
import { documentFixture, richParagraph } from './helpers/docx-fixture.mjs'
import { unpack, digest } from '../server/document/package.mjs'

test('OOXML kernel changes selected typography and retains unrelated parts and text', () => {
  const source = documentFixture(richParagraph('标题') + richParagraph('正文\t内容', '', '<w:b/>'))
  const output = formatOoxmlParagraphs(source, [{ indices: [1], op: { font: { name: '宋体', size: 12, color: '#001122' }, paragraph: { lineSpacingMultiple: 1.5 } } }])
  const before = readOoxmlDocument(source), after = readOoxmlDocument(output)
  assert.equal(after.text, before.text)
  assert.deepEqual(after.paragraphs[0].font, before.paragraphs[0].font)
  assert.equal(after.paragraphs[1].font.size, 12)
  assert.equal(after.paragraphs[1].font.bold, true)
  assert.equal(after.paragraphs[1].font.color, '#001122')
  assert.equal(after.paragraphs[1].runs[0].effectiveFonts.eastAsia, '宋体')
  assert.equal(after.paragraphs[1].effectivePPr.spacing.line, 360)
  const a = unpack(source), b = unpack(output)
  for (const name of Object.keys(a)) if (name !== 'word/document.xml') assert.equal(digest(a[name]), digest(b[name]))
})

test('range formatting retains tabs, breaks and the other characters', () => {
  const source = documentFixture(richParagraph('前\t目标\n后', '', '<w:i/>'))
  const output = formatOoxmlParagraphs(source, [{ indices: [0], op: { range: { start: 2, end: 4 }, font: { bold: true } } }])
  const after = readOoxmlDocument(output).paragraphs[0]
  assert.equal(after.text, '前\t目标\u000b后')
  assert.deepEqual(after.runs.map(r => [r.text, r.font.bold, r.font.italic]), [['前\t', false, true], ['目标', true, true], ['\u000b后', false, true]])
})
