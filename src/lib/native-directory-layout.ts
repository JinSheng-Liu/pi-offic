import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import { formatPageNumber } from '@docx-editor.dev/core/layout'
import { bodyStoryRoot, detectBodyTocs, listBookmarks, paragraphTextOf, resolveTocRowHeadings, storyParagraphs } from '@docx-editor.dev/core/store'

type Node = ReturnType<typeof storyParagraphs>[number]
type Layout = ReturnType<NonNullable<DocxEditorInstance['surface']>['layout']>
type Fragment = Layout['pages'][number]['fragments'][number]
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const pageInstruction = /^\s*PAGEREF\s+(?:"([^"\s]+)"|([^"\s\\]+))(?:\s+\\h)?\s*$/iu

function rowBookmark(paragraph: Node) {
  const codes: string[] = []
  const read = (node: Node) => {
    if (node.kind === 'textValue') return
    if (node.namespaceUri === word && node.localName === 'instrText') {
      codes.push(node.children.map(child => child.kind === 'textValue' ? child.value : '').join(''))
    } else for (const child of node.children) read(child)
  }
  read(paragraph)
  const matches = codes.map(code => pageInstruction.exec(code)).filter(match => match !== null)
  return matches.length === 1 ? matches[0]![1] ?? matches[0]![2] : undefined
}

function visitParagraphs(fragments: readonly Fragment[], visit: (fragment: Extract<Fragment, {kind:'paragraph'}>) => void) {
  for (const block of fragments) {
    if (block.kind === 'paragraph') visit(block)
    else for (const row of block.rows) for (const cell of row.cells) visitParagraphs(cell.blocks, visit)
  }
}

export type DirectoryPages = [bookmark: string, page: string][]

// undefined 表示分页还在进行，null 表示这个目录不能完整核对。
export function readNativeDirectoryLayout(editor: DocxEditorInstance, anchors?: readonly string[]): DirectoryPages | null | undefined {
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
  let rows: readonly [string | undefined, string | null | undefined][]
  if (anchors) {
    const bookmarks = new Map(listBookmarks(part).filter(bookmark => bookmark.copies === 1).map(bookmark => [bookmark.name,bookmark.start.paragraphId]))
    rows = anchors.map(anchor => [anchor,bookmarks.get(anchor)])
  } else {
    const [toc, ...extra] = detectBodyTocs(part)
    if (!toc || extra.length || !toc.resultParagraphIds.length || toc.resultParagraphIds.length > 1000) return null
    const excluded = new Set([toc.beginParagraphId, toc.endParagraphId, ...toc.resultParagraphIds])
    const targets = resolveTocRowHeadings(part, toc, editor.getOutline(), excluded)
    if (targets.length !== toc.resultParagraphIds.length || targets.some(id => !id || excluded.has(id))) return null
    const byId = new Map(paragraphs.map(p => [p.id, p]))
    rows = toc.resultParagraphIds.map((id,i) => {
      const paragraph = byId.get(id)
      return [paragraph && rowBookmark(paragraph),targets[i]]
    })
  }
  const targets = rows.map(row => row[1])
  if (!targets.length || targets.length > 1000 || targets.some(target => !target)) return null
  const wanted = new Set(targets), numberByTitle = new Map<string, string>()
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
  for (const [bookmark, target] of rows) {
    const page = target && numberByTitle.get(target)
    if (!bookmark || !page) return null
    pages.push([bookmark,page])
  }
  return new Set(pages.map(([key]) => key)).size === pages.length ? pages : null
}
