import { documentCoverage } from '../document/front-matter/coverage.ts'

export const INSPECTION_RESPONSE_BYTES = 48_000
const CONTEXT_FIELD_BUDGET_BYTES = 3_000
const READING_HINT =
  '只依据实际返回的目标修改。按 nextOffset 或 remainingIndices 续读；摘要、textTruncated 或 detailsOmitted 项不是完整格式证据。表格行和单元格属性用 tableRows/tableCells 加 tableIndex 读取。'

export interface InspectionProjectOptions {
  offset?: number
  limit?: number
  indices?: number[]
  view?: string
  detail?: 'structure' | 'formatting'
  tableIndex?: number
  query?: string
}

function byteSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function summarizeParagraph(paragraph: Record<string, any>): Record<string, unknown> {
  return {
    index: paragraph.index,
    text: paragraph.text.slice(0, 160),
    textTruncated: Boolean(paragraph.textTruncated || paragraph.text.length > 160),
    style: paragraph.style,
    styleName: paragraph.styleName,
    heading: paragraph.heading,
    role: paragraph.role,
    ...(paragraph.tableNestingLevel ? { cell: paragraph.cell, tableNestingLevel: paragraph.tableNestingLevel } : {}),
    ...(paragraph.inlinePictureCount ? { inlinePictureCount: paragraph.inlinePictureCount } : {}),
    ...(paragraph.leadingWhitespace?.prefix ? { leadingWhitespace: paragraph.leadingWhitespace } : {}),
    ...(paragraph.numbering ? { numbering: paragraph.numbering } : {}),
  }
}

function summarizeTable(table: Record<string, any>): Record<string, unknown> {
  const { rowDetails, cellDetails, ...summary } = table
  const omittedDetails = [
    rowDetails?.length ? 'rowDetails' : null,
    cellDetails?.length ? 'cellDetails' : null,
  ].filter(Boolean)
  return { ...summary, ...(omittedDetails.length ? { omittedDetails } : {}) }
}

function summarizeFloatingObject(entry: Record<string, any>): Record<string, unknown> {
  return {
    objectIndex: entry.objectIndex,
    readOnly: entry.readOnly,
    text: entry.text,
    textTruncated: entry.textTruncated,
    flowCapability: entry.flowCapability,
    textBoxCount: entry.textBoxCount,
    pictureName: entry.pictureName,
    placement: entry.placement,
  }
}

function attachSummaryContext(
  result: Record<string, any>,
  data: Record<string, any>,
  collections: Record<string, any[]>,
): void {
  Object.assign(result, {
    partCount: data.partCount,
    elements: data.elements,
    totals: Object.fromEntries(
      Object.entries(collections).map(([name, values]) => [name, values.length]),
    ),
    limitations: data.limitations,
  })

  const omitted: string[] = []
  const contextEntries: Record<string, any> = {
    pageNumbers: data.pageNumbers,
    layoutRisks: data.layoutRisks,
    coverage: documentCoverage(data),
  }

  for (const [name, value] of Object.entries(contextEntries)) {
    if (value === undefined) continue
    if (byteSize(value) <= CONTEXT_FIELD_BUDGET_BYTES) {
      result[name] = value
      continue
    }
    omitted.push(name)
    if (name === 'coverage') {
      result.coverage = {
        regions: value.regions.map(({ region, status, headingIndices }: Record<string, any>) => ({
          region,
          status,
          count: headingIndices.length,
          headingIndices: headingIndices.slice(0, 2),
        })),
        objects: value.objects,
        blockedTextboxCount: value.blockedTextboxes.length,
      }
    } else if (name === 'layoutRisks') {
      const { floatingCount, floatingTextBoxCount, noWrapCount, tocInstructions, mixedTocTitleIndices, warnings } =
        value
      result.layoutRisks = {
        floatingCount,
        floatingTextBoxCount,
        noWrapCount,
        tocInstructions,
        visualVerified: false,
        mixedTocTitleIndices: mixedTocTitleIndices?.slice(0, 12),
        mixedTocTitleCount: mixedTocTitleIndices?.length,
        ...(warnings && byteSize(warnings) <= CONTEXT_FIELD_BUDGET_BYTES
          ? { warnings }
          : { warningCount: warnings?.length }),
      }
    }
  }

  if (omitted.length) {
    result.contextOmitted = omitted
  }
}

