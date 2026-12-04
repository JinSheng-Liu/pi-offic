import { hasNativeToc } from '../../document/directory/toc-layout.ts'
import { requestAllows } from '../../document/tasks/task-intent.ts'
import { problem } from '../../engine.ts'
import type { ToolRuntimeDeps } from '../pi.types.ts'
import { jsonToolResult } from './tool-result.ts'

export async function runNormalizeCaptionLayout(
  deps: ToolRuntimeDeps,
  args: { revision: number; numbering?: 'preserve' | 'sequence'; font: Record<string, any> },
  signal?: AbortSignal,
) {
  let revision = args.revision
  if ((await deps.store.metadata(deps.documentId)).revision !== revision) {
    throw problem('文档版本已变化', 409)
  }

  let data = await deps.readInspection(await deps.store.bytes(deps.documentId, revision))
  const authText = deps.getTask()?.authorizationText ?? ''
  const allowMove = requestAllows(authText, /(?:题注.*移入|将.*题注.*移入).*(?:正文流|文档流)/u)
  const movable = allowMove
    ? data.floatingObjects.filter(
        (obj: Record<string, any>) =>
          obj.textBoxCount && obj.flowCapability.supported && obj.flowCapability.mode === 'captionInFlow',
      )
    : []

  if (movable.length) {
    const result = await deps.store.apply(
      deps.documentId,
      revision,
      [{ scope: 'floatingObjects', objectIndices: movable.map((obj: Record<string, any>) => obj.objectIndex), objectLayout: 'captionInFlow' }],
      signal,
    )
    revision = result.document.revision
    data = await deps.readInspection(await deps.store.bytes(deps.documentId, revision))
  }

  const eligible = data.captions.filter(
    (caption: Record<string, any>) =>
      caption.kind !== 'unknown' &&
      (caption.associationVerified || caption.style === 'Caption' || caption.numbering === 'sequence-field'),
  )
  const indices = eligible.map((caption: Record<string, any>) => caption.index)

  if (indices.length) {
    const operations = ['figure', 'table']
      .map((kind) => ({
        kind,
        indices: eligible.filter((caption: Record<string, any>) => caption.kind === kind).map((caption: Record<string, any>) => caption.index),
      }))
      .filter((group) => group.indices.length)
      .map((group) => ({
        scope: 'indices',
        indices: group.indices,
        font: args.font,
        paragraph: {
          alignment: 'Centered',
          firstLineIndent: 0,
          leftIndent: 0,
          rightIndent: 0,
          keepLines: true,
          keepNext: group.kind === 'table',
        },
      }))

    if (operations.length) {
      const result = await deps.store.apply(deps.documentId, revision, operations, signal)
      revision = result.document.revision
    }
  }

  let numberingResult = 'preserved'
  if (args.numbering === 'sequence' && requestAllows(authText, /自动编号|SEQ/iu)) {
    const manual = eligible
      .filter((caption: Record<string, any>) => caption.numbering !== 'sequence-field')
      .map((caption: Record<string, any>) => caption.index)
    if (manual.length) {
      try {
        const result = await deps.store.apply(
          deps.documentId,
          revision,
          [{ scope: 'convertCaptions', indices: manual }],
          signal,
        )
        revision = result.document.revision
        numberingResult = 'converted'
      } catch (error: any) {
        if (error.status !== 422) throw error
        numberingResult = error.message
      }
    }
  }

  return jsonToolResult({
    revision,
    numberingResult,
    unconfirmedCandidates: data.captions
      .filter((caption: Record<string, any>) => !indices.includes(caption.index))
      .map((caption: Record<string, any>) => ({ index: caption.index, text: caption.text })),
    converted: movable.length,
    formatted: indices.length,
    blocked: data.floatingObjects
      .filter((obj: Record<string, any>) => obj.textBoxCount && !obj.flowCapability.supported)
      .map((obj: Record<string, any>) => ({ objectIndex: obj.objectIndex, reason: obj.flowCapability.reason })),
    requirementsVerified: false,
    visualVerified: false,
  })
}

export async function runNormalizeTocLayout(
  deps: ToolRuntimeDeps,
  args: { revision: number; font: Record<string, any> },
  signal?: AbortSignal,
) {
  let revision = args.revision
  if ((await deps.store.metadata(deps.documentId)).revision !== revision) {
    throw problem('文档版本已变化', 409)
  }

  const tocBytes = await deps.store.bytes(deps.documentId, revision)
  if (!hasNativeToc(tocBytes)) {
    throw problem('未找到真实 TOC 目录域；请调用 format_structure(action="update_toc") 生成或替换目录。', 422)
  }

  let data = await deps.readInspection(tocBytes)
  const authText = deps.getTask()?.authorizationText ?? ''
  const allowSplitTitle = requestAllows(authText, /(?:拆分|分离).*(?:目录标题)|目录标题.*(?:拆分|分离)/u)
  const mixed = allowSplitTitle ? data.layoutRisks.mixedTocTitleIndices || [] : []

  if (mixed.length) {
    const result = await deps.store.apply(deps.documentId, revision, [{ scope: 'tocTitle', indices: mixed }], signal)
    revision = result.document.revision
    data = await deps.readInspection(await deps.store.bytes(deps.documentId, revision))
  }

  const titleIndices = data.paragraphs
    .filter(
      (paragraph: Record<string, any>) =>
        paragraph.tableNestingLevel === 0 &&
        /^(目录|目\s+录|contents|table of contents)$/iu.test(paragraph.text.trim()),
    )
    .map((paragraph: Record<string, any>) => paragraph.index)

  if (titleIndices.length) {
    const result = await deps.store.apply(
      deps.documentId,
      revision,
      [
        {
          scope: 'indices',
          indices: titleIndices,
          font: args.font,
          paragraph: {
            alignment: 'Centered',
            firstLineIndent: 0,
            leftIndent: 0,
            rightIndent: 0,
            keepNext: true,
            keepLines: true,
          },
        },
      ],
      signal,
    )
    revision = result.document.revision
  }

  const entries = await deps.store.apply(deps.documentId, revision, [{ scope: 'tocEntries' }], signal)
  return jsonToolResult({
    revision: entries.document.revision,
    separated: mixed.length,
    formatted: titleIndices.length,
    formattedEntries: entries.affected,
    validation: entries.validation,
    pageNumbersRecalculated: false,
    visualVerified: false,
    requirementsVerified: false,
  })
}
