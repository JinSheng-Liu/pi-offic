import type { DocxEditorInstance } from '@docx-editor.dev/core/editor'
import { bodyStoryRoot, paraIdOf, paragraphTextOf, storyParagraphs } from '@docx-editor.dev/core/store'

const viewportSelector = '[data-testid="docx-editor-scroll"]'
const pageSelector = '.docx-page[data-page-index][data-materialized="true"]'
const fragmentSelector = '.docx-paragraph-fragment[data-paragraph-id]'

type Anchor = { id: string; nativeId: string | null; text: string; offset: number | null; top: number }
type ReadingAnchor = Anchor & { uniqueText: boolean }

function body(editor: DocxEditorInstance) {
  const part = editor.surface?.session.part()
  const root = part && bodyStoryRoot(part)
  return part && root ? { part, paragraphs: storyParagraphs(root) } : null
}

function textOf(part: NonNullable<ReturnType<typeof body>>['part'], id: string) {
  return paragraphTextOf(part, id) || ''
}

function lineOffset(line: HTMLElement) {
  const start = line.querySelector<HTMLElement>('[data-start]')?.dataset.start
  return start === undefined ? null : Number(start)
}

function captureAnchors(editor: DocxEditorInstance, pages: HTMLElement[], viewport: DOMRect): ReadingAnchor[] {
  const story = body(editor)
  if (!story) return []
  const nodes = new Map(story.paragraphs.map(node => [node.id, node]))
  const anchors: Anchor[] = []
  const seen = new Set<string>()
  for (const page of pages) {
    for (const fragment of page.querySelectorAll<HTMLElement>(fragmentSelector)) {
      const id = fragment.dataset.paragraphId!
      const node = nodes.get(id)
      if (!node || seen.has(id)) continue
      const box = fragment.getBoundingClientRect()
      if (box.bottom <= viewport.top || box.top >= viewport.bottom) continue
      const text = textOf(story.part, id)
      const nativeId = paraIdOf(node)?.toUpperCase() || null
      if (!nativeId && !text.trim()) continue
      const line = Array.from(fragment.querySelectorAll<HTMLElement>('.docx-line')).find(
        node => node.getBoundingClientRect().bottom > viewport.top + 1,
      )
      seen.add(id)
      anchors.push({ id, nativeId, text, offset: line ? lineOffset(line) : null,
        top: (line || fragment).getBoundingClientRect().top - viewport.top })
      if (anchors.length === 4) return uniqueAnchors(story, anchors)
    }
  }
  return uniqueAnchors(story, anchors)
}

function indexAnchors(story: NonNullable<ReturnType<typeof body>>, anchors: Anchor[]) {
  const ids = new Map<string, string | null>()
  const texts = new Map<string, string | null>()
  const wantedIds = new Set(anchors.map(anchor => anchor.nativeId))
  const wantedTexts = new Set(anchors.map(anchor => anchor.text).filter(text => text.trim()))
  for (const node of story.paragraphs) {
    const nativeId = paraIdOf(node)?.toUpperCase()
    if (nativeId && wantedIds.has(nativeId)) ids.set(nativeId, ids.has(nativeId) ? null : node.id)
    if (wantedTexts.size) {
      const text = textOf(story.part, node.id)
      if (wantedTexts.has(text)) texts.set(text, texts.has(text) ? null : node.id)
    }
  }
  return { ids, texts }
}

function uniqueAnchors(story: NonNullable<ReturnType<typeof body>>, anchors: Anchor[]): ReadingAnchor[] {
  if (!anchors.length) return []
  const { ids, texts } = indexAnchors(story, anchors)
  return anchors.map(anchor => ({ ...anchor,
    nativeId: anchor.nativeId && ids.get(anchor.nativeId) === anchor.id ? anchor.nativeId : null,
    uniqueText: texts.get(anchor.text) === anchor.id,
  }))
}

function resolveAnchor(editor: DocxEditorInstance, anchors: ReadingAnchor[]) {
  const story = body(editor)
  if (!story || !anchors.length) return null
  const { ids, texts } = indexAnchors(story, anchors)
  for (const anchor of anchors) {
    const id = (anchor.nativeId && ids.get(anchor.nativeId)) || (anchor.uniqueText && texts.get(anchor.text))
    if (id) return { ...anchor, id, offset: textOf(story.part, id) === anchor.text ? anchor.offset : null }
  }
  return null
}

function findAnchorNode(scroll: HTMLElement, id: string, offset: number | null) {
  const fragments = scroll.querySelectorAll<HTMLElement>(`${fragmentSelector}[data-paragraph-id="${CSS.escape(id)}"]`)
  if (offset !== null) {
    const runs = scroll.querySelectorAll<HTMLElement>(`[data-paragraph-id="${CSS.escape(id)}"][data-start][data-end]`)
    for (const run of runs) {
      if (Number(run.dataset.start) <= offset && offset < Number(run.dataset.end))
        return run.closest<HTMLElement>('.docx-line') || run
    }
    // 跨页续段可能尚未挂载目标行；先从块起始位置向后查找，
    // 再回退到片段匹配。
    return null
  }
  return fragments[0] || null
}

function visiblePages(scroll: HTMLElement, viewport: DOMRect) {
  return Array.from(scroll.querySelectorAll<HTMLElement>(pageSelector)).filter(page => {
    const box = page.getBoundingClientRect()
    return box.bottom > viewport.top && box.top < viewport.bottom
  })
}

