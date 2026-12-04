import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { boundFormatSteps } from '../../document/tasks/format-checklist.ts'
import { problem } from '../../engine.ts'
import { updateChecklist } from '../../task-checklist.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { jsonToolResult } from './tool-result.ts'

const CHECKLIST_STATES = [
  'pending',
  'awaitingVerification',
  'addressed',
  'blocked',
  'needsDecision',
  'notApplicable',
] as const

const manageChecklistParameters = Type.Object(
  {
    items: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: Type.String({ minLength: 1, maxLength: 80 }),
            label: Type.String({ minLength: 1, maxLength: 160 }),
            state: Type.Union(CHECKLIST_STATES.map((state) => Type.Literal(state))),
            revision: Type.Optional(Type.Integer({ minimum: 1 })),
            reason: Type.Optional(Type.String({ maxLength: 2000 })),
            evidenceId: Type.Optional(Type.String({ maxLength: 160 })),
            target: Type.Optional(Type.String({ maxLength: 300 })),
            question: Type.Optional(Type.String({ maxLength: 500 })),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 60 },
      ),
    ),
  },
  { additionalProperties: false },
)

export function createManageChecklistTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'manage_checklist',
    label: '登记排版清单',
    description:
      '【登记任务清单与阻塞项】在多步排版写入前，按用户原文逐项登记尚未纳入宿主清单的独立要求（state="pending"），或如实记录受限阻塞（state="blocked"）与需用户拍板的分歧（state="needsDecision" + question）。' +
      '红线：宿主依据独立回读自动核销清单，模型严禁自行将未核验项标记为 addressed 或 notApplicable。',
    parameters: manageChecklistParameters,
    async execute(_callId, params) {
      const activeTask = deps.getTask()
      if (!activeTask) {
        throw problem('没有运行中的任务', 409)
      }

      const revision = (await deps.store.metadata(deps.documentId)).revision
      if (params.items?.length) {
        await activeTask.verifyRequirements(revision)
        const structural = await activeTask.readAudit(revision)
        const boundIds = new Set(boundFormatSteps(deps.getPlans()).map((step: Record<string, any>) => step.itemId))

        const updates = params.items.filter((item) => {
          const existing = activeTask.checklist.items.find((entry) => entry.id === item.id)
          if (boundIds.has(item.id)) return false
          const hostOwned = existing?.host ? existing : undefined
          if (
            hostOwned &&
            (hostOwned.proof?.passed ||
              structural.some((check: Record<string, any>) => check.id === item.id && check.passed))
          ) {
            return false
          }
          if (hostOwned || ['addressed', 'notApplicable'].includes(item.state)) {
            throw problem('只有宿主当前稿回读可关闭任务项；模型只能补充待办或报告原因。', 422)
          }
          return true
        })

        if (updates.length) {
          updateChecklist(activeTask.checklist, updates, revision, activeTask.evidence)
        }
      }

      await activeTask.persist()
      return jsonToolResult({
        revision,
        ...activeTask.checklist,
        requestCount: activeTask.requests.length,
        items: activeTask.checklist.items.map(({ evidence: _evidence, ...item }) => item),
        toolFailures: activeTask.evidence.filter((entry) => entry.isError),
        toolEvidence: activeTask.evidence
          .filter((entry) => !entry.isError && entry.revision === revision)
          .map(({ auditSteps: _steps, auditTargetHash: _hash, targets, ...entry }) => ({
            ...entry,
            targets: (targets || []).slice(0, 30),
            targetCount: (targets || []).length,
          })),
        requirementsVerified: false,
        visualVerified: false,
      })
    },
  })
}
