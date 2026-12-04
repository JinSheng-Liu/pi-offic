import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { numberingFormats } from '../../document/directory/native-numbering.ts'
import { executeNativeToc } from '../../document/structure-operations.ts'
import { requestsThreeLineTables } from '../../document/tasks/structural-audit.ts'
import { problem } from '../../engine.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { horizontalAlignmentSchema } from './schemas/paragraph.schema.ts'
import { sectionNumberRulesSchema } from './schemas/section.schema.ts'
import { runNormalizeCaptionLayout, runNormalizeTocLayout } from './structure-helpers.ts'
import { jsonToolResult } from './tool-result.ts'

const numberingGroupSchema = Type.Object(
  {
    levels: Type.Array(
      Type.Object(
        {
          numbering: Type.Union(numberingFormats.map((fmt: string) => Type.Literal(fmt))),
          formatString: Type.Array(
            Type.Union([Type.String({ maxLength: 20 }), Type.Integer({ minimum: 0, maximum: 8 })]),
            { minItems: 1, maxItems: 20 },
          ),
          startingNumber: Type.Optional(Type.Integer({ minimum: 1, maximum: 32767 })),
          textIndent: Type.Optional(Type.Number({ minimum: 0, maximum: 720 })),
          bulletNumberPictureIndent: Type.Optional(Type.Number({ minimum: 0, maximum: 720 })),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 9 },
    ),
    items: Type.Array(
      Type.Object(
        {
          index: Type.Integer({ minimum: 0 }),
          level: Type.Integer({ minimum: 0, maximum: 8 }),
          removePrefix: Type.Optional(Type.String({ minLength: 1, maxLength: 50 })),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 500 },
    ),
  },
  { additionalProperties: false },
)

const formatStructureParameters = Type.Object(
  {
    action: Type.Union([
      Type.Literal('header_footer'),
      Type.Literal('page_numbers'),
      Type.Literal('update_toc'),
      Type.Literal('normalize_toc'),
      Type.Literal('add_captions'),
      Type.Literal('normalize_captions'),
      Type.Literal('native_numbering'),
      Type.Literal('convert_tabular'),
      Type.Literal('restore_reference'),
    ]),
    revision: Type.Integer({ minimum: 1 }),
    sectionIndices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1 })),
    kind: Type.Optional(Type.Union([Type.Literal('header'), Type.Literal('footer')])),
    variant: Type.Optional(Type.Union([Type.Literal('default'), Type.Literal('first'), Type.Literal('even')])),
    titlePage: Type.Optional(Type.Boolean()),
    evenAndOddHeaders: Type.Optional(Type.Boolean()),
    headerDistanceTwips: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
    footerDistanceTwips: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
    text: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
    alignment: Type.Optional(horizontalAlignmentSchema),
    font: Type.Optional(
      Type.Object(
        {
          name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
          latinName: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
          size: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
          bold: Type.Optional(Type.Boolean()),
          italic: Type.Optional(Type.Boolean()),
          color: Type.Optional(Type.String({ minLength: 1, maxLength: 20 })),
        },
        { additionalProperties: false },
      ),
    ),
    sections: Type.Optional(sectionNumberRulesSchema),
    mode: Type.Optional(Type.Union([Type.Literal('insert'), Type.Literal('replace'), Type.Literal('refresh')])),
    levels: Type.Optional(Type.Integer({ minimum: 1, maximum: 4 })),
    indices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 100 })),
    paragraphIndex: Type.Optional(Type.Integer({ minimum: 0 })),
    captions: Type.Optional(
      Type.Array(
        Type.Object(
          {
            kind: Type.Union([Type.Literal('figure'), Type.Literal('table')]),
            targetIndex: Type.Integer({ minimum: 0 }),
            text: Type.String({ minLength: 1, maxLength: 300 }),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 20 },
      ),
    ),
    numbering: Type.Optional(Type.Union([Type.Literal('preserve'), Type.Literal('sequence')])),
    groups: Type.Optional(Type.Array(numberingGroupSchema, { minItems: 1, maxItems: 30 })),
    region: Type.Optional(Type.Union([Type.Literal('cover'), Type.Literal('authorization'), Type.Literal('declaration')])),
  },
  { additionalProperties: false },
)