// 单编辑器单滚动视口：仅在替换文稿期间覆盖一层静态快照，
// 遮住 SDK 尚未完成重排或加载时的过渡画面；
// 该过渡层内容绝不会序列化回文档。
export function keepDraftReadingPosition(frame: HTMLElement, editor: DocxEditorInstance) {
  const scroll = frame.querySelector<HTMLElement>(viewportSelector)
  const oldPages = scroll?.querySelector('.docx-pages')
  if (!scroll || !oldPages || !scroll.clientHeight) return null
  const view = scroll.ownerDocument.defaultView!
  const layer = scroll.ownerDocument.createElement('div')
  layer.className = 'docx-editor docx-paginated-surface studio-draft-viewport-hold'
  layer.setAttribute('aria-hidden', 'true')
  layer.inert = true
  let anchors: ReadingAnchor[] = []
  let originalTop = scroll.scrollTop
  let originalLeft = scroll.scrollLeft
  let scrollDelta = 0
  let lastTop = originalTop
  let lastLeft = originalLeft
  let scrollLeftDelta = 0
  let intendedScroll = false
  let disposed = false

  function remember() {
    if (!scroll || !oldPages?.isConnected) return
    const viewport = scroll.getBoundingClientRect()
    const pages = visiblePages(scroll, viewport)
    if (!pages.length) return
    const host = frame.getBoundingClientRect()
    const boxes = pages.map(page => page.getBoundingClientRect())
    anchors = captureAnchors(editor, pages, viewport)
    originalTop = lastTop = scroll.scrollTop
    originalLeft = lastLeft = scroll.scrollLeft
    Object.assign(layer.style, { left: `${viewport.left - host.left}px`, top: `${viewport.top - host.top}px`,
      width: `${viewport.width}px`, height: `${viewport.height}px` })
    layer.replaceChildren(...pages.map((page, i) => {
      const copy = page.cloneNode(true) as HTMLElement
      const box = boxes[i]!
      const style = view.getComputedStyle(page)
      Object.assign(copy.style, { left: `${box.left - viewport.left}px`, top: `${box.top - viewport.top}px`,
        width: `${box.width}px`, height: `${box.height}px`, backgroundColor: style.backgroundColor, boxShadow: style.boxShadow })
      copy.removeAttribute('id')
      return copy
    }))
  }

  remember()
  if (!layer.childElementCount) return null
  frame.append(layer)
  frame.classList.add('is-draft-handoff')

  function onIntent() {
    if (!oldPages?.isConnected) {
      intendedScroll = true
      lastTop = scroll!.scrollTop
      lastLeft = scroll!.scrollLeft
    }
  }
  function onScroll(event: Event) {
    if (oldPages?.isConnected) remember()
    else if (!event.isTrusted) {
      // SDK 在恢复坐标后会主动派发一次合成滚动事件。
      lastTop = scroll!.scrollTop
      lastLeft = scroll!.scrollLeft
    } else if (intendedScroll) {
      const { scrollTop, scrollLeft } = scroll!
      scrollDelta += scrollTop - lastTop
      scrollLeftDelta += scrollLeft - lastLeft
      lastTop = scrollTop
      lastLeft = scrollLeft
    }
  }
  for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    scroll.addEventListener(name, onIntent, { capture: true, passive: true })
  scroll.addEventListener('scroll', onScroll, { passive: true })

  function dispose() {
    disposed = true
    for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
      scroll!.removeEventListener(name, onIntent, true)
    scroll!.removeEventListener('scroll', onScroll)
    layer.remove()
    frame.classList.remove('is-draft-handoff')
  }

  async function restore(isCurrent: () => boolean) {
    if (disposed || !isCurrent() || !scroll!.isConnected || oldPages?.isConnected) return
    // 不将用于定位新锚点的程序化滚动计为用户主动滚动。
    intendedScroll = false
    // SDK 已完成重排并恢复像素偏移，按新挂载的文档树重新解析锚点，
    // 绝不把旧版 SDK 块索引当作稳定标识。
    const anchor = resolveAnchor(editor, anchors)
    const move = (top: number) => scroll!.scrollTo({ top, left: originalLeft + scrollLeftDelta, behavior: 'instant' })
    if (!anchor) { move(originalTop + scrollDelta); return }
    let node = findAnchorNode(scroll!, anchor.id, anchor.offset)
    if (!node && editor.scrollToBlock(anchor.id, { block: 'start', offsetPx: 0 })) {
      // 屏外虚拟分页可能需要等待一帧绘制周期才能完成内容挂载。
      await new Promise<void>(resolve => {
        const timeout = view.setTimeout(() => { view.cancelAnimationFrame(frame); resolve() }, 100)
        const frame = view.requestAnimationFrame(() => { view.clearTimeout(timeout); resolve() })
      })
      if (disposed || !isCurrent()) return
      node = findAnchorNode(scroll!, anchor.id, anchor.offset) || findAnchorNode(scroll!, anchor.id, null)
    }
    const top = node
      ? scroll!.scrollTop + node.getBoundingClientRect().top - scroll!.getBoundingClientRect().top - anchor.top
      : originalTop
    move(top + scrollDelta)
  }

  return { restore, dispose }
}
