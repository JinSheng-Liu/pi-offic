import { randomUUID } from 'node:crypto'
import { problem } from '../document/package.ts'
import type { ToolExecutionOutput } from './pi.types.ts'

export const TOOL_RESULT_BYTE_LIMIT = 48_000
const MAX_RETAINED_BYTES = 8_000_000
const MAX_RETAINED_REPORTS = 24
const REPORT_PAGE_CHARS = 6_000

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function wrapJson(value: Record<string, any>): ToolExecutionOutput {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    details: value,
  }
}

interface StoredReport {
  text: string
  bytes: number
  tool: string
  revision: number | undefined
}

export function createTaskResultPager() {
  const reports = new Map<string, StoredReport>()
  let retainedBytes = 0

  return {
    project(result: ToolExecutionOutput, toolName: string): ToolExecutionOutput {
      const value = result?.details
      const text = result?.content?.[0]?.text
      if (!value || typeof text !== 'string' || byteLength(text) <= TOOL_RESULT_BYTE_LIMIT) {
        return result
      }

      const reportId = randomUUID()
      const bytes = byteLength(text)
      if (bytes <= MAX_RETAINED_BYTES) {
        while (reports.size >= MAX_RETAINED_REPORTS || retainedBytes + bytes > MAX_RETAINED_BYTES) {
          const oldestKey = reports.keys().next().value
          if (!oldestKey) break
          retainedBytes -= reports.get(oldestKey)!.bytes
          reports.delete(oldestKey)
        }
        reports.set(reportId, {
          text,
          bytes,
          tool: toolName,
          revision: value.revision ?? value.currentRevision,
        })
        retainedBytes += bytes
      }

      const audit = value.audit
      const summary: Record<string, any> = {
        tool: toolName,
        revision: value.revision ?? value.currentRevision,
        state: value.state,
        affected: value.affected,
        code: value.code,
        error: typeof value.error === 'string' ? value.error.slice(0, 500) : undefined,
        identicalReadAvailableAt: value.identicalReadAvailableAt,
        evidenceId: value.evidenceId,
        evidenceTargets: value.evidenceTargets?.slice(0, 12),
        checks: value.validation?.checks?.slice(0, 8),
        limitations: value.validation?.limitations?.slice(0, 4),
        proofSummary: value.proofSummary?.slice(0, 20),
        savedBatchChecks: value.savedBatchChecks?.slice(-6).map(({ steps, ...batch }: Record<string, any>) => ({
          ...batch,
          steps: steps.slice(0, 4),
        })),
        audit: audit
          ? {
              checked: audit.checked,
              passed: audit.passed,
              planTargetsVerified: audit.planTargetsVerified,
              reason: audit.reason?.slice(0, 500),
              failedTargets: audit.failedTargets?.slice(0, 12),
            }
          : undefined,
        counts: Object.fromEntries(
          Object.entries(value)
            .filter(([, entryValue]) => Array.isArray(entryValue))
            .map(([key, entryValue]) => [key, (entryValue as unknown[]).length]),
        ),
        detailsOmitted: true,
        ...(reports.has(reportId) ? { reportId, nextOffset: 0 } : {}),
        note: reports.has(reportId)
          ? '此处为摘要；用 read_context(action="report") 按 reportId 和 nextOffset 查询原结果。'
          : '报告过大，不能保留全文；请缩小范围重新核验，不要重复写入。',
      }

      return { ...result, ...wrapJson(summary) }
    },

    read(reportId: string, offset = 0): Record<string, any> {
      const report = reports.get(reportId)
      if (!report) {
        throw problem('完整报告不可用或已过期；请按当前修订重新核验，不要重复写入。', 422)
      }
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset >= report.text.length ||
        /[\uDC00-\uDFFF]/u.test(report.text[offset])
      ) {
        throw problem('报告分页位置无效')
      }

      let end = Math.min(offset + REPORT_PAGE_CHARS, report.text.length)
      if (end < report.text.length && /[\uDC00-\uDFFF]/u.test(report.text[end])) {
        end--
      }

      return {
        reportId,
        tool: report.tool,
        revision: report.revision,
        offset,
        fragment: report.text.slice(offset, end),
        nextOffset: end < report.text.length ? end : null,
        note: '原报告的 JSON 片段；本查询不是对当前稿的核验。',
      }
    },
  }
}
