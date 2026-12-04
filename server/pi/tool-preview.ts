export type ToolDetailItem = {
  kind: 'kv' | 'item' | 'pass' | 'fail' | 'error'
  label?: string
  text: string
}

const INPUT_PREVIEW_FIELDS = new Set([
  'action',
  'revision',
  'view',
  'profile',
  'skill',
  'reference',
  'detail',
  'offset',
  'limit',
  'indices',
  'tableIndex',
  'query',
  'name',
  'section',
  'operations',
  'batches',
  'requirements',
  'ids',
  'summaryOnly',
  'sections',
  'scope',
  'heading',
  'index',
  'reportId',
  'items',
  'captions',
  'paragraphIndex',
  'mode',
  'kind',
  'variant',
  'rules',
  'structure',
  'skipUncertain',
  'splitInlineAbstracts',
  'levels',
  'text',
  'alignment',
  'font',
  'paragraph',
  'columnRatios',
])

const OUTPUT_PREVIEW_FIELDS = new Set([
  'revision',
  'currentRevision',
  'affected',
  'writeOutcome',
  'state',
  'code',
  'committed',
  'retryable',
  'correction',
  'view',
  'profile',
  'skill',
  'reference',
  'detail',
  'items',
  'pagination',
  'totals',
  'elements',
  'recommendations',
  'limitations',
  'count',
  'styles',
  'fonts',
  'alignments',
  'example',
  'proof',
  'proofSummary',
  'proofs',
  'validation',
  'audit',
  'steps',
  'savedBatchChecks',
  'results',
  'requestCount',
  'nextOffset',
  'index',
  'total',
  'name',
  'section',
  'fragment',
  'checked',
  'passed',
  'formatted',
  'converted',
  'formattedEntries',
  'captions',
  'regions',
  'pageNumbersRecalculated',
  'visualVerified',
  'detailsOmitted',
  'requiresReread',
  'error',
  'reason',
  'identicalReadAvailableAt',
])

const SENSITIVE_KEY_PATTERN =
  /^(?:api.?key|authorization|credential|password|secret|token|stack|hash|path|thinking|reasoning(?:_content)?|content)$/iu

const MAX_PREVIEW_LENGTH = 12_000

export const SKILL_DISPLAY_NAMES: Record<string, string> = {
  'docx-core': '通用排版核心规范',
  'official-document': '党政机关公文规范',
  'academic-thesis': '学位论文排版规范',
  'legal-contract': '法律合同排版规范',
  'business-report': '商业报告与标书规范',
}

const CHECKLIST_STATE_LABELS: Record<string, string> = {
  pending: '待执行',
  awaitingVerification: '待核验',
  addressed: '已完成',
  blocked: '受阻',
  needsDecision: '需确认',
  notApplicable: '不适用',
  complete: '已完成',
  unchanged: '无改动',
}

const VIEW_LABELS: Record<string, string> = {
  summary: '文档结构概况',
  paragraphs: '正文与标题段落',
  sections: '分节与页面设置',
  tables: '表格结构',
  tableRows: '表格行属性',
  tableCells: '单元格格式',
  cells: '单元格内容',
  floatingObjects: '浮动图片与对象',
  pageNumbers: '页码设置',
  captions: '图表题注',
  figures: '插图信息',
  captionTables: '表格位置',
  notes: '脚注与尾注',
}

const SCOPE_LABELS: Record<string, string> = {
  all: '全文段落',
  body: '正文段落',
  headings: '各级标题',
  indices: '指定段落',
  text: '指定文字范围',
  sections: '页面边距与分节',
  tableText: '表格内文字',
  tableRows: '表格行属性',
  tableCells: '表格单元格',
  tableAppearance: '表格外观样式',
  fitTableWidth: '表格列宽适配',
  inlinePictures: '行内图片对齐',
  floatingObjects: '浮动对象布局',
  notes: '脚注与尾注',
  tocTitle: '目录标题样式',
  footerPageNumber: '页脚页码样式',
  ensurePageNumbers: '补齐页码',
  convertCaptions: '转换静态题注',
  coverLayout: '封面信息对齐',
  namedStyle: '自定义段落样式',
  characterStyle: '字符样式',
  numberEquations: '公式自动编号',
  splitSection: '划分文档分节',
}

type ToolResultEventLike = {
  isError?: boolean
  result?: {
    details?: unknown
    content?: Array<{ type?: string; text?: string }>
  }
}

function selectPreviewFields(value: unknown, allowedFields: Set<string>): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const entries = Object.entries(value as Record<string, unknown>).filter(([key]) => allowedFields.has(key))
  if (!entries.length) return undefined

  const selected = Object.fromEntries(entries)
  const serialized = JSON.stringify(
    selected,
    (key, fieldValue) => (SENSITIVE_KEY_PATTERN.test(key) ? undefined : fieldValue),
    2,
  )
  if (serialized.length > MAX_PREVIEW_LENGTH) {
    return `${serialized.slice(0, MAX_PREVIEW_LENGTH)}\n… 内容较长，已截断`
  }
  return serialized
}

