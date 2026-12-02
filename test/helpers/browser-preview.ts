import { createApp, defineComponent, h, ref } from 'vue'
import { DocxEditor } from '@docx-editor.dev/vue'
import type { DocxEditorRef } from '@docx-editor.dev/vue'
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import { bodyStoryRoot, paraIdOf, paragraphTextOf, storyParagraphs } from '@docx-editor.dev/core/store'
import { formatPageNumber } from '@docx-editor.dev/core/layout'
import '@docx-editor.dev/vue/styles.css'
import '../../src/style.css'

async function mount() {
  const response = await fetch('/__visual-document.docx', { cache: 'no-store' })
  if (!response.ok) throw new Error('只读工作稿不可用')
  const bytes = await response.arrayBuffer()
  const editor = ref<DocxEditorRef | null>(null)
  type Layout = ReturnType<NonNullable<DocxEditorInstance['surface']>['layout']>
  type Fragment = Layout['pages'][number]['fragments'][number]
  const hasEnd = (blocks: readonly Fragment[], id: string): boolean => blocks.some(block => block.kind === 'paragraph'
    ? block.paragraphId === id && block.paragraphEnd === true
    : block.rows.some(row => row.cells.some(cell => hasEnd(cell.blocks, id))))
  let lastPart: ReturnType<NonNullable<DocxEditorInstance['surface']>['session']['part']> | undefined
  let anchors: Record<string, string> = {}, tail: string | undefined
  let lastLayout: Layout | undefined, token = 0
  const inlineDrawings = (blocks: readonly Fragment[]): [string, string][] => blocks.flatMap(block => {
    if (block.kind !== 'paragraph') return block.rows.flatMap(row => row.cells.flatMap(cell => inlineDrawings(cell.blocks)))
    const anchor = anchors[block.paragraphId]
    return anchor ? block.lines.flatMap(line => (line.drawings ?? []).map(drawing =>
      [drawing.drawingNodeId, anchor] as [string, string])) : []
  })
  Object.assign(window, {
    visualReadiness() {
      const instance = editor.value?.getEditor() as DocxEditorInstance | undefined
      const state = instance?.snapshot()
      const layout = instance?.surface?.layout()
      return { loading:state?.isLoading, opening:state?.isOpening, parseError:Boolean(state?.parseError),
        resolving:instance?.fontMeasurement().resolving, fonts:document.fonts.status, pages:layout?.pages.length,
        tail:tail!==undefined, end:tail&&layout?.pages.some(page=>hasEnd(page.fragments,tail!)) }
    },
    visualPagination() {
      const instance = editor.value?.getEditor() as DocxEditorInstance | undefined
      const state = instance?.snapshot()
      const surface = instance?.surface
      if (!instance || !state || state.isLoading || state.isOpening || state.parseError || !surface ||
        instance.fontMeasurement().resolving || document.fonts.status !== 'loaded') return null
      const part = surface.session.part()
      if (part !== lastPart) {
        const root = bodyStoryRoot(part)
        if (!root) return null
        const paragraphs = storyParagraphs(root)
        anchors = Object.fromEntries(paragraphs.flatMap(node => {
          const id = paraIdOf(node)
          return id ? [[node.id, id.toUpperCase()]] : []
        }))
        tail = undefined
        for (let index = paragraphs.length - 1; index >= 0; index--) {
          const id = paragraphs[index].id
          if (paragraphTextOf(part, id)?.trim()) { tail = id; break }
        }
        lastPart = part
      }
      const layout = surface.layout()
      if (tail && !layout.pages.some(page => hasEnd(page.fragments, tail!))) return null
      if (lastLayout !== layout) { lastLayout = layout; token++ }
      return { pages: layout.pages.length, anchors, token,
        drawings: layout.pages.map(page => Object.fromEntries([
          ...inlineDrawings(page.fragments),
          ...(page.anchoredDrawings ?? []).filter(drawing =>
            !drawing.behindDocument && anchors[drawing.anchorParagraphId]).map(drawing =>
            [drawing.drawingNodeId, anchors[drawing.anchorParagraphId]]),
        ])),
        parityBlank: layout.pages.flatMap((page, i) => page.parityBlank ? [i+1] : []),
        labels: layout.pages.map((page, i) => {
          const source = page.pageFieldSource
          const format = source?.format
          if (page.parityBlank || (format && !['decimal', 'lowerRoman', 'upperRoman'].includes(format))) return null
          // Core defines an absent source as the default decimal PAGE field (no restart).
          if (source && (!Number.isSafeInteger(source.pageNumber) || source.pageNumber < 1)) return null
          return formatPageNumber(source?.pageNumber ?? i + 1, format)
        }) }
    },
    revealVisualPage(page: number) {
      const instance = editor.value?.getEditor() as DocxEditorInstance | undefined
      return instance?.surface?.revealPage(page - 1, { block: 'center', behavior: 'instant' }) ?? false
    },

  })
  createApp(defineComponent({
    setup: () => () => h('main', { class: 'editor-frame', style: { height: '100dvh' } }, [
      h(DocxEditor, { ref: editor, document: bytes, mode: 'view', rulers: false, navigation: false, colorMode: 'light', locale: 'zh-CN' }),
    ]),
  })).mount('#app')
}

void mount().catch(() => { document.documentElement.dataset.visualPreviewFailed = 'true' })
