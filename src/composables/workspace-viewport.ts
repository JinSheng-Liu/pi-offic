import { computed, nextTick, ref, watch, type Ref } from 'vue'

export function useWorkspaceViewport(documentId: Ref<string>, templatesPageOpen: Ref<boolean>) {
  // 视口响应式断点与移动端文档子视图切换
  const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 1280)
  const isMobile = computed(() => viewportWidth.value <= 768)
  const isCompactViewport = computed(() => viewportWidth.value <= 1024)
  const mobileDocPane = ref<'editor' | 'assistant'>('editor')

  // 固定侧栏保留用户偏好，浮层抽屉按当前视图单独开关。
  const sidebarDockOpen = ref(true)
  const sidebarDrawerOpen = ref(false)
  const sidebarToggleRef = ref<HTMLButtonElement | null>(null)
  let sidebarReturnFocus: HTMLElement | null = null
  const desktopOverlaySidebar = computed(
    () => !isMobile.value && Boolean(documentId.value) && !templatesPageOpen.value,
  )
  const sidebarOverlayMode = computed(() => isMobile.value || desktopOverlaySidebar.value)
  const sidebarOpen = computed(() => sidebarOverlayMode.value ? sidebarDrawerOpen.value : sidebarDockOpen.value)

  function toggleSidebar() {
    if (!sidebarOverlayMode.value) {
      sidebarDockOpen.value = !sidebarDockOpen.value
      return
    }
    if (sidebarDrawerOpen.value) {
      closeSidebarDrawer()
      return
    }
    sidebarReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sidebarDrawerOpen.value = true
    void nextTick(() => {
      if (sidebarDrawerOpen.value) sidebarToggleRef.value?.focus()
    })
  }

  function closeSidebarDrawer() {
    if (!sidebarDrawerOpen.value) return
    sidebarDrawerOpen.value = false
    const trigger = sidebarReturnFocus
    sidebarReturnFocus = null
    void nextTick(() => {
      if (sidebarDrawerOpen.value || document.querySelector('dialog[open]')) return
      if (trigger?.isConnected && trigger.getClientRects().length) {
        trigger.focus()
        return
      }
      const visibleTrigger = Array.from(
        document.querySelectorAll<HTMLButtonElement>('button[aria-controls="studio-sidebar"]'),
      ).find(button => button.getClientRects().length)
      visibleTrigger?.focus()
    })
  }

  function keepSidebarTabFocus(event: KeyboardEvent) {
    const sidebar = document.getElementById('studio-sidebar')
    if (!sidebar) return
    const controls = Array.from(sidebar.querySelectorAll<HTMLElement>('button, input'))
      .filter(control => !control.matches(':disabled') && control.tabIndex >= 0 && control.getClientRects().length)
    const first = controls[0]
    const last = controls.at(-1)
    const boundary = event.shiftKey ? first : last
    if (document.activeElement !== boundary) return
    event.preventDefault()
    const next = event.shiftKey ? last : first
    next?.focus()
  }

  watch([sidebarOverlayMode, isMobile], closeSidebarDrawer)


  // 桌面端对话区左右拖拽缩放（支持双击复原、键盘调节与持久化）
  const DEFAULT_ASSISTANT_WIDTH = 368
  const MIN_ASSISTANT_WIDTH = 300
  const maxAssistantWidth = computed(() => {
    const usable = Math.max(360, viewportWidth.value - 68)
    return Math.max(MIN_ASSISTANT_WIDTH + 60, Math.min(760, Math.floor(usable * 0.62)))
  })
  function clampAssistantWidth(width: number) {
    return Math.round(Math.min(maxAssistantWidth.value, Math.max(MIN_ASSISTANT_WIDTH, width)))
  }
  const storedAssistantWidth = Number(localStorage.getItem('pi-docx-assistant-width') || 0)
  const assistantWidth = ref(
    storedAssistantWidth >= MIN_ASSISTANT_WIDTH
      ? clampAssistantWidth(storedAssistantWidth)
      : DEFAULT_ASSISTANT_WIDTH,
  )
  const resizingAssistant = ref(false)
  let resizeStartX = 0
  let resizeStartWidth = DEFAULT_ASSISTANT_WIDTH

  function saveAssistantWidth(width: number) {
    localStorage.setItem('pi-docx-assistant-width', String(width))
  }

  function onAssistantResizeStart(event: PointerEvent) {
    if (isMobile.value) return
    event.preventDefault()
    const target = event.currentTarget as HTMLElement | null
    target?.setPointerCapture?.(event.pointerId)
    resizingAssistant.value = true
    resizeStartX = event.clientX
    resizeStartWidth = assistantWidth.value
  }

  function onAssistantResizeMove(event: PointerEvent) {
    if (!resizingAssistant.value) return
    const deltaX = resizeStartX - event.clientX
    assistantWidth.value = clampAssistantWidth(resizeStartWidth + deltaX)
  }

  function onAssistantResizeEnd(event: PointerEvent) {
    if (!resizingAssistant.value) return
    const target = event.currentTarget as HTMLElement | null
    if (target?.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId)
    }
    resizingAssistant.value = false
    saveAssistantWidth(assistantWidth.value)
  }

  function resetAssistantWidth() {
    assistantWidth.value = clampAssistantWidth(DEFAULT_ASSISTANT_WIDTH)
    saveAssistantWidth(assistantWidth.value)
  }


  function onAssistantResizerKeydown(event: KeyboardEvent) {
    if (isMobile.value) return
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      assistantWidth.value = clampAssistantWidth(assistantWidth.value + 24)
      saveAssistantWidth(assistantWidth.value)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      assistantWidth.value = clampAssistantWidth(assistantWidth.value - 24)
      saveAssistantWidth(assistantWidth.value)
    } else if (event.key === 'Home') {
      event.preventDefault()
      resetAssistantWidth()
    }
  }

  function updateViewportWidth() {
    viewportWidth.value = window.innerWidth
    assistantWidth.value = clampAssistantWidth(assistantWidth.value)
  }
  return {
    isMobile, isCompactViewport, mobileDocPane, sidebarToggleRef, sidebarDrawerOpen, desktopOverlaySidebar,
    sidebarOverlayMode, sidebarOpen,
    toggleSidebar, closeSidebarDrawer, keepSidebarTabFocus,
    MIN_ASSISTANT_WIDTH, maxAssistantWidth, assistantWidth, resizingAssistant,
    onAssistantResizeStart, onAssistantResizeMove, onAssistantResizeEnd, resetAssistantWidth,
    onAssistantResizerKeydown, updateViewportWidth,
  }
}
