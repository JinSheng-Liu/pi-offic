export interface TransportEvent {
  phase: 'headers' | 'complete' | 'consumer-closed' | 'stream-error' | 'connect-error'
  status?: number
  code?: string
  cancelled?: boolean
  time: string
  elapsedMs: number
}

function sanitizeErrorCode(error: any): string {
  const candidate = [error?.cause?.code, error?.code, error?.name].find((value) => typeof value === 'string')
  return typeof candidate === 'string' && /^[A-Za-z0-9_]{1,60}$/u.test(candidate) ? candidate : 'UNKNOWN'
}

// 仅持久化白名单内的诊断字段，绝不记录请求地址、请求头或错误详情。
export function diagnosticFetch(
  record: (event: TransportEvent) => Promise<void> | void,
  fetcher: typeof fetch = globalThis.fetch,
  options: { idleMs?: number } = {},
): typeof fetch {
  const idleMs = options.idleMs ?? 90_000

  return async (input, init) => {
    const startTime = Date.now()
    const controller = new AbortController()
    const outerSignal = init?.signal || (input instanceof Request ? input.signal : undefined)
    const forwardAbort = () => controller.abort(outerSignal?.reason)

    if (outerSignal?.aborted) {
      forwardAbort()
    } else {
      outerSignal?.addEventListener('abort', forwardAbort, { once: true })
    }

    let idleTimer: ReturnType<typeof setTimeout> | undefined
    let consumerClosed = false

    const armIdleTimer = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(
        () => controller.abort(new DOMException('Model stream idle', 'TimeoutError')),
        idleMs,
      )
    }

    const cleanup = () => {
      clearTimeout(idleTimer)
      outerSignal?.removeEventListener('abort', forwardAbort)
    }

    const emit = async (data: Omit<TransportEvent, 'time' | 'elapsedMs'>) => {
      try {
        await record({
          ...data,
          time: new Date().toISOString(),
          elapsedMs: Date.now() - startTime,
        })
      } catch {
        // 诊断日志写入失败绝不能导致原本成功的请求触发重试。
      }
    }

    armIdleTimer()
    try {
      const response = await fetcher(input, { ...init, signal: controller.signal })
      await emit({ phase: 'headers', status: response.status })
      if (!response.body) {
        cleanup()
        return response
      }

      const reader = response.body.getReader()
      const wrappedBody = new ReadableStream<Uint8Array>({
        async pull(target) {
          armIdleTimer()
          try {
            const next = await reader.read()
            if (next.done) {
              cleanup()
              target.close()
              await emit({ phase: 'complete', status: response.status })
            } else {
              armIdleTimer()
              target.enqueue(next.value)
            }
          } catch (error) {
            cleanup()
            await emit({
              phase: consumerClosed ? 'consumer-closed' : 'stream-error',
              code: sanitizeErrorCode(controller.signal.aborted ? controller.signal.reason : error),
              cancelled: Boolean(outerSignal?.aborted),
            })
            target.error(error)
          }
        },
        async cancel(reason) {
          consumerClosed = true
          cleanup()
          controller.abort(reason)
          await reader.cancel(reason)
        },
      })

      return new Response(wrappedBody, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      })
    } catch (error) {
      cleanup()
      await emit({
        phase: 'connect-error',
        code: sanitizeErrorCode(controller.signal.aborted ? controller.signal.reason : error),
        cancelled: Boolean(outerSignal?.aborted),
      })
      throw error
    }
  }
}
