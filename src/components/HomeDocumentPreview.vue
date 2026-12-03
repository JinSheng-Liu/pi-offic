<script setup lang="ts">
import { FileText } from '@lucide/vue'
import { mountPaginatedSurface } from '@docx-editor.dev/core/editor'
import { ref, watch } from 'vue'
import {
  nextPaintFrame,
  prepareFirstPagePreviewBytes,
  yieldToMain,
} from '../lib/prepare-first-page-preview'

export type PreviewState = 'loading' | 'ready' | 'unavailable'

const props = defineProps<{ file: File }>()
const emit = defineEmits<{ stateChange: [state: PreviewState] }>()

const viewport = ref<HTMLElement | null>(null)
const sheet = ref<HTMLElement | null>(null)
const state = ref<PreviewState>('loading')

function setState(next: PreviewState) {
  state.value = next
  emit('stateChange', next)
}

watch([() => props.file, viewport, sheet], async ([file, frame, host], _, onCleanup) => {
  if (!frame || !host) return

  let cancelled = false
  let surface: ReturnType<typeof mountPaginatedSurface> | undefined
  let paper: HTMLElement | null = null
  let fitRaf = 0
  let cachedMetrics: { width: number; height: number; offsetLeft: number; offsetTop: number } | null = null

  function measurePaperMetrics(hostEl: HTMLElement, target: HTMLElement) {
    const prevTransform = hostEl.style.transform
    hostEl.style.transform = 'none'
    const bounds = target.getBoundingClientRect()
    const origin = hostEl.getBoundingClientRect()
    hostEl.style.transform = prevTransform
    if (!bounds.width || !bounds.height) return null
    return {
      width: bounds.width,
      height: bounds.height,
      offsetLeft: bounds.left - origin.left,
      offsetTop: bounds.top - origin.top,
    }
  }

  function fitPageNow() {
    fitRaf = 0
    if (!frame || !host || cancelled || !frame.clientWidth || !frame.clientHeight) return
    const firstPage = paper?.isConnected
      ? paper
      : host.querySelector<HTMLElement>('.docx-page[data-page-index="0"]')
    if (!firstPage) return

    if (paper !== firstPage) {
      if (paper) sizeObserver.unobserve(paper)
      paper = firstPage
      cachedMetrics = null
      sizeObserver.observe(paper)
    }

    // 仅在首次发现或页面固有宽高发生变化时才重测，避免 resize 时重置 transform 造成抖动与重排
    const intrinsicW = paper.offsetWidth
    const intrinsicH = paper.offsetHeight
    if (
      !cachedMetrics ||
      (intrinsicW > 0 && Math.abs(intrinsicW - cachedMetrics.width) > 1) ||
      (intrinsicH > 0 && Math.abs(intrinsicH - cachedMetrics.height) > 1)
    ) {
      cachedMetrics = measurePaperMetrics(host, paper)
    }
    if (!cachedMetrics) return

    const scale = Math.min(
      frame.clientWidth / cachedMetrics.width,
      frame.clientHeight / cachedMetrics.height,
    )
    const x =
      (frame.clientWidth - cachedMetrics.width * scale) / 2 - cachedMetrics.offsetLeft * scale
    const y =
      (frame.clientHeight - cachedMetrics.height * scale) / 2 - cachedMetrics.offsetTop * scale
    host.style.transform = `translate(${x}px, ${y}px) scale(${scale})`

    // 首页一旦完成定位，立即断开全树 MutationObserver，阻止后续隐藏页触发重排
    pagesObserver.disconnect()
    if (state.value !== 'ready') {
      setState('ready')
    }
  }

  function scheduleFit() {
    if (cancelled || fitRaf) return
    fitRaf = requestAnimationFrame(fitPageNow)
  }

  const sizeObserver = new ResizeObserver(scheduleFit)
  const pagesObserver = new MutationObserver(scheduleFit)

  onCleanup(() => {
    cancelled = true
    if (fitRaf) {
      cancelAnimationFrame(fitRaf)
      fitRaf = 0
    }
    sizeObserver.disconnect()
    pagesObserver.disconnect()
    if (surface?.ok) surface.surface.destroy()
    host.replaceChildren()
    host.style.transform = ''
  })

  setState('loading')
  try {
    // 先保证浏览器完成加载态 UI 和文件夹展开首帧绘制，再启动离线程裁剪与文档挂载
    await nextPaintFrame()
    if (cancelled) return

    const preparedBytes = await prepareFirstPagePreviewBytes(file, () => cancelled)
    if (cancelled || !preparedBytes || !preparedBytes.byteLength) {
      if (!cancelled) setState('unavailable')
      return
    }

    await yieldToMain()
    if (cancelled) return

    surface = mountPaginatedSurface(host, preparedBytes, { editingMode: 'view', locale: 'zh-CN' })
    // 若裁剪后的轻量包在极端文档上挂载失败，自动降级用原文件字节重试一次
    if (!surface.ok && preparedBytes.byteLength !== file.size) {
      host.replaceChildren()
      await yieldToMain()
      if (cancelled) return
      const fullBytes = new Uint8Array(await file.arrayBuffer())
      if (cancelled) return
      surface = mountPaginatedSurface(host, fullBytes, { editingMode: 'view', locale: 'zh-CN' })
    }

    if (!surface.ok) {
      setState('unavailable')
      return
    }

    sizeObserver.observe(frame)
    pagesObserver.observe(host, { childList: true, subtree: true })
    fitPageNow()
  } catch {
    if (!cancelled) setState('unavailable')
  }
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div ref="viewport" class="doc-thumbnail" :data-preview-state="state">
    <div
      ref="sheet"
      class="doc-thumbnail-surface"
      :class="{ 'is-ready': state === 'ready' }"
      inert
      aria-hidden="true"
    />

    <!-- 加载态：对齐在文件夹露出的顶部可见带内（避免被前袋遮挡），骨架屏 + 进度指示 -->
    <div v-if="state === 'loading'" role="status" class="doc-thumbnail-loading" aria-label="正在解析文档首页预览">
      <div class="doc-skeleton-head">
        <span class="doc-skeleton-bar is-title" />
        <progress class="studio-loading-spinner doc-skeleton-spinner" aria-hidden="true" />
      </div>
      <div class="doc-skeleton-lines" aria-hidden="true">
        <span class="doc-skeleton-bar is-w90" />
        <span class="doc-skeleton-bar is-w74" />
        <span class="doc-skeleton-bar is-w56" />
      </div>
    </div>

    <span v-else-if="state === 'unavailable'" role="status" class="doc-thumbnail-status">
      <FileText :size="15" aria-hidden="true" />
      <span>预览不可用</span>
    </span>
  </div>
</template>

<style scoped>
.doc-thumbnail {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  isolation: isolate;
  content-visibility: auto;
  contain-intrinsic-size: auto 280px auto 396px;
  background: #ffffff;
  color: #6f6d68;
}

@supports not (content-visibility: auto) {
  .doc-thumbnail {
    contain: layout style paint;
  }
}

.doc-thumbnail-surface {
  position: absolute;
  inset: 0 auto auto 0;
  width: 1120px;
  transform-origin: top left;
  opacity: 0;
  transition: opacity 0.22s ease-out;
}

.doc-thumbnail-surface.is-ready {
  opacity: 1;
}

.doc-thumbnail-surface :deep(.docx-page:not([data-page-index='0'])) {
  display: none;
}

/* 顶部可见纸张区域（约 104px 高）内呈现极简纸面骨架与加载环 */
.doc-thumbnail-loading {
  position: absolute;
  inset: 0 0 auto 0;
  height: 108px;
  padding: 15px 18px 10px;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: 11px;
  background: #ffffff;
}

.doc-skeleton-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.doc-skeleton-spinner {
  --size: 13px;
  --thickness: 1.8px;
  --spinner-color: #b83a2e;
  --track-color: rgba(17, 17, 20, 0.1);
}

.doc-skeleton-lines {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.doc-skeleton-bar {
  display: block;
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(90deg, #ececf0 0%, #f5f5f8 50%, #ececf0 100%);
  background-size: 200% 100%;
}

.doc-skeleton-bar.is-title {
  width: 44%;
  height: 8px;
}

.doc-skeleton-bar.is-w90 {
  width: 92%;
}

.doc-skeleton-bar.is-w74 {
  width: 74%;
}

.doc-skeleton-bar.is-w56 {
  width: 56%;
}

@media (prefers-reduced-motion: no-preference) {
  .doc-skeleton-bar {
    animation: doc-skeleton-shimmer 1.35s ease-in-out infinite;
  }

  @keyframes doc-skeleton-shimmer {
    0% {
      background-position: 100% 0;
    }
    100% {
      background-position: -100% 0;
    }
  }
}

.doc-thumbnail-status {
  position: absolute;
  inset: 0 0 auto 0;
  height: 104px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: #ffffff;
  color: #7c7b82;
  font-size: 11px;
}
</style>
