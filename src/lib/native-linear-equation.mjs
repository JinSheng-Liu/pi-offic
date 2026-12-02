// Layout projection only: never change the SDK document tree or the equation's model range.
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const XML = 'http://www.w3.org/XML/1998/namespace'
const is = (n, ns, name) => n?.namespaceUri === ns && n.localName === name
const plain = (n, name) => is(n, M, name) && n.attributes.length === 0
const only = n => n?.children.length === 1 ? n.children[0] : undefined
function val(n, ns, key) {
  const [a] = n.attributes
  return n.attributes.length === 1 && a.namespaceUri === ns && a.localName === key ? a.value : undefined
}

export function linearEquation(node, paragraph, projected) {
  if (projected.truncated || !plain(node, 'oMathPara') || node.children.length !== 2 ||
    !paragraph.children.every(n => n === node || n.kind === 'paragraphProperties')) return null
  const [settings, equation] = node.children
  if (!plain(settings, 'oMathParaPr') || !plain(equation, 'oMath')) return null
  const jc = only(settings), run = only(equation)
  if (!is(jc, M, 'jc') || jc.children.length || !['left', 'right', 'center', 'centerGroup'].includes(val(jc, M, 'val')) ||
    !plain(run, 'r') || run.children.length !== 3) return null
  const [math, word, literal] = run.children, sty = only(math)
  if (!plain(math, 'rPr') || !is(sty, M, 'sty') || sty.children.length || val(sty, M, 'val') !== 'p' ||
    !is(word, W, 'rPr') || word.attributes.length || ![0,2].includes(word.children.length) || !is(literal, M, 't') ||
    literal.attributes.length && val(literal, XML, 'space') !== 'preserve') return null
  const inherited=word.children.length===0
  let color
  if(!inherited){
    if(projected.expression.kind!=='fallback')return null
    const [fonts,paint]=word.children
    if (!is(fonts,W,'rFonts')||fonts.children.length||fonts.attributes.length!==3||
      !['ascii','hAnsi','hint'].every(key=>fonts.attributes.some(a=>a.namespaceUri===W&&a.localName===key&&
        a.value===(key==='hint'?'eastAsia':'Cambria Math')))||!is(paint,W,'color')||paint.children.length)return null
    color=val(paint,W,'val')
    if(!/^[\da-f]{6}$/iu.test(color??''))return null
  }
  const text=only(literal)?.value
  if(typeof text!=='string'||!text.trim()||text!==projected.fallbackText||
    text.length>512||/[\p{C}\p{M}\p{Bidi_Control}]/u.test(text))return null
  return {text,...(color!==undefined&&{color}),align:val(jc,M,'val')}
}

const han = /\p{Script=Han}/u
const opener = /[（(「『《【]/u
const closer = /[）)」』》】、，。,.]/u
const canBreak = (prev, next) => !next || prev === ' ' || !opener.test(prev) && !closer.test(next) && (han.test(prev) || han.test(next))

function equationRuns(text, style) {
  return text.match(/\p{Script=Han}+|[^\p{Script=Han}]+/gu).map(text => ({text, runStyle:{
    ...style, fontFamily:han.test(text) ? style.fontFamilyEastAsia || style.fontFamily : 'Cambria Math',
  }}))
}

export function linearEquationWidths(info, inherited, measure) {
  const style={...inherited,...(info.color!==undefined&&{color:info.color}),bold:false,italic:false}
  const width=text=>equationRuns(text,style).reduce((sum,r)=>sum+measure(r.text,r.runStyle),0)
  const chars=Array.from(info.text)
  let start=0, minimum=0
  for(let i=1;i<=chars.length;i++)if(canBreak(chars[i-1],chars[i])){
    minimum=Math.max(minimum,width(chars.slice(start,i).join('')))
    start=i
  }
  const maximum=width(info.text)
  return Number.isFinite(minimum)&&Number.isFinite(maximum)&&minimum>0&&maximum>0
    ? {minimum:Math.max(minimum,maximum/8)+2,maximum:Math.max(minimum,maximum)+2}:null
}
export function wrapLinearEquation(text, width, measure) {
  if (!Number.isFinite(width) || width <= 0) return null
  const chars = Array.from(text), lines = []
  let start = 0
  for (let i = 1, last = 0; i <= chars.length; i++) {
    const next = chars[i], prev = chars[i - 1]
    const boundary = canBreak(prev, next)
    if (!boundary) continue
    const line = chars.slice(start, i).join('')
    const advance = measure(line)
    if (!Number.isFinite(advance) || advance < 0) return null
    if (advance <= width) { last = i; continue }
    if (last === start || lines.length >= 7) return null
    lines.push(chars.slice(start, last).join(''))
    start = last
    i = last
  }
  if (start < chars.length) lines.push(chars.slice(start).join(''))
  return lines.length > 0 && lines.join('') === text ? lines : null
}

export function layoutLinearEquation(info, inherited, measure, metrics, width, box) {
  // Use the explicit Cambria face for Western math and the inherited East Asian face for CJK.
  const base = { ...inherited, ...(info.color!==undefined&&{color:info.color}), bold: false, italic: false }
  const runs = text => equationRuns(text,base).map(({text,runStyle})=>
    ({text,runStyle,width:measure(text,runStyle),...metrics(runStyle)}))
  const lines = wrapLinearEquation(info.text, width - 2, text => runs(text).reduce((sum, run) => sum + run.width, 0))
  if (!lines) return null
  const measured = lines.map(runs), widths = measured.map(r => r.reduce((sum, item) => sum + item.width, 0))
  const widest = Math.max(...widths)
  let y = 0, firstBaseline = 0
  const items = measured.flatMap((line, i) => {
    const ascent = Math.max(...line.map(r => r.baseline)), descent = Math.max(...line.map(r => r.height - r.baseline))
    if (i === 0) firstBaseline = ascent
    let x = info.align === 'left' ? 0 : info.align === 'right' ? widest - widths[i] : (widest - widths[i]) / 2
    const out = line.map(({ text, runStyle, width, height, baseline }) => {
      const leaf = { kind: 'text', text, runStyle, fontSizePt: runStyle.fontSizePt, box: box(x, y + ascent - baseline, width, height), baseline }
      x += width
      return leaf
    })
    y += ascent + descent
    return out
  })
  return { kind: 'row', items, box: box(0, 0, widest, y), baseline: firstBaseline }
}
