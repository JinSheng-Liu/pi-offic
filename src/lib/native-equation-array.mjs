import { projectOmmlEquation } from '@docx-editor.dev/core/store'

const NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const math = (node, name) => node?.namespaceUri === NS && node.localName === name
const child = (node, name) => node.children.find(item => math(item, name))
const children = (node, name) => node.children.filter(item => math(item, name))
const value = node => node?.attributes.find(attribute => attribute.namespaceUri === NS && attribute.localName === 'val')?.value
const text = node => node.kind === 'textValue' ? node.value : node.children.map(text).join('')
const doubleStruckExceptions = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' }
function doubleStruck(text) {
  return text.replace(/[A-Za-z0-9]/g, character => {
    const code = character.codePointAt(0)
    const offset = code >= 97 ? 0x1d552 - 97 : code >= 65 ? 0x1d538 - 65 : 0x1d7d8 - 48
    return doubleStruckExceptions[character] ?? String.fromCodePoint(code + offset)
  })
}

function arrayColumns(row) {
  const columns = [[]]
  // 奇数标记给出对齐点，偶数标记分隔独立的对齐组。保留空列避免后续组错位。
  for (const node of row.children) {
    if (math(node, 'argPr')) continue
    const literal = math(node, 'r') && child(node, 't')
    const props = literal && child(node, 'rPr')
    const literalText = props && ['lit', 'nor'].some(name => {
      const setting = child(props, name)
      return setting && !['off', '0', 'false'].includes(value(setting))
    })
    if (!literal || literalText || children(node, 't').length !== 1 ||
      literal.children.length !== 1 || literal.children[0].kind !== 'textValue' ||
      !literal.children[0].value.includes('&')) {
      columns.at(-1).push(node)
      continue
    }
    const fragments = literal.children[0].value.split('&')
    for (const [index, value] of fragments.entries()) {
      if (index) columns.push([])
      if (!value) continue
      const part = { ...literal, children: [{ ...literal.children[0], value }] }
      columns.at(-1).push({ ...node, children: node.children.map(item => item === literal ? part : item) })
    }
  }
  return columns
}

export function projectEquationArray(node, original) {
  const equation = math(node, 'oMathPara')
    ? children(node, 'oMath').length === 1 && child(node, 'oMath')
    : node
  if (!math(equation, 'oMath') || equation.children.length !== 1) return null
  const [array] = equation.children
  if (!math(array, 'eqArr')) return null
  const stack = [[array, 0]]
  let visited = 0, textLength = 0
  while (stack.length) {
    if (++visited > 4096) return null
    const [item, depth] = stack.pop()
    if (depth > 24) return null
    if (item.kind === 'textValue' && (textLength += item.value.length) > 4096) return null
    for (const nested of item.children ?? []) stack.push([nested, depth + 1])
  }
  const rows = children(array, 'e').map(arrayColumns)
  if (!rows.length || rows.length > 48 || rows.some(row => row.length > 32)) return null
  const literal = value => ({ kind: 'text', value, format: { mathStyle: 'p' } })
  const row = items => ({ kind: 'row', items })
  const project = nodes => {
    const ordinary = projectOmmlEquation({ ...equation, children: nodes })
    if (ordinary && !ordinary.truncated && !hasFallback(ordinary.expression)) return ordinary.expression
    return row(nodes.map(piece))
  }
  const argument = node => project(node?.children.filter(item => !math(item, 'argPr')) ?? [])
  function piece(node) {
    const property = name => value(child(child(node, `${node.localName}Pr`) ?? node, name))
    if (math(node, 'r') && property('scr') === 'double-struck' && child(node, 't')) {
      return literal(doubleStruck(text(child(node, 't'))))
    }
    if (math(node, 'd')) {
      const args = children(node, 'e').map(argument)
      const separator = property('sepChr') ?? '|'
      const body = row(args.flatMap((arg, i) => i && separator ? [literal(separator), arg] : [arg]))
      return { kind: 'studioDelimiter', body, open: property('begChr') ?? '(', close: property('endChr') ?? ')', grow: !['0', 'false', 'off'].includes(property('grow')) }
    }
    if (math(node, 'm')) {
      const specs = child(child(node, 'mPr') ?? node, 'mcs')
      const align = (specs ? children(specs, 'mc') : []).flatMap(column => {
        const props = child(column, 'mcPr')
        return Array(Math.min(32, Math.max(1, Math.trunc(Number(value(props && child(props, 'count')))) || 1)))
          .fill(value(props && child(props, 'mcJc')) ?? 'center')
      })
      return { kind: 'studioGrid', rows: children(node, 'mr').map(line => children(line, 'e').map(argument)), align }
    }
    if (math(node, 'limUpp') || math(node, 'limLow')) {
      return { kind: 'studioLimit', base: argument(child(node, 'e')), limit: argument(child(node, 'lim')), upper: math(node, 'limUpp') }
    }
    if (['sSub', 'sSup', 'sSubSup'].some(name => math(node, name))) {
      const subscript = child(node, 'sub'), superscript = child(node, 'sup')
      return { kind: 'script', base: argument(child(node, 'e')),
        ...(subscript && { subscript: argument(subscript) }),
        ...(superscript && { superscript: argument(superscript) }) }
    }
    if (math(node, 'f') && [undefined, 'bar'].includes(property('type'))) {
      return { kind: 'fraction', numerator: argument(child(node, 'num')), denominator: argument(child(node, 'den')) }
    }
    return projectOmmlEquation({ ...equation, children: [node] })?.expression ?? { kind: 'fallback', text: text(node) }
  }
  const columns = Math.max(...rows.map(line => line.length))
  const align = Array.from({ length: columns }, (_, index) => columns === 1 ? 'center' : index % 2 ? 'left' : 'right')
  const expression = { kind: 'studioGrid', rows: rows.map(line => line.map(project)), align, equationArray: true }
  if (hasFallback(expression)) return null
  const fallbackText = rows.map(line => line.map(cell => cell.map(text).join('')).join(' ')).join('\n')
  return { ...original, expression, fallbackText, truncated: false, studioArray: true }
}

