import { zipSync } from 'fflate'
import { M, W, canonical, problem, unpack, xml } from '../package.mjs'
import { child, children } from '../ooxml-reader.mjs'
import { encodeXml } from '../word-parts.mjs'

const main = 'word/document.xml'
const is = (node, name, ns = M) => node?.localName === name && node.namespaceURI === ns
const mathChild = (node, name) => children(node).find(item => is(item, name))
const val = node => node?.getAttributeNS(M, 'val')
const delimiters = new Map([['(', ')'], ['[', ']']])
const plain = node => node && ![...node.attributes].some(a => a.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
const rowsOf = matrix => children(matrix).filter(node => is(node, 'mr'))
const empty = node => plain(node) && [...node.childNodes].every(child => child.nodeType === 3 && !child.nodeValue.trim())
const structural = node => plain(node) && [...node.childNodes].every(child => child.nodeType === 1 ||
  child.nodeType === 3 && !child.nodeValue.trim())
const make = (parent, name) => parent.ownerDocument.createElementNS(M, `m:${name}`)

function removeArrayMatrix(matrix) {
  const rows = rowsOf(matrix)
  const props = mathChild(matrix, 'mPr')
  if (!structural(matrix) || !structural(props) ||
      !children(props).every(node => ['baseJc','plcHide','mcs'].some(name => is(node,name))) ||
      !['on','1','true'].includes(val(mathChild(props,'plcHide'))) ||
      !rows.length || rows.length > 30 || children(matrix).length !== rows.length + 1 ||
      !rows.every(row => structural(row) && children(row).every(cell => is(cell,'e') && structural(cell))) ||
      new Set(rows.map(row => children(row).length)).size < 2) return false
  const plainText = node => [...node.getElementsByTagNameNS(M,'t')].map(text=>text.textContent).join('').trim()
  const parts = rows.map(row => children(row).filter(cell => !empty(cell)))
  if (!parts.every(cells => cells.length > 0 && (cells.length === 1
    ? /^.+?=.+$/su.test(plainText(cells[0]))
    : cells.length <= 3 && plainText(cells[0]) && /^=.+$/su.test(plainText(cells[1]))))) return false
  const array = make(matrix, 'eqArr')
  for (const cells of parts) {
    const line = make(matrix, 'e')
    for (const cell of cells) for (const node of children(cell)) line.appendChild(node.cloneNode(true))
    array.appendChild(line)
  }
  // 仅在明确属于多行等式的分段函数内去掉缺列空尾项。
  for (const nested of array.getElementsByTagNameNS(M,'m')) {
    const owner = nested.parentNode?.parentNode
    const settings = mathChild(owner,'dPr')
    const rows = rowsOf(nested), tail = rows.at(-1), slots = children(tail)
    if (is(owner,'d') && val(mathChild(settings,'begChr')) === '{' && val(mathChild(settings,'endChr')) === '' &&
        rows.length >= 3 && rows.slice(0,-1).every(row => children(row).length === 2 &&
          children(row).every(cell => is(cell,'e') && cell.textContent.trim())) &&
        plain(tail) && slots.length === 1 && is(slots[0],'e') && empty(slots[0]) &&
        [...tail.childNodes].every(node=>node===slots[0] || node.nodeType===3 && !node.nodeValue.trim())) nested.removeChild(tail)
  }
  const textOf = node => [...node.getElementsByTagNameNS(M,'t')].map(text=>text.textContent)
  if (JSON.stringify(textOf(matrix)) !== JSON.stringify(textOf(array))) return false
  matrix.parentNode.replaceChild(array,matrix)
  return true
}

function trailingPlaceholder(matrix) {
  const argument = matrix.parentNode, delimiter = argument?.parentNode, math = delimiter?.parentNode
  if (!is(argument, 'e') || children(argument).length !== 1 || !is(delimiter, 'd') ||
      !is(math, 'oMath') || !is(math.parentNode, 'oMathPara') || children(math).length !== 1) return
  const settings = mathChild(delimiter, 'dPr')
  const begin = val(mathChild(settings, 'begChr')), end = val(mathChild(settings, 'endChr'))
  if (!delimiters.has(begin) || delimiters.get(begin) !== end ||
      children(delimiter).length !== 2 || val(mathChild(settings, 'sepChr'))) return
  const props = mathChild(matrix, 'mPr'), columns = mathChild(props, 'mcs')
  if (!columns || !['on', '1', 'true'].includes(val(mathChild(props, 'plcHide')))) return
  const definitions = children(columns)
  const counts = definitions.map(column => Number(val(mathChild(mathChild(column, 'mcPr'), 'count'))))
  if (!definitions.every(column => is(column, 'mc')) || !counts.every(count => Number.isInteger(count) && count > 0 && count <= 32)) return
  const width = counts.reduce((total, count) => total + count, 0)
  const rows = rowsOf(matrix), last = rows.at(-1)
  if (width < 2 || width > 32 || rows.length < 3 || children(matrix).length !== rows.length + 1 || !plain(last)) return
  if (!rows.slice(0, -1).every(row => children(row).length === width &&
    children(row).every(cell => is(cell, 'e') && cell.textContent.trim()))) return
  const slots = children(last)
  if (slots.length !== 1 || !is(slots[0], 'e') || !plain(slots[0]) ||
      ![...slots[0].childNodes].every(node => node.nodeType === 3 && !node.nodeValue.trim()) ||
      ![...last.childNodes].every(node => node === slots[0] || node.nodeType === 3 && !node.nodeValue.trim())) return
  return last
}

function normalizeDisplay(math, counts) {
  for (const matrix of math.getElementsByTagNameNS(M, 'm')) {
    const row = trailingPlaceholder(matrix)
    if (!row) continue
    matrix.removeChild(row)
    counts.matrices++
  }
  for (const array of children(math).filter(node => is(node, 'eqArr'))) {
    const args = children(array).filter(node => is(node, 'e'))
    const final = args.at(-1)
    if (args.length < 3 || !empty(final) || children(array).at(-1) !== final ||
        !args.slice(0, -1).every(arg => children(arg).some(run => is(run, 'r') &&
          children(run).some(text => is(text, 't') && text.textContent === '&')))) continue
    array.removeChild(final)
    counts.arrays++
  }
  const matrix = mathChild(math,'m')
  if (matrix && children(math).length === 1 && removeArrayMatrix(matrix)) counts.arrays++
  for (const outer of children(math).filter(node => is(node, 'limLow'))) {
    const base = mathChild(outer, 'e'), annotation = mathChild(outer, 'lim')
    const inner = mathChild(base, 'limLow'), body = mathChild(inner, 'e'), brace = mathChild(inner, 'lim')
    const run = mathChild(brace, 'r'), glyph = mathChild(run, 't')
    if (![outer, base, inner, brace, run, glyph].every(plain) || children(outer).length !== 2 ||
        children(base).length !== 1 || children(inner).length !== 2 || !body?.textContent.trim() ||
        !annotation?.textContent.trim() || children(brace).length !== 1 || glyph?.textContent !== '⏟' ||
        !children(run).every(node => is(node, 't') || is(node, 'rPr'))) continue
    const group = make(base, 'groupChr'), props = make(base, 'groupChrPr')
    group.appendChild(props)
    for (const [name, value] of [['chr','⏟'], ['pos','bot'], ['vertJc','top']]) {
      const element = make(base, name)
      element.setAttributeNS(M, 'm:val', value)
      props.appendChild(element)
    }
    group.appendChild(body.cloneNode(true))
    base.replaceChild(group, inner)
    counts.braces++
  }
  for (const sup of math.getElementsByTagNameNS(M, 'sup')) {
    if (!is(sup.parentNode, 'sSup') || !structural(sup)) continue
    const runs = children(sup), [first, second] = runs
    if (runs.length !== 2 || !runs.every(run => is(run, 'r') && structural(run) &&
        children(run).every(node => is(node,'t') || is(node,'rPr')) &&
        children(run).filter(node => is(node,'t')).length === 1) ||
        mathChild(first, 't').textContent !== '*' || canonical(first) !== canonical(second)) continue
    mathChild(first, 't').textContent = '**'
    sup.removeChild(second)
    counts.stars++
  }
}

export function repairNativeMath(source, signal, { protectedPrefix = 0 } = {}) {
  const parts = unpack(source), document = xml(parts[main]), original = canonical(document.documentElement)
  const body = document.getElementsByTagNameNS(W, 'body')[0]
  const paragraphs = children(body).filter(node => is(node, 'p', W)).slice(protectedPrefix)
  const formulas = [...document.getElementsByTagNameNS(M, 'oMath')]
  const ordinal = new Map(formulas.map((node, index) => [node, index]))
  const counts = { matrices: 0, arrays: 0, braces: 0, stars: 0 }
  const repairs = []
  for (const paragraph of paragraphs) {
    signal?.throwIfAborted()
    if (child(child(paragraph, 'pPr'), 'pPrChange')) continue
    for (const display of children(paragraph).filter(node => is(node, 'oMathPara'))) {
      for (const math of children(display).filter(node => is(node, 'oMath'))) {
        const before = math.cloneNode(true), count = counts.matrices + counts.arrays + counts.braces + counts.stars
        normalizeDisplay(math, counts)
        if (count !== counts.matrices + counts.arrays + counts.braces + counts.stars) repairs.push({ index: ordinal.get(math), before, math })
      }
    }
  }
  if (!repairs.length) return { bytes: source, count: 0, counts }
  const bytes = encodeXml(document), readback = xml(bytes)
  const saved = readback.getElementsByTagNameNS(M, 'oMath')
  for (const { index, before, math } of repairs) {
    const formula = saved[index]
    if (!formula || canonical(formula) !== canonical(math)) throw problem('原生公式回读失败', 422)
    formula.parentNode.replaceChild(readback.importNode(before, true), formula)
  }
  if (original !== canonical(readback.documentElement)) throw problem('公式修复影响了非目标内容', 422)
  return { bytes: zipSync({ ...parts, [main]: bytes }), count: repairs.length, counts }
}
