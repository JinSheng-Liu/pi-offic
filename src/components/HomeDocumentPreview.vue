<script setup lang="ts">
import { FileText, LoaderCircle } from '@lucide/vue'
import { mountPaginatedSurface } from '@docx-editor.dev/core/editor'
import { ref, watch } from 'vue'

const props = defineProps<{ file: File }>()
const viewport = ref<HTMLElement | null>(null)
const sheet = ref<HTMLElement | null>(null)
const state = ref<'loading' | 'ready' | 'unavailable'>('loading')

watch([() => props.file, viewport, sheet], async ([file, frame, host], _, onCleanup) => {
  if (!frame || !host) return

  let cancelled = false
  let surface: ReturnType<typeof mountPaginatedSurface> | undefined
  let paper: HTMLElement | null = null

  function fitPage() {
    if (!frame || !host || cancelled || !frame.clientWidth) return
    const firstPage = host.querySelector<HTMLElement>('.docx-page[data-page-index="0"]')
    if (!firstPage) return
    if (paper !== firstPage) {
      if (paper) sizeObserver.unobserve(paper)
      paper = firstPage
      sizeObserver.observe(paper)
    }

    host.style.transform = 'none'
    const bounds = paper.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    const origin = host.getBoundingClientRect()
    const scale = Math.min(frame.clientWidth / bounds.width, frame.clientHeight / bounds.height)
    const x = (frame.clientWidth - bounds.width * scale) / 2 - (bounds.left - origin.left) * scale
    const y = (frame.clientHeight - bounds.height * scale) / 2 - (bounds.top - origin.top) * scale
    host.style.transform = 'translate(' + x + 'px, ' + y + 'px) scale(' + scale + ')'
    state.value = 'ready'
  }

  const sizeObserver = new ResizeObserver(fitPage)
  const pagesObserver = new MutationObserver(fitPage)
  onCleanup(() => {
    cancelled = true
    sizeObserver.disconnect()
    pagesObserver.disconnect()
    if (surface?.ok) surface.surface.destroy()
    host.replaceChildren()
  })

  state.value = 'loading'
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (cancelled) return
    surface = mountPaginatedSurface(host, bytes, { editingMode: 'view', locale: 'zh-CN' })
    if (!surface.ok) {
      state.value = 'unavailable'
      return
    }
    sizeObserver.observe(frame)
    pagesObserver.observe(host, { childList: true, subtree: true })
    fitPage()
  } catch {
    if (!cancelled) state.value = 'unavailable'
  }
}, { immediate: true, flush: 'post' })
</script>

<template>
  <div ref="viewport" class="doc-thumbnail" :data-preview-state="state">
    <div ref="sheet" class="doc-thumbnail-surface" inert aria-hidden="true" />
    <span v-if="state !== 'ready'" role="status" class="doc-thumbnail-status">
      <LoaderCircle v-if="state === 'loading'" class="spin" :size="19" aria-hidden="true" />
      <FileText v-else :size="19" aria-hidden="true" />
      {{ state === 'loading' ? '加载预览' : '预览不可用' }}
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
  background: white;
  color: #6f6d68;
}

.doc-thumbnail-surface {
  position: absolute;
  inset: 0 auto auto 0;
  width: 1120px;
  transform-origin: top left;
}

.doc-thumbnail-surface :deep(.docx-page:not([data-page-index='0'])) {
  display: none;
}

.doc-thumbnail-status {
  position: absolute;
  inset: 0;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 8px;
  background: white;
  font-size: 11px;
}
</style>