export function extractToolErrorText(event: ToolResultEventLike): string | undefined {
  const details = event.result?.details as Record<string, any> | undefined
  if (typeof details?.correction === 'string' && details.correction.trim()) {
    return details.correction.trim()
  }
  if (typeof details?.error === 'string' && details.error.trim()) {
    return details.error.trim()
  }
  if (typeof details?.reason === 'string' && details.reason.trim()) {
    return details.reason.trim()
  }
  const text = event.result?.content
    ?.filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text!.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
  if (!text) return undefined
  // 去掉前置 JSON 包装或仅保留可读文本
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed?.correction === 'string') return parsed.correction.trim()
      if (typeof parsed?.error === 'string') return parsed.error.trim()
      if (typeof parsed?.reason === 'string') return parsed.reason.trim()
    } catch {
      // 保持原文
    }
  }
  return text.length > 600 ? `${text.slice(0, 600)}…` : text
}

export function toolInputPreview(args: unknown): string | undefined {
  return selectPreviewFields(args, INPUT_PREVIEW_FIELDS)
}

export function toolOutputPreview(event: ToolResultEventLike): string | undefined {
  const fromDetails = selectPreviewFields(event.result?.details, OUTPUT_PREVIEW_FIELDS)
  if (fromDetails) return fromDetails

  const text = event.result?.content
    ?.filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text!.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
  if (!text) return undefined
  return text.length > MAX_PREVIEW_LENGTH ? `${text.slice(0, MAX_PREVIEW_LENGTH)}\n… 内容较长，已截断` : text
}

function summarizeOperationScopes(operations: Array<Record<string, any>>): string {
  const labels = Array.from(
    new Set(
      operations.map((op) => {
        if (op.scope === 'indices' && Array.isArray(op.indices)) {
          return `指定段落（${op.indices.length} 段）`
        }
        return SCOPE_LABELS[String(op.scope)] || '文档格式'
      }),
    ),
  )
  return labels.slice(0, 4).join('、') + (labels.length > 4 ? ` 等 ${labels.length} 类` : '')
}

