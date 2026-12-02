import { formatChineseCounting } from '../../../shared/chinese-numbering.mjs'
import { W } from '../package.mjs'

const children = (node, name) => Array.from(node?.childNodes || []).filter(n => n.namespaceURI === W && n.localName === name)
const value = (node, name = 'val') => node?.getAttributeNS(W, name) || undefined

function label(number, format) {
  if (format === 'chineseCounting') return formatChineseCounting(number)
  if (/^(upper|lower)Letter$/.test(format)) {
    const text = String.fromCharCode(65 + (number - 1) % 26).repeat(Math.ceil(number / 26))
    return format === 'lowerLetter' ? text.toLowerCase() : text
  }
  if (/^(upper|lower)Roman$/.test(format) && number <= 3999) {
    let text = ''
    for (const [amount, numeral] of [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]) {
      text += numeral.repeat(Math.floor(number / amount))
      number %= amount
    }
    return format === 'lowerRoman' ? text.toLowerCase() : text
  }
  return String(number)
}

// Resolves supported native list definitions for cached directory labels.
export function createListMarkerReader(root) {
  const definitions = new Map(children(root, 'abstractNum').map(n => [value(n, 'abstractNumId'), n]))
  const lists = new Map(children(root, 'num').map(n => [value(n, 'numId'), n]))
  const counters = new Map()
  const levelAt = (list, index) => {
    const override = children(list, 'lvlOverride').find(n => Number(value(n, 'ilvl')) === index)
    const definition = definitions.get(value(children(list, 'abstractNumId')[0]))
    const level = children(override, 'lvl')[0] || children(definition, 'lvl').find(n => Number(value(n, 'ilvl')) === index)
    return { level, start: Number(value(children(override, 'startOverride')[0]) ?? value(children(level, 'start')[0]) ?? 1) }
  }
  return numbering => {
    const list = lists.get(String(numbering?.numId?.val))
    const index = Number(numbering?.ilvl?.val ?? 0)
    if (!list || index < 0 || index > 8) return
    const { level, start } = levelAt(list, index)
    if (!level) return
    const state = counters.get(list) || []
    counters.set(list, state)
    state[index] = (state[index] ?? start - 1) + 1
    for (let i = index + 1; i < state.length; i++) {
      const restart = value(children(levelAt(list, i).level, 'lvlRestart')[0])
      if (restart !== '0' && (restart === undefined || Number(restart) === index + 1)) delete state[i]
    }
    const format = value(children(level, 'numFmt')[0])
    if (!['decimal','upperRoman','lowerRoman','upperLetter','lowerLetter','chineseCounting'].includes(format)) return
    return (value(children(level, 'lvlText')[0]) || `%${index + 1}`).replace(/%([1-9])/g, (_, raw) => {
      const i = Number(raw) - 1
      const item = levelAt(list, i)
      return label(Math.max(1, Math.min(32767, state[i] ?? item.start)), value(children(item.level, 'numFmt')[0]))
    })
  }
}
