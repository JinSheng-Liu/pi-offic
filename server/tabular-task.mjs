import { authorizeDocumentTool } from './document-tool-policy.mjs'
import { findTabularSources } from './document/tables/tabular-targets.mjs'

const allTables = /^(?:请\s*)?(?:所有|全部|文中)?表格(?:都|均)?(?:需要是|应为|统一为|改为|做成)三线表$/u
const countedGroups = /^(?:请\s*)?(?:把|将)?\s*([1-9]\d*|[一二两三四五六七八九十])组(?:数据|分列文字)(?:都|均)?(?:转成|转为|改成|做成)三线表$/u
const chineseCounts = new Map([['一',1],['二',2],['两',2],['三',3],['四',4],['五',5],
  ['六',6],['七',7],['八',8],['九',9],['十',10]])

function coversAllTableTargets(requests, targetCount) {
  const clauses = requests.flatMap(request => request.normalize('NFKC').split(/[，,。；;！!？?\r\n]+/u))
    .map(clause => clause.trim())
  let coversAll = false
  for (const clause of clauses) {
    const count = countedGroups.exec(clause)?.[1]
    if (count) {
      if ((chineseCounts.get(count) ?? Number(count)) !== targetCount) return false
      coversAll = true
    } else if (allTables.test(clause)) {
      coversAll = true
    } else if (/表格|三线表|分列|数据组|组数据|第\s*[\d一二三四五六七八九十]+\s*组|(?:^|\s)(?:只|仅|除了|除外)/u.test(clause)) {
      return false
    }
  }
  return coversAll
}

// Retry from the saved revision only when the entire bound source still exists once.
export async function finishBoundTables({ store, id, task, readInspection, signal }) {
  const failures = new Map()
  if (task.paragraphScope !== undefined || !task.allowedTools.has('convert_tabular_text')) return failures
  const targets = task.targets.filter(target => target.kind === 'table' && target.threeLine)
  if (!targets.length || !coversAllTableTargets(task.requests, targets.length)) return failures

  for (const target of targets) {
    signal?.throwIfAborted()
    const revision = task.currentRevision
    const data = await readInspection(await store.bytes(id, revision))
    const matches = findTabularSources(data.paragraphs, target.rows)
    if (matches.length !== 1) continue

    const args = { revision, indices: matches[0] }
    try {
      await authorizeDocumentTool({ store, id, task, readInspection }, 'convert_tabular_text', args)
      await store.apply(id, revision, [{ scope: 'tabularText', indices: args.indices, threeLine: target.threeLine }], signal)
    } catch (error) {
      if (error.status !== 422) throw error
      failures.set(target.id, error.message)
    }
  }
  return failures
}