function hasFallback(expression) {
  if (!expression || typeof expression !== 'object') return false
  if (expression.kind === 'fallback') return true
  return Object.values(expression).some(hasFallback)
}

export function layoutEquationStructure(expression, render, fontSize, box) {
  const { kind } = expression
  const group = (items, width, height, baseline) => ({ kind: 'row', items, box: box(0, 0, width, height), baseline })
  const place = (item, x, y) => ({ ...item, box: box(x, y, item.box.width, item.box.height) })
  const glyph = (value, scale = 1) => render({ kind: 'text', value, format: { mathStyle: 'p' } }, scale)
  if (kind === 'studioDelimiter') {
    const body = render(expression.body)
    const scale = expression.grow ? Math.max(1, body.box.height / render({ kind: 'text', value: '(', format: { mathStyle: 'p' } }).box.height) : 1
    const opening = expression.open && glyph(expression.open, scale)
    const closing = expression.close && glyph(expression.close, scale)
    let x = 0
    const items = [opening, body, closing].filter(Boolean)
    const height = Math.max(...items.map(item => item.box.height))
    const placed = items.map(item => {
      const result = place(item, x, (height - item.box.height) / 2)
      x += item.box.width
      return result
    })
    return group(placed, x, height, (height - body.box.height) / 2 + body.baseline)
  }
  if (kind === 'studioLimit') {
    const base = render(expression.base), limit = render(expression.limit, 0.7)
    const gap = fontSize * 0.08
    const width = Math.max(base.box.width, limit.box.width)
    const baseY = expression.upper ? limit.box.height + gap : 0
    const limitY = expression.upper ? 0 : base.box.height + gap
    return group([place(base, (width - base.box.width) / 2, baseY), place(limit, (width - limit.box.width) / 2, limitY)],
      width, base.box.height + gap + limit.box.height, baseY + base.baseline)
  }
  const rows = expression.rows.map(row => row.map(cell => render(cell)))
  const columns = Math.max(0, ...rows.map(row => row.length))
  const widths = Array.from({ length: columns }, (_, index) => Math.max(...rows.map(row => row[index]?.box.width ?? 0)))
  let width = 0
  const positions = widths.map((column, i) => {
    if (i) width += fontSize * (expression.equationArray ? (i % 2 ? 0.15 : 0.85) : 0.55)
    const x = width
    width += column
    return x
  })
  let height = 0, firstBaseline = 0
  const items = rows.map((row, i) => {
    const ascent = Math.max(fontSize * 0.65, ...row.map(item => item.baseline))
    const descent = Math.max(fontSize * 0.15, ...row.map(item => item.box.height - item.baseline))
    const cells = row.map((item, j) => {
      const slack = widths[j] - item.box.width
      const align = expression.align[j] ?? 'center'
      return place(item, positions[j] + (align === 'left' ? 0 : align === 'right' ? slack : slack / 2), ascent - item.baseline)
    })
    if (!i) firstBaseline = ascent
    const line = place(group(cells, width, ascent + descent, ascent), 0, height)
    height += ascent + descent + (i + 1 < rows.length ? fontSize * 0.12 : 0)
    return line
  })
  const geometry = group(items, width, height, expression.equationArray ? firstBaseline : height / 2 + fontSize * 0.22)
  return expression.equationArray ? { ...geometry, studioArray: true } : geometry
}

export function fitEquationArray(projection, style, width, measure) {
  const span = measure(projection, style)
  if (width <= 0 || span.geometry.box.width <= width) return span
  const fontSizePt = style.fontSizePt * width / span.geometry.box.width * 0.96
  if (fontSizePt < 6) return span
  return measure(projection, { ...style, fontSizePt })
}