export function buildToolDetailItems(
  toolName: string,
  args: Record<string, any> = {},
  event: ToolResultEventLike = {},
): ToolDetailItem[] | undefined {
  const details = (event.result?.details && typeof event.result.details === 'object'
    ? (event.result.details as Record<string, any>)
    : undefined)
  const items: ToolDetailItem[] = []

  if (event.isError) {
    const reason = extractToolErrorText(event) || '工具执行未通过校验'
    items.push({ kind: 'error', label: '失败原因', text: reason })
    if (typeof details?.correction === 'string' && details.correction.trim() && details.correction.trim() !== reason) {
      items.push({ kind: 'kv', label: '修正方向', text: details.correction.trim() })
    }
    return items
  }

  if (toolName === 'manage_checklist') {
    const list = Array.isArray(details?.items)
      ? details.items
      : Array.isArray(args.items)
        ? args.items
        : []
    for (const entry of list.slice(0, 12)) {
      if (!entry?.label) continue
      const stateLabel = CHECKLIST_STATE_LABELS[String(entry.state)] || '待执行'
      const targetText = typeof entry.target === 'string' && entry.target.trim() ? `（${entry.target.trim()}）` : ''
      items.push({
        kind: entry.state === 'addressed' || entry.state === 'complete' ? 'pass' : 'item',
        label: stateLabel,
        text: `${entry.label}${targetText}`,
      })
    }
    if (list.length > 12) {
      items.push({ kind: 'kv', label: '其余条目', text: `另有 ${list.length - 12} 项未展开` })
    }
    return items.length ? items : undefined
  }

  if (toolName === 'read_context') {
    if (args.action === 'skill') {
      const skillKey = String(args.skill || details?.skill || '')
      if (skillKey) {
        items.push({ kind: 'kv', label: '参考规范', text: SKILL_DISPLAY_NAMES[skillKey] || skillKey })
      }
      if (args.reference || details?.reference) {
        items.push({ kind: 'kv', label: '细则文档', text: String(args.reference || details?.reference) })
      }
      return items.length ? items : undefined
    }
    if (args.action === 'request' && Array.isArray(details?.items)) {
      for (const entry of details.items.slice(0, 8)) {
        if (!entry?.label) continue
        items.push({
          kind: entry.state === 'addressed' ? 'pass' : 'item',
          label: CHECKLIST_STATE_LABELS[String(entry.state)] || '待执行',
          text: String(entry.label),
        })
      }
      return items.length ? items : undefined
    }
    return undefined
  }

  if (toolName === 'read_document') {
    if (args.action === 'analyze') {
      const scopeName = args.scope === 'body' ? '正文段落' : args.scope === 'headings' ? '标题段落' : '全部段落'
      items.push({ kind: 'kv', label: '检查范围', text: scopeName })
      if (Number.isSafeInteger(details?.count)) {
        items.push({ kind: 'kv', label: '统计结果', text: `共检查 ${details.count} 段` })
      }
      return items
    }
    const view = String(details?.view || args.view || 'summary')
    if (details?.identicalReadAvailableAt) {
      items.push({ kind: 'kv', label: '缓存复用', text: '当前版本内容未变，已直接复用上次读取结果' })
      return items
    }
    if (view === 'summary' && details?.totals && typeof details.totals === 'object') {
      const totals = details.totals as Record<string, any>
      const parts: string[] = []
      if (Number.isSafeInteger(totals.paragraphs)) parts.push(`${totals.paragraphs} 段`)
      if (Number.isSafeInteger(totals.sections)) parts.push(`${totals.sections} 节`)
      if (Number.isSafeInteger(totals.tables) && totals.tables > 0) parts.push(`${totals.tables} 个表格`)
      if (Number.isSafeInteger(totals.floatingObjects) && totals.floatingObjects > 0) parts.push(`${totals.floatingObjects} 个浮动对象`)
      if (Number.isSafeInteger(totals.notes) && totals.notes > 0) parts.push(`${totals.notes} 条注释`)
      if (parts.length) items.push({ kind: 'kv', label: '文档规模', text: parts.join(' · ') })
      if (Number.isSafeInteger(details.revision)) {
        items.push({ kind: 'kv', label: '当前版本', text: `第 ${details.revision} 版` })
      }
      return items.length ? items : undefined
    }
    items.push({ kind: 'kv', label: '读取内容', text: VIEW_LABELS[view] || view })
    if (Array.isArray(args.indices) && args.indices.length) {
      items.push({ kind: 'kv', label: '目标定位', text: `指定 ${new Set(args.indices).size} 处段落` })
    } else if (typeof args.query === 'string' && args.query.trim()) {
      items.push({ kind: 'kv', label: '检索词', text: `「${args.query.trim()}」` })
    } else if (Number.isSafeInteger(details?.pagination?.returned)) {
      const returned = details.pagination.returned
      const total = details.pagination.total
      items.push({
        kind: 'kv',
        label: '读取数量',
        text: Number.isSafeInteger(total) && total > returned ? `本批 ${returned} 项（共 ${total} 项）` : `共 ${returned} 项`,
      })
    }
    return items.length ? items : undefined
  }

  if (toolName === 'format_content') {
    if (Array.isArray(details?.steps) && details.steps.length) {
      for (const step of details.steps.slice(0, 10)) {
        if (!step?.label) continue
        const ok = step.state === 'complete' || step.state === 'addressed' || step.state === 'unchanged'
        items.push({
          kind: ok ? 'pass' : 'item',
          label: CHECKLIST_STATE_LABELS[String(step.state)] || '已执行',
          text: String(step.label),
        })
      }
    } else if (Array.isArray(args.operations) && args.operations.length) {
      items.push({ kind: 'kv', label: '修改范围', text: summarizeOperationScopes(args.operations) })
    }
    if (details?.writeOutcome === 'already-satisfied') {
      items.push({ kind: 'pass', label: '执行结果', text: '目标段落已符合要求，无需重复改动' })
    } else if (details?.writeOutcome === 'unchanged') {
      items.push({ kind: 'kv', label: '执行结果', text: '内容未产生实质变化' })
    } else if (Number.isSafeInteger(details?.revision)) {
      const affectedText = Number.isSafeInteger(details.affected) && details.affected > 0 ? `，影响 ${details.affected} 处` : ''
      items.push({ kind: 'pass', label: '保存状态', text: `已保存为第 ${details.revision} 版${affectedText}` })
    }
    return items.length ? items : undefined
  }

  if (toolName === 'format_structure') {
    if (Number.isSafeInteger(details?.revision)) {
      items.push({ kind: 'pass', label: '保存状态', text: `已保存为第 ${details.revision} 版` })
    }
    if (Number.isSafeInteger(details?.formattedEntries)) {
      items.push({ kind: 'kv', label: '处理条数', text: `共调整 ${details.formattedEntries} 项` })
    } else if (Number.isSafeInteger(details?.converted)) {
      items.push({ kind: 'kv', label: '转换数量', text: `共转换 ${details.converted} 处` })
    }
    return items.length ? items : undefined
  }

  if (toolName === 'apply_template') {
    if (Array.isArray(details?.results)) {
      const applicable = details.results.filter((rule: any) => rule?.state !== 'notApplicable')
      const addressed = applicable.filter((rule: any) => rule?.state === 'addressed').length
      items.push({ kind: 'pass', label: '规则核对', text: `已落实 ${addressed} / ${applicable.length} 项适用规则` })
    }
    if (Number.isSafeInteger(details?.revision)) {
      items.push({ kind: 'kv', label: '保存版本', text: `第 ${details.revision} 版` })
    }
    return items.length ? items : undefined
  }

  if (toolName === 'verify_document' && Array.isArray(details?.proofSummary)) {
    for (const proof of details.proofSummary.slice(0, 10)) {
      const passed = proof?.passed === true
      const text =
        (typeof proof?.reason === 'string' && proof.reason.trim()) ||
        (Number.isSafeInteger(proof?.checked) ? `已校验 ${proof.checked} 项属性` : String(proof?.id || '核验项'))
      items.push({
        kind: passed ? 'pass' : 'fail',
        label: passed ? '已通过' : '未通过',
        text,
      })
    }
    return items.length ? items : undefined
  }

  return undefined
}
