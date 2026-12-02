import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor'
import { formatPageNumber, fragmentOwnsAtomOffset } from '@docx-editor.dev/core/layout'
import { bodyStoryRoot, listBookmarks, paragraphTextOf, storyParagraphs } from '@docx-editor.dev/core/store'

type Layout = ReturnType<NonNullable<DocxEditorInstance['surface']>['layout']>
type Block = Layout['pages'][number]['fragments'][number]

function* paragraphs(blocks: readonly Block[]): Generator<Extract<Block, { kind: 'paragraph' }>> {
  for (const block of blocks) {
    if (block.kind === 'paragraph') yield block
    else for (const row of block.rows) for (const cell of row.cells) yield* paragraphs(cell.blocks)
  }
}

function pageLabels(editor: DocxEditorInstance, anchors: string[], decimalOnly: ReadonlySet<string>) {
  const surface = editor.surface
  const state = editor.snapshot()
  if (!surface || state.isLoading || state.isOpening || editor.fontMeasurement().resolving ||
      document.fonts.status !== 'loaded') return null
  if (state.parseError) throw new Error('待导出文档无法分页')
  const part = surface.session.part()
  const root = bodyStoryRoot(part)
  if (!root) return null
  const body = storyParagraphs(root)
  const tail = [...body].reverse().find(node => paragraphTextOf(part, node.id)?.trim())?.id
  const wanted = new Set(anchors)
  const targets = new Map<string, ReturnType<typeof listBookmarks>[number][]>()
  for (const mark of listBookmarks(part)) {
    if (mark.copies !== 1 || !wanted.has(mark.name)) continue
    const list = targets.get(mark.start.paragraphId) ?? []
    list.push(mark)
    targets.set(mark.start.paragraphId, list)
  }
  const layout = surface.layout()
  const positions = new Map<string, Set<number>>()
  let reachedEnd = false
  for (const [index, page] of layout.pages.entries()) {
    if (page.parityBlank) continue
    for (const fragment of paragraphs(page.fragments)) {
      if (fragment.paragraphId === tail && fragment.paragraphEnd) reachedEnd = true
      if (fragment.outOfFlow) continue
      for (const bookmark of targets.get(fragment.paragraphId) ?? []) {
        if (!fragmentOwnsAtomOffset(fragment, bookmark.start.offset)) continue
        const pages = positions.get(bookmark.name) ?? new Set<number>()
        pages.add(index)
        positions.set(bookmark.name, pages)
      }
    }
  }
  if (!reachedEnd) return null
  return Object.fromEntries(anchors.map(anchor => {
    const pages = positions.get(anchor)
    if (pages?.size !== 1) throw new Error('目录有无法唯一定位的书签')
    const index = [...pages][0]
    const source = layout.pages[index].pageFieldSource
    const format = source?.format ?? 'decimal'
    const number = source?.pageNumber ?? index + 1
    if (!Number.isSafeInteger(number) || number < 1 ||
        !(decimalOnly.has(anchor) ? ['decimal'] : ['decimal', 'lowerRoman', 'upperRoman']).includes(format))
      throw new Error('目录涉及当前无法写入的页码格式')
    return [anchor, formatPageNumber(number, format)]
  }))
}

async function waitForDirectoryLabels(editor: DocxEditorInstance, anchors: string[], decimalOnly: ReadonlySet<string>) {
  const deadline = performance.now() + 12_000
  while (performance.now() < deadline) {
    const labels = pageLabels(editor, anchors, decimalOnly)
    if (labels) return labels
    await new Promise(resolve => window.setTimeout(resolve, 100))
  }
  throw new Error('分页尚未完成，请等预览加载后重新导出')
}

export async function readExportedDirectoryLabels(bytes: ArrayBuffer, anchors: string[], decimalOnly: ReadonlySet<string>) {
  // 目录数字变宽可能改变换行。用同一产品引擎复排下载候选件。
  const host = document.createElement('div')
  host.setAttribute('inert', '')
  host.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none'
  document.body.appendChild(host)
  let editor: DocxEditorInstance | undefined
  try {
    editor = createDocxEditor({ container: host, document: bytes, mode: 'view', locale: 'zh-CN' })
    return await waitForDirectoryLabels(editor, anchors, decimalOnly)
  } finally {
    editor?.destroy()
    host.remove()
  }
}
