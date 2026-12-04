import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { legacyTemplateRuleLabels, templateRuleIds } from '../../../shared/layout-template-ranges.ts'
import { fullFormatRoles } from '../../document/tasks/full-format.ts'
import { assertFullRuleValues } from '../../document/tasks/task-intent.ts'
import { applyTaskTemplate } from '../../document/templates/layout-template.ts'
import { problem } from '../../engine.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { fontSchema } from './schemas/font.schema.ts'
import { paragraphSchema } from './schemas/paragraph.schema.ts'
import {
  columnsSchema,
  marginsSchema,
  pageSizeSchema,
  sectionNumberRulesSchema,
  splitSectionBoundaryFields,
} from './schemas/section.schema.ts'
import { tableSelectionFields } from './schemas/table.schema.ts'
import { jsonToolResult } from './tool-result.ts'

const TEMPLATE_TOOL_RULE_IDS = [...templateRuleIds, ...Object.keys(legacyTemplateRuleLabels)]

const applyTemplateParameters = Type.Object(
  {
    action: Type.Union([Type.Literal('template'), Type.Literal('full')]),
    revision: Type.Integer({ minimum: 1 }),
    scope: Type.Optional(
      Type.Union([
        Type.Object({ kind: Type.Literal('document') }, { additionalProperties: false }),
        Type.Object({ kind: Type.Literal('chapter'), index: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
      ]),
    ),
    skip: Type.Optional(
      Type.Array(Type.Union(TEMPLATE_TOOL_RULE_IDS.map((ruleId) => Type.Literal(ruleId))), {
        maxItems: TEMPLATE_TOOL_RULE_IDS.length,
        uniqueItems: true,
      }),
    ),
    uncertain: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { maxItems: 200, uniqueItems: true })),
    question: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    rules: Type.Optional(
      Type.Array(
        Type.Object(
          {
            role: Type.Union(fullFormatRoles.map((role: string) => Type.Literal(role))),
            targetText: Type.Optional(Type.String({ minLength: 1, maxLength: 250, description: '仅用于 coverTitle，填写封面题名的完整段落文字。' })),
            font: Type.Optional(fontSchema),
            paragraph: Type.Optional(paragraphSchema),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: fullFormatRoles.length },
      ),
    ),
    skipUncertain: Type.Optional(Type.Boolean()),
    splitInlineAbstracts: Type.Optional(Type.Boolean()),
    structure: Type.Optional(
      Type.Object(
        {
          tocLevels: Type.Optional(Type.Integer({ minimum: 1, maximum: 4 })),
          page: Type.Optional(
            Type.Object(
              {
                sectionIndices: Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1 }),
                page: Type.Optional(pageSizeSchema),
                margins: Type.Optional(marginsSchema),
                columns: Type.Optional(columnsSchema),
              },
              { additionalProperties: false },
            ),
          ),
          splitSection: Type.Optional(Type.Object(splitSectionBoundaryFields, { additionalProperties: false })),
          pageNumbers: Type.Optional(sectionNumberRulesSchema),
          singleSectionFallback: Type.Optional(
            Type.Array(Type.Union([Type.Literal('page'), Type.Literal('page-numbers')]), {
              minItems: 1,
              maxItems: 2,
              uniqueItems: true,
            }),
          ),
          tables: Type.Optional(Type.Array(Type.Object(tableSelectionFields, { additionalProperties: false }), { minItems: 1, maxItems: 32 })),
        },
        { additionalProperties: false },
      ),
    ),
    unresolved: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 250 }), { maxItems: 12 })),
  },
  { additionalProperties: false },
)

export function createApplyTemplateTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'apply_template',
    label: '套用模板与全文校排',
    description:
      '【整稿模板与全文校排入口】action="template" 应用当前任务绑定的排版模板或参考样板（支持整稿 document 或指定章节 chapter，存疑段通过 uncertain/question 声明、跳过项用 skip）；' +
      'action="full" 用于明确的全文格式任务，一次提交全部角色排版规则（rules）与已授权结构规则（structure：目录层级、页面边距、分节、分节页码、表格外观）。' +
      '明确要求修改封面题名时，提交 coverTitle 规则并提供完整段落文字 targetText。' +
      '红线：必须传入最新 revision；严禁在模板/全文模式下编造用户未给出的规则值；如存在无法自动解决项，如实填入 unresolved 并向用户汇报。',
    parameters: applyTemplateParameters,
    async execute(_callId, params, signal) {
      const task = deps.getTask()

      if (params.action === 'full') {
        const full = task?.full
        if (!full) {
          throw problem('当前不是明确的全文格式任务', 409)
        }
        const { action: _action, ...fullArgs } = params
        if (!full.state?.manifest) {
          assertFullRuleValues(task?.authorizationText, fullArgs.rules)
        }
        return jsonToolResult(await full.execute(fullArgs))
      }

      if (!task?.template) {
        throw problem('当前任务没有选用模板', 409)
      }
      const { action: _action, ...templateArgs } = params
      return jsonToolResult(
        await applyTaskTemplate({
          store: deps.store,
          id: deps.documentId,
          args: templateArgs,
          signal,
          task,
          progress: (report: Record<string, any>) => deps.emitPlanProgress(report),
        }),
      )
    },
  })
}
