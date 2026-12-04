import { problem } from '../../document/package.ts'
import { normalizeDocumentTerms } from '../../document/tasks/task-intent.ts'
import type { DocumentTaskState } from '../pi.types.ts'

const KEEP_TABLES_PATTERN =
  /^(?:(?:所有|全部|现有|原有)?表格(?:和原文)?[^。\n]*(?:保持|保留|不变|不动)|(?:不改|不动|禁止修改|不要修改|保留)(?:所有|全部|现有|原有)?表格)/mu

const KEEP_TOC_PATTERN =
  /目录[^。\n]*(?:保持|保留|不变|不动)|(?:不改|不动|禁止修改|不要修改|不要更新|保留).*目录/u

const TABLE_SCOPES = new Set([
  'all',
  'tableText',
  'tableRows',
  'tableCells',
  'tableAppearance',
  'fitTableWidth',
  'tabularText',
])

const TOC_SCOPES = new Set(['all', 'tocTitle', 'tocEntries'])
const TOC_TITLE_PATTERN = /^(?:目\s*录|contents|table of contents)$/iu

export async function assertPreservedStructures(options: {
  task: DocumentTaskState | undefined
  operationName: string
  args: Record<string, any>
  operations?: Array<Record<string, any>>
  inspectCurrent: () => Promise<Record<string, any>>
}): Promise<void> {
  const { task, operationName, args, operations, inspectCurrent } = options
  const protectedText = task?.intent.restrictions.join('\n') ?? ''
  if (!protectedText) return

  const protectedTables = new Set(
    [...protectedText.matchAll(/第\s*(\d+)\s*张表/gmu)].map((match) => Number(match[1]) - 1),
  )
  if (protectedTables.size) {
    const hitsProtectedTable =
      operations?.some((op) => protectedTables.has(op.tableIndex) || ['all', 'tableText'].includes(op.scope)) ||
      args.structure?.tables?.some((table: Record<string, any>) => protectedTables.has(table.tableIndex))
    if (hitsProtectedTable) {
      throw problem('本次指定保留的表格不允许修改。', 422)
    }
  }

  const keepTables = KEEP_TABLES_PATTERN.test(protectedText)
  if (keepTables) {
    const modifiesTables =
      Boolean(args.structure?.tables) ||
      args.rules?.some((rule: Record<string, any>) => rule.role === 'tableText') ||
      operations?.some((op) => TABLE_SCOPES.has(op.scope)) ||
      operationName === 'convert_tabular_text'
    if (modifiesTables) {
      throw problem('本次要求保留表格，未修改。', 422)
    }
  }

  const keepToc = KEEP_TOC_PATTERN.test(normalizeDocumentTerms(protectedText))
  if (!keepToc) return

  const modifiesToc =
    Boolean(args.structure?.tocLevels) ||
    operations?.some((op) => TOC_SCOPES.has(op.scope)) ||
    ['update_native_toc', 'normalize_toc_layout'].includes(operationName)
  if (modifiesToc) {
    throw problem('本次要求保留目录，未修改。', 422)
  }

  const indices = operations?.flatMap((op) => op.indices ?? []) ?? []
  if (!indices.length) return

  const { paragraphs } = await inspectCurrent()
  const touchesTocParagraph = indices.some(
    (index) => paragraphs[index]?.role === 'toc' || TOC_TITLE_PATTERN.test(paragraphs[index]?.text.trim() ?? ''),
  )
  if (touchesTocParagraph) {
    throw problem('本次要求保留目录，未修改目录段落。', 422)
  }
}
