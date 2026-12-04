import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-coding-agent'
import { auditNumbering } from '../../document/directory/numbering-audit.ts'
import { auditFrontMatter } from '../../document/front-matter/front-matter-audit.ts'
import { projectInspection } from '../inspection-projector.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { FORMAT_PROFILE_NAMES, readFormatProfileData } from '../prompt-loader.ts'
import { normalizeInspectionRequest } from '../task-read-cache.ts'
import { jsonToolResult } from './tool-result.ts'

const INSPECTION_VIEWS = [
  'summary',
  'paragraphs',
  'tables',
  'tableRows',
  'tableCells',
  'cells',
  'floatingObjects',
  'sections',
  'pageNumbers',
  'captions',
  'figures',
  'captionTables',
  'notes',
] as const

const readDocumentParameters = Type.Object(
  {
    action: Type.Optional(
      Type.Union(
        [
          Type.Literal('inspect'),
          Type.Literal('analyze'),
          Type.Literal('audit_numbering'),
          Type.Literal('audit_reference'),
        ],
        { description: '读取动作：默认 inspect（结构/段落/表格等视图）；analyze 格式一致性；audit_numbering 编号诊断；audit_reference 前置页参考对比' },
      ),
    ),
    view: Type.Optional(Type.Union(INSPECTION_VIEWS.map((view) => Type.Literal(view)))),
    detail: Type.Optional(Type.Union([Type.Literal('structure'), Type.Literal('formatting')])),
    profile: Type.Optional(Type.Union(FORMAT_PROFILE_NAMES.map((name) => Type.Literal(name)))),
    tableIndex: Type.Optional(Type.Integer({ minimum: 0 })),
    query: Type.Optional(Type.String({ minLength: 1, maxLength: 120, pattern: '\\S' })),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 80 })),
    indices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 80 })),
    scope: Type.Optional(Type.Union([Type.Literal('body'), Type.Literal('headings'), Type.Literal('all')])),
    heading: Type.Optional(Type.Integer({ minimum: 1, maximum: 9 })),
  },
  { additionalProperties: false },
)

export function createReadDocumentTool(deps: ToolRuntimeDeps) {
  return defineTool({
    name: 'read_document',
    label: '读取文档与诊断',
    description:
      '【只读文档侦察与诊断】读取当前 DOCX 真实结构、段落、标题、表格、分节、页码、题注、注释或浮动对象；不修改文档。' +
      '适用：写入前定位精确索引、获取最新 revision、只读体检（action="analyze"）、编号审计（action="audit_numbering"）或参考稿前置页对比（action="audit_reference"）。' +
      '规则：按最小必要视图读取，支持 query/indices/offset/limit 分页；同一 revision 复用已读证据，勿重复相同读取；遇到 nextOffset 或 remainingIndices 时按需续读。',
    parameters: readDocumentParameters,
    async execute(callId, params) {
      const action = params.action ?? 'inspect'
      const task = deps.getTask()

      if (action === 'audit_numbering') {
        const meta = await deps.store.metadata(deps.documentId)
        const inspection = await deps.readInspection(await deps.store.bytes(deps.documentId, meta.revision))
        return jsonToolResult(auditNumbering(inspection, meta.revision))
      }

      if (action === 'audit_reference') {
        const reference = task?.reference
        if (!reference) {
          throw Object.assign(new Error('本次任务未绑定参考稿。'), { status: 422 })
        }
        const { revision, bytes } = await deps.store.readSnapshot(deps.documentId)
        const refBytes = await deps.store.bytes(reference.id, reference.revision)
        const audit = auditFrontMatter(bytes, refBytes)
        return jsonToolResult({
          revision,
          ...audit,
          regions: audit.regions.filter((region: Record<string, any>) => reference.regions.includes(region.region)),
        })
      }

      if (action === 'analyze') {
        const scope = params.scope ?? 'all'
        const data = await deps.readInspection(await deps.store.bytes(deps.documentId))
        const filtered = data.paragraphs.filter(
          (paragraph: Record<string, any>) =>
            scope === 'all' ||
            (scope === 'body'
              ? paragraph.role === 'unclassified-text'
              : paragraph.heading > 0 && (!params.heading || paragraph.heading === params.heading)),
        )
        return jsonToolResult({
          revision: (await deps.store.metadata(deps.documentId)).revision,
          count: filtered.length,
          styles: deps.summarizeValues(filtered.map((paragraph: Record<string, any>) => paragraph.style)),
          fonts: deps.summarizeValues(filtered.map((paragraph: Record<string, any>) => JSON.stringify(paragraph.font))),
          alignments: deps.summarizeValues(
            filtered.map((paragraph: Record<string, any>) => paragraph.paragraph?.alignment),
          ),
          example: filtered.slice(0, 8),
          limitations: data.limitations,
        })
      }

      const executeInspect = async () => {
        const meta = await deps.store.metadata(deps.documentId)
        const bytes = await deps.store.bytes(deps.documentId, meta.revision)
        const inspection = await deps.readInspection(bytes)
        const projected = projectInspection(inspection, normalizeInspectionRequest(params))
        const profileData = params.profile ? await readFormatProfileData(params.profile) : undefined
        return jsonToolResult({
          revision: meta.revision,
          name: meta.name,
          ...projected,
          ...(profileData ? { profile: profileData } : {}),
        })
      }

      if (!task) {
        return executeInspect()
      }

      const cached = await task.reads.run(task.currentRevision, params, callId, executeInspect)
      if (cached.reused) {
        task.metrics.repeatedReads++
        return jsonToolResult(cached.result)
      }
      if (!cached.result.isError) {
        task.metrics.effectiveReads++
      }
      return cached.result
    },
  })
}
