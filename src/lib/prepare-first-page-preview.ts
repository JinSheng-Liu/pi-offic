import { FIRST_PAGE_SLICE_THRESHOLD_BYTES, sliceDocxFirstPage } from './docx-first-page'

type SchedulerLike = {
  yield?: () => Promise<void>
}

/**
 * 让出主线程以保障动画与用户输入响应（优先使用 scheduler.yield()，不支持时降级为 setTimeout）。
 */
export async function yieldToMain(): Promise<void> {
  const win = typeof window !== 'undefined' ? (window as Window & { scheduler?: SchedulerLike }) : null
  if (win && 'scheduler' in win && typeof win.scheduler?.yield === 'function') {
    await win.scheduler.yield()
    return
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

/**
 * 等待浏览器完成一次实际绘制帧，确保加载态 UI 先上屏再启动重解析。
 */
export function nextPaintFrame(): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
}

let previewWorker: Worker | null = null
let workerRequestId = 0
const pendingRequests = new Map<number, { resolve: (bytes: Uint8Array) => void; reject: (err: unknown) => void }>()

function getPreviewWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null
  if (previewWorker) return previewWorker
  try {
    const worker = new Worker(new URL('./docx-first-page-worker.ts', import.meta.url), {
      type: 'module',
    })
    worker.addEventListener('message', (event: MessageEvent<{ id: number; buffer: ArrayBuffer }>) => {
      const pending = pendingRequests.get(event.data.id)
      if (!pending) return
      pendingRequests.delete(event.data.id)
      pending.resolve(new Uint8Array(event.data.buffer))
    })
    worker.addEventListener('error', (error) => {
      for (const pending of pendingRequests.values()) {
        pending.reject(error)
      }
      pendingRequests.clear()
      worker.terminate()
      if (previewWorker === worker) previewWorker = null
    })
    previewWorker = worker
    return worker
  } catch {
    return null
  }
}

/**
 * 异步准备用于首页缩略图渲染的 DOCX 字节：
 * - 小文档直接返回原始字节
 * - 大文档在 Web Worker 中离线程裁剪出首页 + 首页关联资源，避免卡死主线程
 */
export async function prepareFirstPagePreviewBytes(
  file: File,
  isCancelled: () => boolean,
): Promise<Uint8Array | null> {
  const buffer = await file.arrayBuffer()
  if (isCancelled()) return null
  if (buffer.byteLength <= FIRST_PAGE_SLICE_THRESHOLD_BYTES) {
    return new Uint8Array(buffer)
  }

  const worker = getPreviewWorker()
  if (!worker) {
    await yieldToMain()
    if (isCancelled()) return null
    return sliceDocxFirstPage(new Uint8Array(buffer))
  }

  const id = ++workerRequestId
  const result = await new Promise<Uint8Array>((resolve) => {
    pendingRequests.set(id, {
      resolve,
      reject: async () => {
        try {
          resolve(new Uint8Array(await file.arrayBuffer()))
        } catch {
          resolve(new Uint8Array(0))
        }
      },
    })
    // 直接零拷贝转移 ArrayBuffer 给 Worker（不复制 10MB 内存）
    worker.postMessage({ id, buffer }, [buffer])
  })

  if (isCancelled()) return null
  return result
}
