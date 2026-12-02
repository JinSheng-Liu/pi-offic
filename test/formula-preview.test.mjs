import assert from 'node:assert/strict'
import test from 'node:test'
import { digest, unpack, xml, M, W } from '../server/document/package.mjs'
import { prepareFormulaPreview } from '../server/document/objects/formula-preview.mjs'
import { documentFixture } from './helpers/docx-fixture.mjs'
import { linearEquationWidths, layoutLinearEquation } from '../src/lib/native-linear-equation.mjs'

const text = 'A(观测量) = B(样本) + C(增量)  '
const run = `<m:r><m:rPr><m:sty m:val="p"/></m:rPr><w:rPr><w:rFonts w:hint="eastAsia" w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:color w:val="808080"/></w:rPr><m:t xml:space="preserve">${text}</m:t></m:r>`
const formula = (inner = run) => `<m:oMathPara xmlns:m="${M}"><m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr><m:oMath>${inner}</m:oMath></m:oMathPara>`
const fixture = content => documentFixture(`<w:p>${content}</w:p>`)
const main = 'word/document.xml'

test('local formula preview preserves literal text, font and color without changing source bytes', () => {
  const source = fixture(formula()), hash = digest(source)
  const preview = prepareFormulaPreview(source)
  assert.equal(preview.hash, hash)
  assert.deepEqual(preview.projected, [0])
  assert.equal(preview.unsupported, 0)
  const original = unpack(source), result = unpack(preview.bytes)
  const doc = xml(result[main])
  assert.equal(doc.getElementsByTagNameNS(W, 't')[0].textContent, text)
  assert.equal(doc.getElementsByTagNameNS(W, 't')[0].getAttribute('xml:space'), 'preserve')
  assert.equal(doc.getElementsByTagNameNS(W, 'rFonts')[0].getAttributeNS(W, 'hint'), 'eastAsia')
  assert.equal(doc.getElementsByTagNameNS(W, 'color')[0].getAttributeNS(W, 'val'), '808080')
  assert.equal(doc.getElementsByTagNameNS(W, 'jc')[0].getAttributeNS(W, 'val'), 'center')
  for (const path of Object.keys(original)) if (path !== main) assert.deepEqual(result[path], original[path])
  assert.equal(xml(original[main]).getElementsByTagNameNS(M, 'oMath')[0].textContent, text)
  assert.equal(digest(source), hash)
})

test('structured or ambiguous math is not converted to ordinary text', () => {
  for (const content of [formula(`<m:sSup><m:e>${run}</m:e></m:sSup>`), formula(run+run),
    formula(run.replace('808080','auto')), formula(run.replace('m:val="p"','m:val="i"')),
    '<w:bookmarkStart w:id="1" w:name="start"/>'+formula(), '<w:r><w:t>旁文</w:t></w:r>'+formula()]) {
    const source = fixture(content), preview = prepareFormulaPreview(source)
    assert.equal(preview.bytes, source)
    assert.deepEqual(preview.projected, [])
    assert.equal(preview.unsupported, 1)
  }
})

test('table measurement leaves space for a formula number without clipping the equation', () => {
  const equation = { text: 'alpha + beta + gamma + delta', color: '808080', align: 'left' }
  const style = { fontSizePt: 12, fontFamily: 'Cambria Math' }
  const measure = text => text.length * 6
  const widths = linearEquationWidths(equation, style, measure)
  assert.deepEqual(widths, { minimum: 38, maximum: equation.text.length * 6 + 2 })
  const width = 100 - measure('(5.1)')
  assert.ok(widths.minimum <= width && widths.maximum > width)
  const geometry = layoutLinearEquation(equation, style, measure, () => ({ height: 13, baseline: 10 }), width,
    (x, y, width, height) => ({ x, y, width, height }))
  assert.equal(geometry.items.map(item => item.text).join(''), equation.text)
  assert.ok(geometry.box.width <= width && geometry.box.height > 13)
})
