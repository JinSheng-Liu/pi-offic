import { M, W } from '../package.mjs'
import { children } from '../ooxml-reader.mjs'

const number = '[+-]?(?:\\d+\\.\\d+|\\.\\d+|\\d+)'
const pair = `\\(\\s*${number}\\s*,\\s*${number}\\s*\\)`
const coordinates = new RegExp(pair, 'gu')
const coordinateStart = new RegExp(`^${pair}`, 'u')
const tabularSpec = /^([A-Z])\1{2,7}$/u
const separator = /^&(?:\s+and\s+&)?$/iu

function coordinateStream(text) {
  if (text.length > 16000 || !coordinateStart.test(text)) return false
  let count = 0
  const remainder = text.replace(coordinates, () => { count++; return '' })
  return count >= 5 && !/[^\s\d.+-]/u.test(remainder)
}

// 只标记高置信度的转档残留。坐标没有连线路径，不能据此猜画原图。
export function inspectSourceGraphicRisks(document) {
  const body = document.getElementsByTagNameNS(W, 'body')[0]
  const blocks = children(body)
  const info = blocks.map(node => {
    if (node.namespaceURI !== W || node.localName !== 'p' ||
        node.getElementsByTagNameNS(W, 'drawing').length || node.getElementsByTagNameNS(W, 'pict').length) return null
    const text = [...node.getElementsByTagNameNS(W, 't')].map(t => t.textContent).join('').trim()
    return { text, hasMath: node.getElementsByTagNameNS(M, 'oMath').length > 0 }
  })
  return info.flatMap((item, index) => {
    if (!item) return []
    if (item.hasMath && coordinateStream(item.text))
      return [{ blockIndex: index, kind: 'coordinate-stream' }]
    const next = info[index + 1]
    if (!item.hasMath && tabularSpec.test(item.text) && next && !next.hasMath && separator.test(next.text))
      return [{ blockIndex: index, kind: 'table-fragment' }]
    return []
  })
}
