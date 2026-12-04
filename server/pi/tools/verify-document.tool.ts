import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { problem } from '../../engine.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { jsonToolResult } from './tool-result.ts'

const verifyDocumentParameters = Type.Object(
  {
    revision: Type.Integer({ minimum: 1 }),
    ids: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 60 })),
    summaryOnly: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
)

export function createVerifyDocumentTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'verify_document',
    label: '核验排版结果',
    description:
      '【独立回读核验】只读检查当前保存稿（revision）是否满足全部任务清单要求（覆盖普通排版、模板应用与全文校排）。' +
      '适用：写入后缺少针对当前最新 revision 的完整核验证据，或续办任务需先确认已有达标项。省略 ids 核验整份清单；summaryOnly=true 返回精简结论；若返回超长 reportId，用 read_context(action="report") 续读。',
    parameters: verifyDocumentParameters,
    async execute(_callId, { revision, ids, summaryOnly }) {
      const activeTask = deps.getTask()
      const currentMeta = await deps.store.metadata(deps.documentId)
      if (!activeTask || currentMeta.revision !== revision) {
        throw problem('当前稿版本已变化，请重新读取。', 409)
      }

      await activeTask.full?.recheck()
      const ordinary = await activeTask.verifyRequirements(revision)
      const structural = await activeTask.readAudit(revision)

      if (ids?.some((targetId) => !activeTask.checklist.items.some((item) => item.id === targetId))) {
        throw problem('要求 ID 不在当前任务清单中，请先读取清单。', 422)
      }

      const batches = await activeTask.readFormatChecklist(revision)
      const proofs: Array<Record<string, any>> = [
        ...ordinary.map((item: Record<string, any>) => ({ ...item, id: item.requirementId })),
        ...structural,
        ...batches,
      ]
      const reportedIds = new Set(proofs.map((proof) => proof.id))

      const templateVerified = activeTask.template?.verifiedRevision === revision
      const fullVerified = activeTask.full?.state?.verification?.revision === revision

      for (const item of activeTask.checklist.items) {
        if (reportedIds.has(item.id) || item.revision !== revision) continue
        const hasCurrentProof =
          (templateVerified && item.id.startsWith('template-')) ||
          (fullVerified && item.id.startsWith('full-format-')) ||
          item.proof?.revision === revision
        if (!hasCurrentProof) continue

        const passed = item.proof?.passed ?? ['addressed', 'notApplicable'].includes(item.state)
        proofs.push({
          id: item.id,
          revision,
          passed,
          checks: item.proof?.checks,
          reason: item.reason,
        })
        reportedIds.add(item.id)
      }

      for (const item of activeTask.checklist.items) {
        if (reportedIds.has(item.id)) continue
        proofs.push({
          id: item.id,
          revision,
          passed: false,
          reason: item.host
            ? item.reason || '当前稿没有此项的可用属性证据。'
            : '此待办没有在提交时关联格式批次，不能用其他操作的回执结案。',
        })
      }

      const selected = ids ? proofs.filter((proof) => ids.includes(proof.id)) : proofs
      const proofSummary = selected.map(({ id, passed, checks, checked, reason }) => ({
        id,
        passed,
        checked: checked ?? checks?.length,
        reason,
      }))

      if (summaryOnly) {
        return jsonToolResult({ revision, proofSummary, visualVerified: false })
      }

      const plans = await activeTask.readSavedPlans(revision)
      return jsonToolResult({
        revision,
        proofs: selected,
        proofSummary,
        savedBatchChecks: plans.slice(-12).map((plan: Record<string, any>) => ({
          revision: plan.verifiedRevision ?? plan.currentRevision,
          passed: plan.audit?.planTargetsVerified === true,
          checked: plan.audit?.checked ?? 0,
          steps: plan.steps.slice(0, 30).map(({ label, state, itemId }: Record<string, any>) => ({
            label,
            state,
            itemId,
          })),
        })),
        visualVerified: false,
      })
    },
  })
}
