import { createHash } from 'node:crypto'

const BUDGETABLE_READ_TOOLS = new Set([
  'read_document',
  'read_context',
  'verify_document',
  'manage_checklist',
  'inspect_document',
  'analyze_formatting',
  'audit_numbering',
  'audit_reference_front_matter',
  'validate_document',
  'verify_formatting',
  'read_task_report',
  'read_task_request',
  'update_task_checklist',
])

const DEDUPLICATABLE_TOOLS = new Set(['read_document', 'inspect_document'])
const MAX_REQUEST_BYTES = 600_000

function measureBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

export async function deduplicateDocumentReads<T extends Record<string, any>>(messages: T[]): Promise<T[]> {
  const seenSignatures = new Map<string, string>()
  const projected = messages.slice()

  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (
      message.role !== 'toolResult' ||
      !DEDUPLICATABLE_TOOLS.has(message.toolName) ||
      message.isError
    ) {
      continue
    }
    if (message.content?.length !== 1 || message.content[0].type !== 'text') {
      continue
    }

    let parsed: Record<string, any>
    try {
      parsed = JSON.parse(message.content[0].text)
    } catch {
      continue
    }
    if (!parsed || !Number.isInteger(parsed.revision) || !parsed.hash) {
      continue
    }

    const { evidenceId, ...snapshot } = parsed
    const signature = createHash('sha256')
      .update(JSON.stringify([message.toolName, snapshot]))
      .digest('hex')

    const existingCallId = seenSignatures.get(signature)
    if (!existingCallId) {
      seenSignatures.set(signature, message.toolCallId)
      continue
    }

    projected[index] = {
      ...message,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            revision: parsed.revision,
            hash: parsed.hash,
            evidenceId,
            identicalReadAvailableAt: existingCallId,
            note: '完全相同的成功读取结果见后续指定 toolCallId；此处仅去重，不表示文档或任务已完成。',
          }),
        },
      ],
    }
  }

  return projected
}

function compactReadPayload(data: Record<string, any>): Record<string, unknown> {
  const {
    revision,
    hash,
    view,
    tableIndex,
    pagination,
    evidenceId,
    identicalReadAvailableAt,
    reportId,
    offset,
    nextOffset,
    index,
    requestCount,
    audit,
  } = data

  return {
    revision,
    hash,
    view,
    tableIndex,
    pagination,
    evidenceId,
    identicalReadAvailableAt,
    reportId,
    offset,
    nextOffset,
    index,
    requestCount,
    audit: audit
      ? {
          checked: audit.checked,
          passed: audit.passed,
          planTargetsVerified: audit.planTargetsVerified,
          reason: audit.reason,
          failedTargets: audit.failedTargets?.slice(0, 8),
        }
      : undefined,
    toolFailures: data.toolFailures?.slice(-3).map((entry: Record<string, any>) => ({
      toolCallId: entry.toolCallId,
      reason: entry.reason?.slice(0, 300),
    })),
    omittedForContextBudget: true,
    note: '旧结果正文已从模型上下文移除；原会话保留。可按保留的定位信息重读；修改前先核对当前版本。',
  }
}

export async function budgetDocumentContext<T extends Record<string, any>>(
  messages: T[],
  options: { budgetBytes?: number } = {},
): Promise<T[]> {
  const budgetBytes = options.budgetBytes ?? 180_000
  const projected = await deduplicateDocumentReads(messages)

  for (let index = 0; index < projected.length; index++) {
    const message = projected[index]
    if (message.role === 'toolResult' && message.toolName === 'load_document_skill') {
      projected[index] = {
        ...message,
        details: undefined,
        content: [{ type: 'text', text: '旧会话的技能已归档，请使用当前排版说明。' }],
      }
    }
  }

  let remainingBytes = budgetBytes
  let keptLatest = false

  for (let index = projected.length - 1; index >= 0; index--) {
    const message = projected[index]
    if (
      message.role !== 'toolResult' ||
      !BUDGETABLE_READ_TOOLS.has(message.toolName) ||
      message.isError ||
      message.content?.length !== 1 ||
      message.content[0].type !== 'text'
    ) {
      continue
    }

    let parsed: Record<string, any>
    try {
      parsed = JSON.parse(message.content[0].text)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      continue
    }

    const stripped = { ...message, details: undefined }
    projected[index] = stripped
    const byteLength = measureBytes(stripped)

    if (!keptLatest || byteLength <= remainingBytes) {
      keptLatest = true
      remainingBytes = Math.max(0, remainingBytes - byteLength)
      continue
    }

    projected[index] = {
      ...stripped,
      content: [{ type: 'text', text: JSON.stringify(compactReadPayload(parsed)) }],
    }
  }

  return projected
}

export function inspectModelPayload(payload: Record<string, any>): {
  requestBytes: number
  messageCount: number
  toolCount: number
} {
  const requestBytes = measureBytes(payload)
  const stats = {
    requestBytes,
    messageCount: payload.messages?.length || 0,
    toolCount: payload.tools?.length || 0,
  }
  if (requestBytes > MAX_REQUEST_BYTES) {
    throw new Error(
      `模型请求超过本地上下文预算（${requestBytes} 字节）；已停止发送，已保存修改保留。请开启新对话或缩小本轮范围。`,
    )
  }
  return stats
}