export function projectInspection(
  data: Record<string, any>,
  options: InspectionProjectOptions = {},
): Record<string, any> {
  const offset = options.offset ?? 0
  const limit = options.limit ?? 40
  const indices = options.indices
  const view = options.view ?? 'paragraphs'
  const detail = options.detail ?? (indices ? 'formatting' : 'structure')
  const tableIndex = options.tableIndex
  const query = options.query

  if (!['structure', 'formatting'].includes(detail)) throw new Error('未知详细程度')
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 80) {
    throw new Error('分页参数无效')
  }

  const collections: Record<string, any[]> = {
    paragraphs: data.paragraphs,
    tables: data.tables,
    cells: data.cells || [],
    floatingObjects: data.floatingObjects || [],
    sections: data.sections,
    captions: data.captions,
    figures: data.captionTargets.figures,
    captionTables: data.captionTargets.tables,
    pageNumbers: data.pageNumbers || [],
    notes: data.notes || [],
  }

  const isTableDetail = view === 'tableRows' || view === 'tableCells'
  if (!isTableDetail && view !== 'summary' && !Object.hasOwn(collections, view)) {
    throw new Error('未知结构视图')
  }
  if (
    isTableDetail
      ? !Number.isSafeInteger(tableIndex) || (tableIndex as number) < 0 || (tableIndex as number) >= data.tables.length
      : tableIndex !== undefined
  ) {
    throw new Error('表格明细视图需要有效的 tableIndex')
  }
  if (
    indices &&
    (view !== 'paragraphs' ||
      !Array.isArray(indices) ||
      !indices.length ||
      indices.length > 80 ||
      indices.some((item) => !Number.isInteger(item) || item < 0 || item >= data.paragraphs.length))
  ) {
    throw new Error('段落索引无效')
  }
  if (query !== undefined && (view !== 'paragraphs' || indices || !query.trim())) {
    throw new Error('请输入段落关键词，且不要同时传入段落索引')
  }

  const keyword = query?.trim().toLowerCase()
  if (keyword) {
    collections.paragraphs = data.paragraphs.filter((paragraph: Record<string, any>) =>
      paragraph.text.toLowerCase().includes(keyword),
    )
  }

  const uniqueTargets = indices ? [...new Set(indices)] : undefined
  const source = isTableDetail
    ? data.tables[tableIndex as number][view === 'tableRows' ? 'rowDetails' : 'cellDetails'] || []
    : view === 'summary'
      ? []
      : collections[view]

  const selected = uniqueTargets ? uniqueTargets.map((idx) => data.paragraphs[idx]) : source.slice(offset, offset + limit)
  const result: Record<string, any> = {
    hash: data.hash,
    view,
    detail,
    ...(isTableDetail ? { tableIndex } : {}),
    items: [],
    readingHint: READING_HINT,
  }

  if ((view === 'summary' && detail === 'structure') || view === 'floatingObjects') {
    attachSummaryContext(result, data, collections)
  }

  const budget = INSPECTION_RESPONSE_BYTES - byteSize(result) - 2_000
  let usedBytes = 0

  for (const [position, entry] of selected.entries()) {
    let item: Record<string, any> =
      view === 'paragraphs' && detail === 'structure'
        ? summarizeParagraph(entry)
        : view === 'tables'
          ? summarizeTable(entry)
          : view === 'floatingObjects' && detail === 'structure'
            ? summarizeFloatingObject(entry)
            : entry

    let entrySize = byteSize(item) + 1
    if (entrySize > budget && !result.items.length) {
      const identityKeys = ['index', 'objectIndex', 'rowIndex', 'cellIndex']
      const identity = Object.fromEntries(
        identityKeys.filter((key) => Number.isSafeInteger(entry[key])).map((key) => [key, entry[key]]),
      )
      item = {
        ...identity,
        sourceOffset: uniqueTargets ? undefined : offset + position,
        detailsOmitted: true,
        ...(typeof entry.text === 'string'
          ? {
              text: entry.text.slice(0, 160),
              textTruncated: entry.text.length > 160 || Boolean(entry.textTruncated),
            }
          : {}),
      }
      entrySize = byteSize(item) + 1
    }

    if (usedBytes + entrySize > budget) break
    result.items.push(item)
    usedBytes += entrySize
  }

  const returnedCount = result.items.length
  const totalCount = uniqueTargets?.length ?? source.length
  result.pagination = {
    offset: uniqueTargets ? null : offset,
    returned: returnedCount,
    total: totalCount,
    nextOffset: !uniqueTargets && offset + returnedCount < totalCount ? offset + returnedCount : null,
    ...(uniqueTargets && returnedCount < totalCount ? { remainingIndices: uniqueTargets.slice(returnedCount) } : {}),
    complete:
      view !== 'summary' &&
      (Boolean(uniqueTargets) || offset === 0) &&
      returnedCount === totalCount &&
      !result.items.some((item: Record<string, any>) => item.detailsOmitted),
  }

  return result
}
