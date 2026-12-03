import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { xml } from '../package.mjs'

const require = createRequire(import.meta.url)
const svgNs = 'http://www.w3.org/2000/svg'
const xlinkNs = 'http://www.w3.org/1999/xlink'
const svgElements = new Set(['svg', 'g', 'defs', 'path', 'use', 'rect', 'line', 'polyline', 'polygon', 'circle', 'ellipse'])
let enginePromise

function engine() {
  return enginePromise ??= require('mathjax').init({
    loader: {
      require,
      paths: { xy: join(dirname(require.resolve('xypic/package.json')), 'build') },
      load: ['input/tex-base', 'output/svg', '[tex]/ams', '[tex]/textmacros', '[xy]/xypic'],
    },
    tex: {
      packages: ['base', 'ams', 'textmacros', 'xypic'],
      tags: 'none', maxMacros: 1000, maxBuffer: 12000,
      formatError(_jax, error) { throw error },
    },
    svg: { fontCache: 'local' },
  })
}

function groupEnd(text, start) {
  let depth = 0
  for (let index = start; index < text.length; index++) {
    if (text[index] === '\\' && /[{}\\]/u.test(text[index + 1] || '')) { index++; continue }
    if (text[index] === '{') depth++
    else if (text[index] === '}' && --depth === 0) return index + 1
  }
  return -1
}

function cellWithTrailingArrows(cell) {
  const commands = /\\ar\[[lrud]+\](?:\s*[\^_][+-]?\s*)/gu
  const arrows = []
  let node = '', from = 0
  for (const match of cell.matchAll(commands)) {
    const start = match.index + match[0].length
    const label = /^(?:\\[a-zA-Z]+|[a-zA-Z0-9])/u.exec(cell.slice(start))?.[0]
    const end = cell[start] === '{' ? groupEnd(cell, start) : label ? start + label.length : -1
    if (end < 0 || /[\^_]/u.test(cell.slice(end).trimStart()[0] || '')) return cell
    const arrow = match[0] + (label ? `{${label}}` : cell.slice(start, end))
    node += cell.slice(from, match.index)
    arrows.push(arrow)
    from = end
  }
  return arrows.length ? `${(node + cell.slice(from)).trim()} ${arrows.join(' ')}` : cell
}

function compatibleDiagram(tex) {
  const matrix = /\\xymatrix\s*\{/u.exec(tex)
  if (!matrix) return tex
  const open = matrix.index + matrix[0].length - 1
  const end = groupEnd(tex, open)
  if (end < 0) return tex
  const body = tex.slice(open + 1, end - 1)
  let depth = 0, start = 0, output = ''
  for (let index = 0; index < body.length; index++) {
    const ch = body[index], next = body[index + 1]
    if (!depth && (ch === '&' || ch === '\\' && next === '\\')) {
      const delimiter = ch === '&' ? '&' : '\\\\'
      output += cellWithTrailingArrows(body.slice(start, index)) + delimiter
      index += delimiter.length - 1
      start = index + 1
    } else if (ch === '\\' && /[{}&\\]/u.test(next || '')) index++
    else if (ch === '{') depth++
    else if (ch === '}') depth--
  }
  return tex.slice(0, open + 1) + output + cellWithTrailingArrows(body.slice(start)) + tex.slice(end - 1)
}

function imageSvg(markup) {
  const svg = markup.match(/<svg\b[\s\S]*<\/svg>/u)?.[0]?.replace(/\sdata-latex="[^"]*"/gu, '')
  if (!svg || svg.length > 300000 || !/<(?:path|use)\b/u.test(svg)) throw new Error('公式没有可绘制内容')
  const tree = xml(Buffer.from(svg))
  for (const node of tree.getElementsByTagName('*')) {
    if (node.namespaceURI !== svgNs || !svgElements.has(node.localName)) throw new Error('公式输出包含不支持的图形')
    for (const attribute of node.attributes) {
      if (/^on/iu.test(attribute.localName) || /url\s*\(/iu.test(attribute.value) ||
        (attribute.localName === 'href' && (node.localName !== 'use' ||
          ![null, xlinkNs].includes(attribute.namespaceURI) || !/^#[\w.-]+$/u.test(attribute.value)))) {
        throw new Error('公式输出包含不支持的引用')
      }
    }
  }
  const [, , width, height] = tree.documentElement.getAttribute('viewBox').trim().split(/\s+/u).map(Number)
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 120000)) throw new Error('公式尺寸无效')
  return { svg, width, height }
}

export async function renderDisplayMath(source, bounds) {
  const math = await engine()
  if (!math?.tex2svgPromise) throw new Error('公式渲染器未就绪')
  const tex = source.replace(/\\hspace\*(?=\{)/gu, '\\hspace')
  const convert = async value => imageSvg(math.startup.adaptor.outerHTML(await math.tex2svgPromise(value, { display: true })))
  let image
  try { image = await convert(tex) }
  catch (error) {
    const compatible = compatibleDiagram(tex)
    if (compatible === tex) throw error
    image = await convert(compatible)
  }
  const { svg, width, height } = image
  const scale = Math.min(bounds.fontSize / 1000, bounds.width / width, bounds.height / height)
  if (scale < 0.0075) throw new Error('公式超出版心可读尺寸')
  const { Resvg } = require('@resvg/resvg-js')
  const picture = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.ceil(width * scale * 5) },
    font: { loadSystemFonts: false },
  }).render().asPng()
  return { picture, width: width * scale, height: height * scale }
}
