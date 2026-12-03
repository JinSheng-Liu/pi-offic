import { randomUUID } from 'node:crypto'
import { problem } from '../package.mjs'

export function requestDirectoryLayout({revision, signal, announce, timeoutMs = 18000}) {
  const key = randomUUID()
  const {promise, resolve} = Promise.withResolvers()
  let accepted = false
  const stop = () => { accepted = true; resolve(null) }
  const timer = setTimeout(stop, timeoutMs)
  signal.addEventListener('abort', stop, {once:true})
  if (signal.aborted) stop()
  return {
    async read() {
      try {
        signal.throwIfAborted()
        announce({key, revision})
        return await promise
      } finally {
        accepted = true
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
      }
    },
    accept(replyKey, replyRevision, pages) {
      if (accepted || signal.aborted || replyKey !== key || replyRevision !== revision) {
        throw problem('目录页码计算请求已结束或修订已变化。', 409)
      }
      if (pages !== null && !Array.isArray(pages)) throw problem('目录页码计算结果无效。',422)
      accepted = true
      resolve(pages)
    },
  }
}
