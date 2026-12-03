import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutEquationStructure, projectEquationArray } from '../src/lib/native-equation-array.mjs'

const ns = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const math = (localName, ...children) => ({ id: localName, kind: 'generic', namespaceUri: ns, localName, attributes: [], children })
const mathText = value => math('t', { kind: 'textValue', value })
const run = value => math('r', mathText(value))
const attribute = (node, value) => ({ ...node, attributes: [{ namespaceUri: ns, localName: 'val', value }] })
const box = (x, y, width, height) => ({ x, y, width, height })

test('原生多行公式保留列对齐、双线体与上标，投影保留原始节点', () => {
  const styledC = math('r', math('rPr', attribute(math('scr'), 'double-struck'), attribute(math('sty'), 'p')), mathText('C'))
  const power = math('sSup', math('e', styledC), math('sup', run('5')))
  const source = math('oMath', math('eqArr',
    math('e', run('X'), run('&'), run('='), power, run('&'), run('R'), run('&'), run('=2')),
    math('e', run('XX'), run('&'), run('=1'), run('&'), run('SS'), run('&'), run('=3'))))
  const original = structuredClone(source)
  const projection = projectEquationArray(source, { sourceNodeId: 'formula', truncated: true })
  assert.equal(projection.sourceNodeId, 'formula')
  assert.equal(projection.truncated, false)
  assert.equal(projection.fallbackText, 'X =C5 R =2\nXX =1 SS =3')
  const [first, second] = projection.expression.rows
  assert.equal(first.length, 4)
  assert.equal(second.length, 4)
  const encoded = JSON.stringify(first[1])
  assert.match(encoded, /"kind":"script"/)
  assert.match(encoded, /"value":"ℂ"/u)
  const widths = [10, 24, 10, 18, 20, 18, 20, 18]
  const render = () => ({ kind: 'row', items: [], box: box(0, 0, widths.shift(), 12), baseline: 9 })
  const result = layoutEquationStructure(projection.expression, render, 12, box)
  const [top, bottom] = result.items
  assert.equal(top.items[1].box.x, bottom.items[1].box.x)
  assert.equal(top.items[3].box.x, bottom.items[3].box.x)
  assert.ok(bottom.box.y >= top.box.height)
  assert.deepEqual(source, original)
})

test('同一文本节点内的对齐符会拆列，显式字面字符保留', () => {
  const literal = math('r', math('rPr', math('lit')), mathText('A&B'))
  const source = math('oMath', math('eqArr', math('e', run('X&=1')), math('e', literal, run('&=2'))))
  const projection = projectEquationArray(source, { sourceNodeId: 'formula' })
  assert.equal(projection.fallbackText, 'X =1\nA&B =2')
  assert.deepEqual(projection.expression.rows.map(row => row.length), [2, 2])
  assert.equal(source.children[0].children[0].children[0].children[0].children[0].value, 'X&=1')
})

test('在拆分对齐符前限制公式树深度和文本大小', () => {
  let content = { kind: 'textValue', value: '&' }
  for (let i = 0; i < 100; i++) content = math('unexpected', content)
  const deep = math('oMath', math('eqArr', math('e', math('r', math('t', content)))))
  const long = math('oMath', math('eqArr', math('e', run('x'.repeat(5000)))))
  assert.equal(projectEquationArray(deep, {}), null)
  assert.equal(projectEquationArray(long, {}), null)
})

test('未知运算符保留编辑器现有预览，避免以缺字的投影替代', () => {
  const unsupported = math('acc', math('e', run('x')))
  const source = math('oMath', math('eqArr', math('e', unsupported)))
  assert.equal(projectEquationArray(source, {}), null)
})
