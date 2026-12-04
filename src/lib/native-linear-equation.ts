// 仅作版面布局投影，绝不修改 SDK 文档树或公式的模型范围。
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const XML = 'http://www.w3.org/XML/1998/namespace'

const is = (node: any, ns: string, name: string): boolean => node?.namespaceUri === ns && node.localName === name
const plain = (node: any, name: string): boolean => is(node, M, name) && node.attributes.length === 0
const only = (node: any): any => (node?.children.length === 1 ? node.children[0] : undefined)

function val(node: any, ns: string, key: string): string | undefined {
  const [attr] = node.attributes
  return node.attributes.length === 1 && attr.namespaceUri === ns && attr.localName === key ? attr.value : undefined
}

export function linearEquation(node: any, paragraph: any, projected: any) {
  if (
    projected.truncated ||
    !plain(node, 'oMathPara') ||
    node.children.length !== 2 ||
    !paragraph.children.every((child: any) => child === node || child.kind === 'paragraphProperties')
  ) {
    return null
  }

  const [settings, equation] = node.children
  if (!plain(settings, 'oMathParaPr') || !plain(equation, 'oMath')) return null
  const jc = only(settings)
  const run = only(equation)
  const jcVal = jc ? val(jc, M, 'val') : undefined
  if (
    !is(jc, M, 'jc') ||
    jc.children.length ||
    !['left', 'right', 'center', 'centerGroup'].includes(jcVal ?? '') ||
    !plain(run, 'r') ||
    run.children.length !== 3
  ) {
    return null
  }

  const [math, word, literal] = run.children
  const sty = only(math)
  if (
    !plain(math, 'rPr') ||
    !is(sty, M, 'sty') ||
    sty.children.length ||
    val(sty, M, 'val') !== 'p' ||
    !is(word, W, 'rPr') ||
    word.attributes.length ||
    ![0, 2].includes(word.children.length) ||
    !is(literal, M, 't') ||
    (literal.attributes.length && val(literal, XML, 'space') !== 'preserve')
  ) {
    return null
  }

  const inherited = word.children.length === 0
  let color: string | undefined
  if (!inherited) {
    if (projected.expression.kind !== 'fallback') return null
    const [fonts, paint] = word.children
    if (
      !is(fonts, W, 'rFonts') ||
      fonts.children.length ||
      fonts.attributes.length !== 3 ||
      !['ascii', 'hAnsi', 'hint'].every((key) =>
        fonts.attributes.some(
          (attr: any) =>
            attr.namespaceUri === W &&
            attr.localName === key &&
            attr.value === (key === 'hint' ? 'eastAsia' : 'Cambria Math'),
        ),
      ) ||
      !is(paint, W, 'color') ||
      paint.children.length
    ) {
      return null
    }
    color = val(paint, W, 'val')
    if (!/^[\da-f]{6}$/iu.test(color ?? '')) return null
  }

  const text = only(literal)?.value
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text !== projected.fallbackText ||
    text.length > 512 ||
    /[\p{C}\p{M}\p{Bidi_Control}]/u.test(text)
  ) {
    return null
  }
  return { text, ...(color !== undefined ? { color } : {}), align: jcVal }
}

const HAN = /\p{Script=Han}/u
const OPENER = /[（(「『《【]/u
const CLOSER = /[）)」』》】、，。,.]/u
const canBreak = (prev: string, next?: string): boolean =>
  !next || prev === ' ' || (!OPENER.test(prev) && !CLOSER.test(next) && (HAN.test(prev) || HAN.test(next)))

function equationRuns(text: string, style: Record<string, any>): Array<{ text: string; runStyle: Record<string, any> }> {
  return (text.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu) ?? []).map((segment) => ({
    text: segment,
    runStyle: {
      ...style,
      fontFamily: HAN.test(segment) ? style.fontFamilyEastAsia || style.fontFamily : 'Cambria Math',
    },
  }))
}

export function linearEquationWidths(
  info: Record<string, any>,
  inherited: Record<string, any>,
  measure: (text: string, style: Record<string, any>) => number,
) {
  const style = { ...inherited, ...(info.color !== undefined ? { color: info.color } : {}), bold: false, italic: false }
  const width = (text: string) =>
    equationRuns(text, style).reduce((sum, run) => sum + measure(run.text, run.runStyle), 0)
  const chars = Array.from<string>(info.text)
  let start = 0
  let minimum = 0
  for (let i = 1; i <= chars.length; i++) {
    if (canBreak(chars[i - 1], chars[i])) {
      minimum = Math.max(minimum, width(chars.slice(start, i).join('')))
      start = i
    }
  }
  const maximum = width(info.text)
  return Number.isFinite(minimum) && Number.isFinite(maximum) && minimum > 0 && maximum > 0
    ? { minimum: Math.max(minimum, maximum / 8) + 2, maximum: Math.max(minimum, maximum) + 2 }
    : null
}

export function wrapLinearEquation(text: string, width: number, measure: (line: string) => number): string[] | null {
  if (!Number.isFinite(width) || width <= 0) return null
  const chars = Array.from(text)
  const lines: string[] = []
  let start = 0
  for (let i = 1, last = 0; i <= chars.length; i++) {
    const next = chars[i]
    const prev = chars[i - 1]
    if (!canBreak(prev, next)) continue
    const line = chars.slice(start, i).join('')
    const advance = measure(line)
    if (!Number.isFinite(advance) || advance < 0) return null
    if (advance <= width) {
      last = i
      continue
    }
    if (last === start || lines.length >= 7) return null
    lines.push(chars.slice(start, last).join(''))
    start = last
    i = last
  }
  if (start < chars.length) lines.push(chars.slice(start).join(''))
  return lines.length > 0 && lines.join('') === text ? lines : null
}

export function layoutLinearEquation(
  info: Record<string, any>,
  inherited: Record<string, any>,
  measure: (text: string, style: Record<string, any>) => number,
  metrics: (style: Record<string, any>) => { height: number; baseline: number },
  width: number,
  box: (x: number, y: number, w: number, h: number) => any,
) {
  const base = { ...inherited, ...(info.color !== undefined ? { color: info.color } : {}), bold: false, italic: false }
  const runs = (text: string) =>
    equationRuns(text, base).map(({ text: segment, runStyle }) => ({
      text: segment,
      runStyle,
      width: measure(segment, runStyle),
      ...metrics(runStyle),
    }))
  const lines = wrapLinearEquation(info.text, width - 2, (text) =>
    runs(text).reduce((sum, run) => sum + run.width, 0),
  )
  if (!lines) return null
  const measured = lines.map(runs)
  const widths = measured.map((line) => line.reduce((sum, item) => sum + item.width, 0))
  const widest = Math.max(...widths)
  let y = 0
  let firstBaseline = 0
  const items = measured.flatMap((line, i) => {
    const ascent = Math.max(...line.map((run) => run.baseline))
    const descent = Math.max(...line.map((run) => run.height - run.baseline))
    if (i === 0) firstBaseline = ascent
    let x = info.align === 'left' ? 0 : info.align === 'right' ? widest - widths[i] : (widest - widths[i]) / 2
    const out = line.map(({ text, runStyle, width: runWidth, height, baseline }) => {
      const leaf = {
        kind: 'text',
        text,
        runStyle,
        fontSizePt: runStyle.fontSizePt,
        box: box(x, y + ascent - baseline, runWidth, height),
        baseline,
      }
      x += runWidth
      return leaf
    })
    y += ascent + descent
    return out
  })
  return { kind: 'row', items, box: box(0, 0, widest, y), baseline: firstBaseline }
}
