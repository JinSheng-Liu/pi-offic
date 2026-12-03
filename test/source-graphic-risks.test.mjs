import assert from 'node:assert/strict'
import test from 'node:test'
import { M, unpack, xml } from '../server/document/package.mjs'
import { inspectSourceGraphicRisks } from '../server/document/objects/source-graphic-risks.mjs'
import { documentFixture, escapeXml, paragraph } from './helpers/docx-fixture.mjs'

test('only reports coordinate streams with math labels and tabular marker sequences', () => {
  const coords = '(0,-1.2)(2,8) 0.2419.923 (+1,-2.4)(1.7,2.4)(0,1)'
  const withMath = text => `<w:p><w:r><w:t>${escapeXml(text)}</w:t></w:r><m:oMath xmlns:m="${M}"><m:r><m:t>x</m:t></m:r></m:oMath></w:p>`
  const source = documentFixture([paragraph('SSS'), paragraph('&'), paragraph('AAA'), paragraph('Narrative'),
    withMath(coords), withMath(coords+' are five samples.'), paragraph(coords), withMath('(0,1)(0,2)')].join(''))
  assert.deepEqual(inspectSourceGraphicRisks(xml(unpack(source)['word/document.xml'])), [
    {blockIndex:0,kind:'table-fragment'}, {blockIndex:4,kind:'coordinate-stream'},
  ])
})
