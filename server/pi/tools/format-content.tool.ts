import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { noteFontKeys, noteIdPattern, noteKinds, noteParagraphKeys, noteTextLimit } from '../../document/objects/note-format.ts'
import { validateOperations } from '../../document/rules.ts'
import { assertFormatBindings } from '../../document/tasks/format-checklist.ts'
import { assertBatchValues, commitFormatPlan } from '../../document/tasks/format-plan.ts'
import { auditPlanInspection } from '../../document/tasks/plan-audit.ts'
import { problem } from '../../engine.ts'
import { updateChecklist } from '../../task-checklist.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { fontSchema } from './schemas/font.schema.ts'
import { horizontalAlignmentSchema, paragraphSchema } from './schemas/paragraph.schema.ts'
import { columnsSchema, marginsSchema, pageSizeSchema, splitSectionBoundaryFields } from './schemas/section.schema.ts'
import { tableRowPropertiesSchema, tableSelectionFields } from './schemas/table.schema.ts'
import { jsonToolResult } from './tool-result.ts'

const CONTENT_SCOPES = [
  'all',
  'body',
  'tableText',
  'inlinePictures',
  'headings',
  'sections',
  'tableRows',
  'tableCells',
  'floatingObjects',
  'tocTitle',
  'footerPageNumber',
  'convertCaptions',
  'coverLayout',
  'namedStyle',
  'characterStyle',
  'numberEquations',
] as const

const EQUATION_FORMATS = ['arabic', 'upperRoman', 'lowerRoman', 'upperLetter', 'lowerLetter'] as const

const contentOperationFields = {
  heading: Type.Optional(Type.Integer({ minimum: 1, maximum: 9 })),
  text: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
  occurrence: Type.Optional(Type.Integer({ minimum: 0 })),
  styleName: Type.Optional(Type.String()),
  style: Type.Optional(Type.String()),
  font: Type.Optional(fontSchema),
  paragraph: Type.Optional(paragraphSchema),
  sectionIndices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
  page: Type.Optional(pageSizeSchema),
  margins: Type.Optional(marginsSchema),
  columns: Type.Optional(columnsSchema),
  alignment: Type.Optional(horizontalAlignmentSchema),
  tableIndex: Type.Optional(Type.Integer({ minimum: 0 })),
  rowIndices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 100 })),
  cellTargets: Type.Optional(
    Type.Array(
      Type.Object({ rowIndex: Type.Integer({ minimum: 0 }), cellIndex: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
      { minItems: 1, maxItems: 100 },
    ),
  ),
  table: Type.Optional(tableRowPropertiesSchema),
  objectIndices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 150 })),
  objectLayout: Type.Optional(Type.Union([Type.Literal('inlinePicture'), Type.Literal('captionInFlow')])),
  cover: Type.Optional(
    Type.Object({ widthPt: Type.Number({ minimum: 200, maximum: 500 }), labelWidthPt: Type.Number({ minimum: 40 }) }, { additionalProperties: false }),
  ),
  format: Type.Optional(Type.Union(EQUATION_FORMATS.map((fmt) => Type.Literal(fmt)))),
  prefix: Type.Optional(Type.String({ maxLength: 20 })),
  suffix: Type.Optional(Type.String({ maxLength: 20 })),
}

const paragraphIndices = Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1 })

