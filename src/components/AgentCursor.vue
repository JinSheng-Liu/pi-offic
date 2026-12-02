<script setup lang="ts">
import { ref, watch, onUnmounted } from 'vue'

const props = defineProps<{
  active: boolean
  blockId?: string
  blockIds?: string[]
  actionText?: string
  snippetText?: string
  frameElement?: HTMLElement | null
}>()

type OverlayRect = {
  key: string
  left: number
  top: number
  width: number
  height: number
}

const viewportRef = ref<HTMLElement | null>(null)
const viewportStyle = ref<Record<string, string>>({})
const railStyle = ref<Record<string, string>>({ opacity: '0' })
const highlights = ref<OverlayRect[]>([])
const visible = ref(false)
let cleanup = () => {}

function clampRectToBounds(
  rect: { left: number; top: number; right: number; bottom: number },
  bounds: { left: number; top: number; right: number; bottom: number },
) {
  const left = Math.max(rect.left, bounds.left)
  const top = Math.max(rect.top, bounds.top)
  const right = Math.min(rect.right, bounds.right)
  const bottom = Math.min(rect.bottom, bounds.bottom)
  if (right - left < 2 || bottom - top < 2) return null
  return { left, top, right, bottom }
}

watch(
  () => [props.active, props.blockId, props.blockIds, props.frameElement] as const,
  () => {
    cleanup()
    const frame = props.frameElement
    if (!props.active || !frame) {
      visible.value = false
      highlights.value = []
      railStyle.value = { opacity: '0' }
      return
    }

    let disposed = false
    let raf = 0
    let observedScrollEl: HTMLElement | null = null

    const schedule = () => {
      if (!disposed && !raf) raf = requestAnimationFrame(update)
    }

    const bindScrollTarget = (target: HTMLElement) => {
      if (observedScrollEl === target) return
      observedScrollEl?.removeEventListener('scroll', schedule)
      observedScrollEl = target
      observedScrollEl.addEventListener('scroll', schedule, { passive: true })
    }

    const update = () => {
      raf = 0
      if (disposed) return

      const ids = Array.from(
        new Set(
          props.blockIds?.length ? props.blockIds : props.blockId ? [props.blockId] : [],
        ),
      )
      if (!ids.length) {
        visible.value = false
        highlights.value = []
        railStyle.value = { opacity: '0' }
        return
      }

      const hostRect =
        viewportRef.value?.parentElement?.getBoundingClientRect() ||
        frame.getBoundingClientRect()
      const scrollContainer =
        frame.querySelector<HTMLElement>('[data-testid="docx-editor-scroll"]') || frame
      bindScrollTarget(scrollContainer)

      const scrollRect = scrollContainer.getBoundingClientRect()
      if (scrollRect.width <= 0 || scrollRect.height <= 0) {
        visible.value = false
        highlights.value = []
        railStyle.value = { opacity: '0' }
        return
      }

      viewportStyle.value = {
        left: `${Math.round(scrollRect.left - hostRect.left)}px`,
        top: `${Math.round(scrollRect.top - hostRect.top)}px`,
        width: `${Math.round(scrollRect.width)}px`,
        height: `${Math.round(scrollRect.height)}px`,
      }

      // 只读查询目标段落坐标，绝不修改 @docx-editor.dev/vue 内部节点的 class 或行内样式
      const nextHighlights: OverlayRect[] = []
      const pageBuckets = new Map<
        HTMLElement | null,
        { left: number; top: number; bottom: number }
      >()

      for (const id of ids) {
        const nodes = Array.from(
          scrollContainer.querySelectorAll<HTMLElement>(
            `[data-paragraph-id="${CSS.escape(id)}"]`,
          ),
        )
        if (!nodes.length) continue

        const roots = new Set<HTMLElement>()
        for (const node of nodes) {
          let root = node
          while (root.parentElement?.dataset.paragraphId === id) {
            root = root.parentElement
          }
          roots.add(root)
        }

        for (const el of roots) {
          const rawRect = el.getBoundingClientRect()
          if (rawRect.width < 2 || rawRect.height < 2) continue
          const pageEl = el.closest<HTMLElement>('.docx-page-content')
          const pageBounds = pageEl ? pageEl.getBoundingClientRect() : scrollRect
          const clipBounds = clampRectToBounds(pageBounds, scrollRect)
          if (!clipBounds) continue
          const clipped = clampRectToBounds(rawRect, clipBounds)
          if (!clipped) continue

          const relLeft = Math.round(clipped.left - scrollRect.left)
          const relTop = Math.round(clipped.top - scrollRect.top)
          const relWidth = Math.round(clipped.right - clipped.left)
          const relHeight = Math.round(clipped.bottom - clipped.top)

          nextHighlights.push({
            key: `${id}-${relTop}-${relLeft}`,
            left: relLeft,
            top: relTop,
            width: relWidth,
            height: relHeight,
          })

          const bucket = pageBuckets.get(pageEl)
          if (!bucket) {
            pageBuckets.set(pageEl, {
              left: relLeft,
              top: relTop,
              bottom: relTop + relHeight,
            })
          } else {
            bucket.left = Math.min(bucket.left, relLeft)
            bucket.top = Math.min(bucket.top, relTop)
            bucket.bottom = Math.max(bucket.bottom, relTop + relHeight)
          }
        }
      }

      highlights.value = nextHighlights.slice(0, 24)

      const primaryBucket = pageBuckets.values().next().value
      if (primaryBucket && nextHighlights.length) {
        const railX = Math.max(6, primaryBucket.left - 10)
        const railY = primaryBucket.top
        const railH = Math.max(14, primaryBucket.bottom - primaryBucket.top)

        visible.value = true
        railStyle.value = {
          transform: `translate3d(${railX}px, ${railY}px, 0)`,
          height: `${railH}px`,
          opacity: '1',
        }
        return
      }

      visible.value = false
      railStyle.value = { opacity: '0' }
    }

    const observer = new MutationObserver(schedule)
    observer.observe(frame, { childList: true, subtree: true })
    const resize = new ResizeObserver(schedule)
    resize.observe(frame)
    schedule()

    cleanup = () => {
      disposed = true
      cancelAnimationFrame(raf)
      observedScrollEl?.removeEventListener('scroll', schedule)
      observedScrollEl = null
      observer.disconnect()
      resize.disconnect()
    }
  },
  { immediate: true, flush: 'post' },
)

onUnmounted(() => {
  cleanup()
})
</script>

<template>
  <div
    v-show="active && visible"
    ref="viewportRef"
    class="proofing-viewport"
    :style="viewportStyle"
    aria-hidden="true"
  >
    <div
      v-for="rect in highlights"
      :key="rect.key"
      class="proofing-highlight-rect"
      :style="{
        left: `${rect.left - 3}px`,
        top: `${rect.top - 1}px`,
        width: `${rect.width + 6}px`,
        height: `${rect.height + 2}px`,
      }"
    />
    <div class="proofing-rail-line" :style="railStyle" />
  </div>
</template>