export function createFormatStructureTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'format_structure',
    label: '文档结构与版式变更',
    description:
      '【受授权的文档结构变更】执行页眉页脚（header_footer）、分节页码（page_numbers）、原生目录插入/替换/刷新（update_toc）、目录规范（normalize_toc）、新增/规范题注（add_captions/normalize_captions）、原生多级编号（native_numbering）、分列文字转表格（convert_tabular）及按绑定参考稿恢复封面/声明/授权书（restore_reference）。' +
      '红线：所有结构操作均须具备用户明确授权，严禁越权改动未选中分节或前置受保护页；若返回 requiresReread=true，段落索引已变化，必须先调用 read_document 重读最新 revision 与索引再做后续排版。',
    parameters: formatStructureParameters,
    async execute(_callId, params, signal) {
      const task = deps.getTask()

      switch (params.action) {
        case 'header_footer': {
          const { action: _action, revision, ...rest } = params
          const result = await deps.store.apply(deps.documentId, revision, [{ scope: 'headerFooter', ...rest }], signal)
          return jsonToolResult({ revision: result.document.revision, affected: result.affected, validation: result.validation, visualVerified: false })
        }

        case 'page_numbers': {
          if (!params.sections?.length) throw problem('分节页码需要提供 sections 规则列表', 400)
          const locked = task?.pageRules ?? []
          const rules = params.sections.map((rule) =>
            locked.some((item) => item.index === rule.index && item.startOnly) ? { ...rule, startOnly: true } : rule,
          )
          const result = await deps.store.apply(deps.documentId, params.revision, [{ scope: 'sectionPageNumbers', sections: rules }], signal)
          return jsonToolResult({ revision: result.document.revision, affected: result.affected, validation: result.validation, visualVerified: false })
        }

        case 'update_toc': {
          if (!params.mode) throw problem('目录操作需要指定 mode', 400)
          const { action: _action, ...tocArgs } = params
          const result = await executeNativeToc(deps.store, deps.documentId, tocArgs, signal)
          if (task && params.mode === 'refresh') {
            await task.recordTocRefresh(result.revision)
          }
          return jsonToolResult(result)
        }

        case 'normalize_toc': {
          if (!params.font?.name || params.font.size === undefined) throw problem('规范目录需要提供字体和字号', 400)
          return runNormalizeTocLayout(deps, { revision: params.revision, font: { name: params.font.name, size: params.font.size, bold: params.font.bold } }, signal)
        }

        case 'add_captions': {
          if (!params.captions?.length) throw problem('新增题注需要提供 captions 列表', 400)
          const result = await deps.store.addCaptions(deps.documentId, params.revision, params.captions, signal)
          return jsonToolResult({
            revision: result.document.revision,
            affected: result.affected,
            captions: result.captions,
            validation: result.validation,
          })
        }

        case 'normalize_captions': {
          if (!params.font?.name || params.font.size === undefined) throw problem('规范题注需要提供字体和字号', 400)
          return runNormalizeCaptionLayout(
            deps,
            { revision: params.revision, numbering: params.numbering, font: { name: params.font.name, latinName: params.font.latinName, size: params.font.size } },
            signal,
          )
        }

        case 'native_numbering': {
          if (!params.groups?.length) throw problem('原生编号需要提供 groups 列表', 400)
          const result = await deps.store.apply(deps.documentId, params.revision, [{ scope: 'nativeNumbering', groups: params.groups }], signal)
          return jsonToolResult({ revision: result.document.revision, affected: result.affected, validation: result.validation, visualVerified: false })
        }

        case 'convert_tabular': {
          if (!params.indices || params.indices.length < 2) throw problem('文字转表格至少需要 2 个段落索引', 400)
          const threeLine = requestsThreeLineTables(task?.authorizationText ?? '')
          const result = await deps.store.apply(
            deps.documentId,
            params.revision,
            [{ scope: 'tabularText', indices: params.indices, ...(threeLine ? { threeLine } : {}) }],
            signal,
          )
          return jsonToolResult({
            revision: result.document.revision,
            affected: result.affected,
            validation: result.validation,
            requiresReread: true,
            visualVerified: false,
          })
        }

        case 'restore_reference': {
          if (!params.region) throw problem('恢复参考稿区域需要指定 region', 400)
          const reference = task?.reference
          const kind = `reference${params.region[0].toUpperCase()}${params.region.slice(1)}`
          const result = await deps.store.workflow.execute(
            deps.documentId,
            params.revision,
            { kind, referenceId: reference?.id, referenceRevision: reference?.revision },
            signal,
          )
          return jsonToolResult({
            revision: result.document.revision,
            validation: result.validation,
            writeOutcome: result.hasChanges ? 'saved' : 'unchanged',
          })
        }
      }
    },
  })
}
