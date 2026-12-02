import { narrativeTableKind } from './table-recommendation.mjs'
import { ordinalNumber } from '../tasks/paragraph-scope.mjs'

export function tabularGroupOrdinal(request) {
  const ordinals = new Set([...request.normalize('NFKC').matchAll(/第\s*([0-9一二两三四五六七八九十百千零〇]+)\s*组(?:数据|分列文字)/gu)]
    .map(match => ordinalNumber(match[1])))
  if (!ordinals.size) return undefined
  if (ordinals.size !== 1) return null
  const [ordinal] = ordinals
  return Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : null
}

function tableKind(paragraph) {
  return paragraph?.tableNestingLevel === 0 ? narrativeTableKind(paragraph.text.split('\t')) : null
}

export function tabularTargets(paragraphs, threeLine, { includeUnclassified = false } = {}) {
  const targets = []
  for (let index = 0; index < paragraphs.length; index++) {
    const header = paragraphs[index]
    if (header.tableNestingLevel !== 0) continue
    const columns = header.text.split('\t').length
    const recognized = Boolean(tableKind(header))
    if (columns < 2 || columns > 8 || (!recognized && !includeUnclassified)) continue
    const rows = [header.text]
    let next = paragraphs[index + 1]
    while (next?.tableNestingLevel === 0 && next.text.split('\t').length === columns && !tableKind(next)) {
      rows.push(next.text)
      index++
      next = paragraphs[index + 1]
    }
    if (rows.length < 2) continue
    targets.push({
      id: `structure-table-${header.index}`,
      label: `转换并排版“${header.text.replaceAll('\t', '／')}”数据表`,
      kind: 'table', rows, threeLine, recognized,
    })
  }
  return targets
}

export function findTabularSources(paragraphs, rows) {
  const matches = []
  for (const [start, paragraph] of paragraphs.entries()) {
    if (paragraph.text !== rows[0]) continue
    const block = paragraphs.slice(start, start + rows.length)
    if (block.length === rows.length && block.every((item, index) =>
      item.tableNestingLevel === 0 && item.text === rows[index] && item.index === paragraph.index + index)) {
      matches.push(block.map(item => item.index))
    }
  }
  return matches
}
