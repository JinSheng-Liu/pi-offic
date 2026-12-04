import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import { formatPageNumber } from '@docx-editor.dev/core/layout'
import { bodyStoryRoot, listBookmarks, paragraphTextOf, storyParagraphs } from '@docx-editor.dev/core/store'

type Layout = ReturnType<NonNullable<DocxEditorInstance['surface']>['layout']>
type Fragment = Layout['pages'][number]['fragments'][number]

function visitParagraphs(fragments: readonly Fragment[], visit: (fragment: Extract<Fragment, {kind:'paragraph'}>) => void) {
  for (const block of fragments) {
    if (block.kind === 'paragraph') visit(block)
    else for (const row of block.rows) for (const cell of row.cells) visitParagraphs(cell.blocks, visit)
  }
}

export type DirectoryPages = [bookmark: string, page: string][]

// undefined 表示分页还在进行，null 表示这个目录不能完整核对。
export function readNativeDirectoryLayout(editor: DocxEditorInstance, anchors: readonly string[]): DirectoryPages | null | undefined {
  const surface = editor.surface, snapshot = editor.snapshot()
  if (snapshot.parseError) return null
  if (!surface || snapshot.isLoading || snapshot.isOpening || editor.fontMeasurement().resolving || document.fonts.status !== 'loaded') return
  const part = surface.session.part(), root = bodyStoryRoot(part)
  if (!root) return null
  const layout = surface.layout(), paragraphs = storyParagraphs(root)
  let tail: string | undefined
  for (let index = paragraphs.length - 1; index >= 0; index--) {
    const paragraph = paragraphs[index]!
    if (paragraphTextOf(part, paragraph.id)?.trim()) { tail = paragraph.id; break }
  }
  if (!anchors.length || anchors.length > 1000 || new Set(anchors).size !== anchors.length) return null
  const bookmarks = new Map(listBookmarks(part).filter(bookmark => bookmark.copies === 1).map(bookmark => [bookmark.name,bookmark.start.paragraphId]))
  const wanted = new Set(anchors.map(anchor => bookmarks.get(anchor)))
  const numberByTitle = new Map<string, string>()
  let ready = false
  for (const [i, page] of layout.pages.entries()) {
    const source = page.pageFieldSource
    const value = !page.parityBlank && formatPageNumber(source?.pageNumber ?? i + 1, source?.format)
    visitParagraphs(page.fragments, p => {
      if (p.paragraphId === tail && p.paragraphEnd) ready = true
      if (value && wanted.has(p.paragraphId) && !numberByTitle.has(p.paragraphId)) numberByTitle.set(p.paragraphId, value)
    })
  }
  if (!ready) return
  const pages: DirectoryPages = []
  for (const bookmark of anchors) {
    const target = bookmarks.get(bookmark)
    const page = target && numberByTitle.get(target)
    if (page) pages.push([bookmark,page])
  }
  return pages
}