const operationItemSchema = Type.Union([
  Type.Object({ ...contentOperationFields, scope: Type.Union(CONTENT_SCOPES.map((scope) => Type.Literal(scope))), indices: Type.Optional(paragraphIndices) }),
  Type.Object({ ...contentOperationFields, scope: Type.Literal('indices'), indices: paragraphIndices }),
  Type.Object({ ...contentOperationFields, scope: Type.Literal('text'), indices: paragraphIndices, text: Type.String({ minLength: 1, maxLength: 1000 }) }),
  Type.Object({ scope: Type.Literal('ensurePageNumbers') }, { additionalProperties: false }),
  Type.Object(
    {
      scope: Type.Literal('fitTableWidth'),
      tableIndex: Type.Integer({ minimum: 0 }),
      columnRatios: Type.Optional(Type.Array(Type.Number({ exclusiveMinimum: 0, maximum: 100 }), { minItems: 2, maxItems: 20 })),
    },
    { additionalProperties: false },
  ),
  Type.Object({ scope: Type.Literal('tableAppearance'), ...tableSelectionFields }, { additionalProperties: false }),
  Type.Object({ scope: Type.Literal('splitSection'), ...splitSectionBoundaryFields }, { additionalProperties: false }),
  Type.Object(
    {
      scope: Type.Literal('notes'),
      kind: Type.Union(noteKinds.map((kind: string) => Type.Literal(kind))),
      noteId: Type.Optional(Type.String({ pattern: noteIdPattern })),
      noteText: Type.Optional(Type.String({ minLength: 1, maxLength: noteTextLimit })),
      font: Type.Optional(Type.Pick(fontSchema, noteFontKeys, { additionalProperties: false, minProperties: 1 })),
      paragraph: Type.Optional(Type.Pick(paragraphSchema, noteParagraphKeys, { additionalProperties: false, minProperties: 1 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      scope: Type.Literal('floatingObjects'),
      objectIndices: Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 1 }),
      objectLayout: Type.Union([Type.Literal('rightSquare'), Type.Literal('topBottom')]),
      expectedName: Type.String({ minLength: 1, maxLength: 160 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      scope: Type.Literal('floatingObjects'),
      objectIndices: Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 1 }),
      objectLayout: Type.Literal('resizeToWidth'),
      expectedName: Type.String({ minLength: 1, maxLength: 160 }),
      widthEmu: Type.Integer({ minimum: 1, maximum: 2147483647 }),
    },
    { additionalProperties: false },
  ),
])

const formatContentParameters = Type.Object(
  {
    revision: Type.Integer({ minimum: 1 }),
    operations: Type.Array(operationItemSchema, { minItems: 1, maxItems: 30 }),
    requirements: Type.Optional(
      Type.Array(
        Type.Object({ id: Type.String({ minLength: 1, maxLength: 80 }), label: Type.String({ minLength: 1, maxLength: 160 }) }, { additionalProperties: false }),
        { minItems: 1, maxItems: 30 },
      ),
    ),
    batches: Type.Optional(
      Type.Array(
        Type.Object(
          { end: Type.Integer({ minimum: 1 }), label: Type.String({ minLength: 1, maxLength: 160 }), itemId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })) },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 30 },
      ),
    ),
  },
  { additionalProperties: false },
)

function isSimpleIndexAuditCandidate(operations: Array<Record<string, any>>): boolean {
  const allowedFonts = new Set(['size', 'bold', 'italic', 'color'])
  const allowedParagraphs = new Set(['alignment', 'spaceBefore', 'spaceAfter', 'lineSpacing', 'lineSpacingMultiple', 'lineSpacingAtLeast'])
  return operations.every(
    (op) =>
      op.scope === 'indices' &&
      !op.style &&
      (!op.font || Object.keys(op.font).every((key) => allowedFonts.has(key))) &&
      Object.keys(op.paragraph ?? {}).every((key) => allowedParagraphs.has(key)),
  )
}

