import assert from 'node:assert/strict'
import test from 'node:test'
import { M, canonical, unpack, xml } from '../server/document/package.mjs'
import { repairNativeMath } from '../server/document/objects/native-matrix.mjs'
import { documentFixture } from './helpers/docx-fixture.mjs'

const value = n => `<m:e><m:r><m:t>${n}</m:t></m:r></m:e>`
const fullRow = (a, b) => `<m:mr>${value(a)}${value(b)}</m:mr>`
const dummy = '<m:mr><m:e/></m:mr>'
const matrix = (last, closing = ')', starting = '(') => `<w:p><m:oMathPara xmlns:m="${M}"><m:oMath><m:d><m:dPr><m:begChr m:val="${starting}"/><m:sepChr m:val=""/><m:endChr m:val="${closing}"/></m:dPr><m:e><m:m><m:mPr><m:plcHide m:val="on"/><m:mcs><m:mc><m:mcPr><m:count m:val="2"/></m:mcPr></m:mc></m:mcs></m:mPr>${fullRow('a','b')}${fullRow('c','d')}${last}</m:m></m:e></m:d></m:oMath></m:oMathPara></w:p>`
const matrices = source => [...xml(unpack(source)['word/document.xml']).getElementsByTagNameNS(M, 'm')]

test('原生矩阵仅移除缺列的末尾空占位，完整空行、有内容的行、分段函数和保护区保持不变', () => {
  const input = documentFixture(matrix(dummy) + matrix(dummy) +
    matrix('<m:mr><m:e/><m:e/></m:mr>') + matrix(`<m:mr>${value('e')}</m:mr>`) + matrix(dummy, '', '{'))
  const output = repairNativeMath(input, undefined, { protectedPrefix: 1 })
  assert.equal(output.count, 1)
  const after = matrices(output.bytes), before = matrices(input)
  assert.equal(after[1].getElementsByTagNameNS(M, 'mr').length,2)
  for (const index of [0, 2, 3, 4]) assert.equal(canonical(after[index]), canonical(before[index]))
  const repeat = repairNativeMath(output.bytes, undefined, { protectedPrefix: 1 })
  assert.equal(repeat.count,0)
  assert.equal(repeat.bytes,output.bytes)
})

test('下括号保留原表达式和注释，对齐式仅清理经过确认的末尾空项', () => {
  const display = content => `<w:p><m:oMathPara xmlns:m="${M}"><m:oMath>${content}</m:oMath></m:oMathPara></w:p>`
  const brace = '<m:limLow><m:e><m:limLow><m:e><m:r><m:t>x+y</m:t></m:r></m:e><m:lim><m:r><m:t>⏟</m:t></m:r></m:lim></m:limLow></m:e><m:lim><m:r><m:t>sum</m:t></m:r></m:lim></m:limLow>'
  const line = symbol => `<m:e><m:r><m:t>x</m:t></m:r><m:r><m:t>${symbol}</m:t></m:r><m:r><m:t>=1</m:t></m:r></m:e>`
  const array = (flag, last) => `<m:eqArr>${line(flag)}${line(flag)}${last}</m:eqArr>`
  const fixture = documentFixture(display(brace) + display(array('&amp;', '<m:e/>')) +
    display(array('+', '<m:e/>')) + display(array('&amp;', value('z'))))
  const output = repairNativeMath(fixture)
  assert.deepEqual(output.counts,{matrices:0,arrays:1,braces:1,stars:0})
  const formulas = bytes => [...xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(M,'oMath')]
  const before = formulas(fixture), after = formulas(output.bytes)
  assert.equal(after[0].getElementsByTagNameNS(M,'groupChr').length,1)
  assert.equal(after[0].textContent,'x+ysum')
  assert.equal(after[1].textContent,before[1].textContent)
  for (const index of [2,3]) assert.equal(canonical(after[index]),canonical(before[index]))
  assert.equal(repairNativeMath(output.bytes).bytes,output.bytes)
})

test('只将行宽不齐且每行都是等式的矩阵转换为原生等式数组', () => {
  const shape = source => `<w:p><m:oMathPara xmlns:m="${M}"><m:oMath><m:m><m:mPr><m:plcHide m:val="on"/></m:mPr>${source}</m:m></m:oMath></m:oMathPara></w:p>`
  const irregular = (b, third) => `${fullRow('x',b)}<m:mr>${value('y')}${value('=2')}${third}</m:mr>`
  const source = documentFixture(shape(irregular('=1',value(' if y>0'))) + shape(irregular('1',value('3'))) +
    shape(irregular('=1','<m:e><!-- preserve --></m:e>')))
  const fixed = repairNativeMath(source)
  assert.deepEqual(fixed.counts,{matrices:0,arrays:1,braces:0,stars:0})
  assert.equal(matrices(fixed.bytes).length,2)
  const math = xml(unpack(fixed.bytes)['word/document.xml']).getElementsByTagNameNS(M,'eqArr')[0]
  assert.equal(math.textContent,'x=1y=2 if y>0')
})

test('合并格式相同的双星号上标，不改变文字或其他格式', () => {
  const run = (value, style = 'p') => `<m:r><m:rPr><m:sty m:val="${style}"/></m:rPr><m:t>${value}</m:t></m:r>`
  const shape = (left,right) => `<w:p><m:oMathPara xmlns:m="${M}"><m:oMath><m:sSup>${value('V')}<m:sup>${left}${right}</m:sup></m:sSup></m:oMath></m:oMathPara></w:p>`
  const source = documentFixture(shape(run('*'),run('*')) + shape(run('*'),run('*','i')) + shape(run('*'),run('2')))
  const fixed = repairNativeMath(source)
  assert.equal(fixed.counts.stars,1)
  const formulas = bytes => [...xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(M,'sup')]
  const [first,...rest] = formulas(fixed.bytes)
  assert.equal(first.textContent,'**')
  assert.equal(first.getElementsByTagNameNS(M,'r').length,1)
  assert.deepEqual(rest.map(node=>canonical(node)),formulas(source).slice(1).map(node=>canonical(node)))
})
