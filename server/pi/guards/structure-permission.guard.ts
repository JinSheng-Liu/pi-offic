import { problem } from '../../document/package.ts'
import { hasNativeToc } from '../../document/directory/toc-layout.ts'
import { authorizesSectionSplit } from '../../document/sections/section-split.ts'
import { explicitTabularConversion } from '../../document/tasks/structural-audit.ts'
import { requestAllows, requestsTocRefresh } from '../../document/tasks/task-intent.ts'
import { findTabularSources, tabularGroupOrdinal } from '../../document/tables/tabular-targets.ts'
import type { DocumentStoreLike, DocumentTaskState } from '../pi.types.ts'

export function assertStructurePermission(
  authorizationText: string,
  operationName: string,
  args: Record<string, any>,
  operations?: Array<Record<string, any>>,
): void {
  const checks: Array<[boolean, RegExp, string]> = [
    [Boolean(operations?.some((op) => op.scope === 'tabularText')), explicitTabularConversion, '文字转成表格'],
    [
      operationName === 'update_native_toc' && args.mode !== 'refresh',
      /(?:生成|创建|插入|新增|替换|转换|建立).*(?:目录)|(?:手工目录|目录条目).*(?:转为|换成)/u,
      '新增或替换目录',
    ],
    [operationName === 'add_captions', /(?:添加|新增|插入|补充?|生成).*(?:题注|图题|表题)/u, '添加题注'],
    [
      Boolean(
        operations?.some(
          (op) => op.scope === 'floatingObjects' && ['inlinePicture', 'captionInFlow'].includes(op.objectLayout),
        ),
      ),
      /(?:转为|转成|转换为|移入|改为|改成).*(?:嵌入|正文流|文档流)/u,
      '转换浮动对象',
    ],
    [
      Boolean(operations?.some((op) => op.scope === 'coverLayout')),
      /(?:重排|重新排版|重新布局|两列).*(?:封面)|封面.*(?:重排|两列)/u,
      '重排封面结构',
    ],
    [
      Boolean(operations?.some((op) => op.scope === 'tocTitle')),
      /(?:拆分|分离).*目录标题|目录标题.*(?:拆分|分离)/u,
      '拆分目录标题',
    ],
    [
      Boolean(
        operations?.some((op) => op.scope === 'convertCaptions' || op.scope === 'numberEquations') ||
          operationName === 'apply_native_numbering',
      ),
      /(?:编号|SEQ|域)/iu,
      '编号转换',
    ],
  ]

  for (const [enabled, pattern, label] of checks) {
    if (enabled && !requestAllows(authorizationText, pattern)) {
      throw problem(`需明确授权${label}，未修改。`, 422)
    }
  }
}

export async function assertTocAndSectionPermissions(options: {
  store: DocumentStoreLike
  documentId: string
  task: DocumentTaskState | undefined
  operationName: string
  args: Record<string, any>
  operations?: Array<Record<string, any>>
  inspectCurrent: () => Promise<Record<string, any>>
}): Promise<void> {
  const { store, documentId, task, operationName, args, operations, inspectCurrent } = options
  const authorizationText = task?.authorizationText ?? ''

  assertStructurePermission(authorizationText, operationName, args, operations)

  const refreshOnly = requestsTocRefresh(authorizationText)
  if (refreshOnly && (operationName === 'normalize_toc_layout' || (operationName === 'update_native_toc' && args.mode !== 'refresh'))) {
    throw problem('本次只授权刷新现有目录。', 422)
  }

  const linkedLevels =
    operationName === 'update_native_toc' && args.mode === 'refresh'
      ? args.levels
      : operationName === 'apply_full_format'
        ? args.structure?.tocLevels
        : undefined

  if (linkedLevels !== undefined && (refreshOnly || !hasNativeToc(await store.bytes(documentId, args.revision)))) {
    const levelToken = `(?:${linkedLevels}|${'一二三四'[linkedLevels - 1]})`
    const explicitLevelPattern = new RegExp(
      `目录[^。；，\\n]{0,16}(?:只列到|仅列到|保留|显示|到|设为|改为|更新至|缩至)\\s*${levelToken}\\s*级`,
      'u',
    )
    if (!requestAllows(authorizationText, explicitLevelPattern)) {
      throw problem('请明确现有链接目录要保留到第几级；单纯刷新不改变级数。', 422)
    }
  }

  const splitBoundary =
    operations?.find((op) => op.scope === 'splitSection') ??
    (operationName === 'apply_full_format' ? args.structure?.splitSection : undefined)

  if (splitBoundary && !authorizesSectionSplit(task?.requests.join('\n') ?? '', splitBoundary.expectedText)) {
    throw problem('新增分节需用户明确指定：在“完整段落原文”前插入下一页分节符', 422)
  }

  const conversion =
    operationName === 'convert_tabular_text' ? args : operations?.find((op) => op.scope === 'tabularText')
  const ordinal = conversion && tabularGroupOrdinal(task?.requests?.join('\n') ?? authorizationText)

  if (
    conversion &&
    (ordinal !== undefined || (operationName === 'convert_tabular_text' && !requestAllows(authorizationText, explicitTabularConversion)))
  ) {
    const targets =
      task?.targets?.filter((target) => target.kind === 'table' && (ordinal !== undefined || target.threeLine)) ?? []
    if (!targets.length) {
      throw problem('当前要求未绑定可转换的数据表。', 422)
    }
    const { paragraphs } = await inspectCurrent()
    const matchesBoundTable = targets.some((target) => {
      const sources = findTabularSources(paragraphs, target.rows)
      return (
        sources.length === 1 &&
        sources[0].length === conversion.indices.length &&
        sources[0].every((paragraphIndex: number, offset: number) => paragraphIndex === conversion.indices[offset])
      )
    })
    if (!matchesBoundTable) {
      throw problem('请使用当前稿中完整、连续的已识别数据表。', 422)
    }
  }
}