export function createFormatContentTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'format_content',
    label: '内容与样式精排',
    description:
      '【局部内容与样式精排】对已确认的段落、文字范围、表格外观/行属性/列宽、分节页面边距分栏、浮动图片或脚注尾注执行确定性格式写入。' +
      '红线：① 必须使用最新 revision；② 分节操作（scope="sections"）严禁混入 paragraph/font，须拆为独立操作；③ lineSpacing/lineSpacingMultiple/lineSpacingAtLeast 三选一不可混传；' +
      '④ splitSection 与 notes 必须独立提交，不可放入 batches；⑤ floatingObjects 调整位置/尺寸必填 expectedName；⑥ 未获用户明确要求“另存为样式”严禁使用 namedStyle/characterStyle。' +
      '已有清单项仅用 batches[].itemId 引用；requirements 只登记同次提交中新建的项。文字范围操作必须提供 read_document 返回的段落 indices 和目标 text。若参数无效，按返回的定位信息修正后重试。',
    parameters: formatContentParameters,
    async execute(_callId, params, signal) {
      if (params.requirements && !params.batches) {
        throw problem('本次提交的清单项需要绑定格式批次。', 422)
      }

      if (!params.batches) {
        const meta = await deps.store.metadata(deps.documentId)
        if (meta.revision !== params.revision) {
          throw problem('文档版本已变化，请重新读取；不能自动换版本重试', 409)
        }
        try {
          validateOperations(params.operations)
        } catch (error: any) {
          return jsonToolResult(
            {
              code: 'INVALID_FORMAT_ARGUMENTS',
              committed: false,
              retryable: true,
              revision: meta.revision,
              correction: error.message,
            },
            true,
          )
        }

        if (isSimpleIndexAuditCandidate(params.operations as Array<Record<string, any>>)) {
          const data = await deps.readInspection(await deps.store.bytes(deps.documentId, params.revision))
          const audit = auditPlanInspection(data, [{ label: '当前稿属性回读', operations: params.operations }])
          if (audit.planTargetsVerified) {
            return jsonToolResult({ revision: meta.revision, affected: 0, writeOutcome: 'already-satisfied', audit })
          }
        }

        const result = await deps.store.apply(deps.documentId, params.revision, params.operations, signal)
        return jsonToolResult({
          revision: result.document.revision,
          affected: result.affected,
          validation: result.validation,
          writeOutcome: result.hasChanges ? 'saved' : 'unchanged',
        })
      }

      let cursor = 0
      const steps = params.batches.map(({ end, label, itemId }) => {
        if (end <= cursor || end > params.operations.length) {
          throw problem('分批结束位置必须严格递增且不超出操作数量。', 422)
        }
        const operations = params.operations.slice(cursor, end)
        cursor = end
        return { label, operations, itemId }
      })
      if (cursor !== params.operations.length) {
        throw problem('分批范围必须覆盖全部操作。', 422)
      }

      const validationIssues = steps.flatMap((step, batchIndex) => {
        const batch = batchIndex + 1
        const issues = step.operations.flatMap((operation, operationIndex) => {
          try {
            validateOperations([operation])
            if (operation.scope === 'splitSection') throw problem('新增分节请独立提交，保存后重读分节索引', 422)
            if (operation.scope === 'notes') throw problem('注释格式请按脚注或尾注独立提交', 422)
            return []
          } catch (error: any) {
            return [{ batch, label: step.label, operation: operationIndex + 1, message: error.message }]
          }
        })
        if (issues.length) return issues
        try {
          validateOperations(step.operations)
          return []
        } catch (error: any) {
          return [{ batch, label: step.label, operation: 0, message: error.message }]
        }
      })
      if (validationIssues.length) {
        return jsonToolResult({ code: 'INVALID_FORMAT_ARGUMENTS', committed: false, retryable: true,
          correction: '按批次和操作位置修正参数；文字范围必须绑定已读取的段落索引。', issues: validationIssues }, true)
      }

      assertBatchValues(steps)
      const task = deps.getTask()
      let checklist = task?.checklist

      if (params.requirements) {
        const seen = new Set(checklist?.items.map((item) => item.id))
        const duplicateIds = new Set<string>()
        const unboundIds = new Set<string>()
        for (const item of params.requirements) {
          if (seen.has(item.id)) duplicateIds.add(item.id)
          if (!steps.some((step) => step.itemId === item.id)) unboundIds.add(item.id)
          seen.add(item.id)
        }
        if (!checklist || duplicateIds.size || unboundIds.size) {
          return jsonToolResult({
            code: 'INVALID_FORMAT_REQUIREMENTS', committed: false, retryable: true,
            duplicateIds: [...duplicateIds], unboundIds: [...unboundIds],
            correction: '已有清单项只通过 batches[].itemId 引用；新增项仅登记一次，并绑定同次提交的批次。',
          }, true)
        }
        checklist = structuredClone(checklist)
        updateChecklist(
          checklist!,
          params.requirements.map((item) => ({ ...item, state: 'pending' })),
          params.revision,
        )
      }

      assertFormatBindings(steps, checklist, deps.getPlans())
      if (params.requirements && task && checklist) {
        task.checklist.items = checklist.items
      }

      const reports = [...deps.getPlans()]
      deps.setPlans(reports)
      const slot = reports.length

      const report = await commitFormatPlan(
        deps.store,
        deps.documentId,
        params.revision,
        steps,
        signal,
        (progress: Record<string, any>, operations: unknown[]) => {
          reports[slot] = { ...structuredClone(progress), operations }
          const audit = progress.audit
          deps.emitPlanProgress({
            planIndex: slot,
            ...progress,
            audit: audit
              ? {
                  ...audit,
                  checks: audit.checks?.slice(0, 30),
                  verifiedTargets: audit.verifiedTargets?.slice(0, 30),
                  failures: audit.failures?.slice(0, 30),
                  failedTargets: audit.failedTargets?.slice(0, 30),
                  unsupported: audit.unsupported?.slice(0, 30),
                }
              : undefined,
          })
        },
        {},
      )

      await task?.persist()
      return {
        ...jsonToolResult(report, report.state === 'partial'),
        auditSteps: reports[slot].operations,
      }
    },
  })
}
