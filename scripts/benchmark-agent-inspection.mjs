import { performance } from 'node:perf_hooks'
import { inspect } from '../server/engine.mjs'
import { projectInspection } from '../server/document/tasks/project-inspection.mjs'
import { auditStructures } from '../server/document/tasks/structural-audit.mjs'
import { documentFixture, paragraph, table } from '../test/helpers/docx-fixture.mjs'

// Synthetic text only; this probe does not read a workspace or call a model.
const rows = Array.from({ length: 500 }, (_, r) => Array.from({ length: 4 }, (_, c) => `row ${r} cell ${c}`))
const body = Array.from({ length: 1500 }, (_, i) => paragraph('Synthetic report or contract paragraph ' + i)).join('')
const doc = documentFixture(body + table(rows))
const data = await inspect(doc)
const size = value => Buffer.byteLength(JSON.stringify(value), 'utf8')
let offset = 0, cellsRead = 0, cellsMaxPageBytes = 0, cellsAllPageBytes = 0
while (offset !== null) {
  const page = projectInspection(data, { view: 'tableCells', tableIndex: 0, offset, limit: 80 })
  const bytes = size(page)
  cellsRead += page.items.length
  cellsMaxPageBytes = Math.max(cellsMaxPageBytes, bytes)
  cellsAllPageBytes += bytes
  const next = page.pagination.nextOffset
  if (next !== null && next <= offset) throw Error('分页偏移未前进')
  offset = next
}
if (cellsRead !== data.cells.length) throw Error('分页未读完合成表格')

await auditStructures(doc, [])
const times = []
for (let i = 0; i < 5; i++) {
  const start = performance.now()
  await auditStructures(doc, [])
  times.push(performance.now() - start)
}
console.log(JSON.stringify({
  paragraphs: data.paragraphs.length, tableCells: data.cells.length,
  tableRead: size(projectInspection(data, { view: 'tables' })),
  cellsRead, cellsMaxPageBytes, cellsAllPageBytes,
  emptyAuditMedianMs: Number(times.sort((a, b) => a - b)[2].toFixed(4)),
}, null, 2))
