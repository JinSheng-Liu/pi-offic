import { createHash } from 'node:crypto'
import type { ToolExecutionOutput } from './pi.types.ts'

const MAX_CACHE_BYTES = 2_000_000
const MAX_CACHE_ENTRIES = 256
const DEFAULT_INSPECTION = { view: 'paragraphs', offset: 0, limit: 40 } as const

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function normalizeInspectionRequest(args: Record<string, any> = {}): Record<string, any> {
  const { offset, limit, indices, tableIndex, detail, query, profile } = {
    ...DEFAULT_INSPECTION,
    ...args,
  } as Record<string, any>
  const hasExplicitSlice =
    query !== undefined ||
    indices !== undefined ||
    args.offset !== undefined ||
    args.limit !== undefined ||
    detail !== undefined ||
    tableIndex !== undefined
  const view = args.view ?? (hasExplicitSlice ? DEFAULT_INSPECTION.view : 'summary')

  if (query !== undefined) {
    if (view !== 'paragraphs' || indices || tableIndex !== undefined) {
      throw new Error('关键词只能用于段落视图，不能和索引或表格参数同时使用')
    }
    return { view, profile, offset, limit, detail: detail ?? 'structure', query: query.trim() }
  }
  if (view === 'summary') {
    return { view, ...(profile ? { profile } : {}), detail: detail ?? 'structure' }
  }
  if (indices) {
    return { view, profile, detail: detail ?? 'formatting', indices: [...new Set(indices)], tableIndex }
  }
  return { view, profile, offset, limit, detail: detail ?? 'structure', tableIndex }
}

export function readCallIdentity(
  toolName: string,
  args: Record<string, any> | undefined,
  details: Record<string, any> | undefined,
): string | null {
  if (toolName === 'inspect_document' || toolName === 'read_document') {
    if (details?.pagination) {
      const { view, detail, tableIndex, items, pagination } = details
      if (!pagination.returned && view !== 'summary') return null
      const itemKeys = items?.map((item: Record<string, any>) => [
        item.index,
        item.objectIndex,
        item.rowIndex,
        item.cellIndex,
      ])
      return sha256([view, detail, tableIndex, args?.profile, itemKeys, pagination.nextOffset, pagination.remainingIndices])
    }
    return sha256(normalizeInspectionRequest(args))
  }
  return sha256(args ?? {})
}

interface CachedReadEntry {
  callId: string
  json: string
  size: number
}

export function createTaskReadCache() {
  let cachedRevision: number | undefined
  let records = new Map<string, CachedReadEntry>()
  let totalBytes = 0

  return {
    async run(
      currentRevision: number,
      args: Record<string, any>,
      callId: string,
      execute: () => Promise<ToolExecutionOutput>,
    ): Promise<{ reused: boolean; result: any }> {
      if (currentRevision !== cachedRevision) {
        cachedRevision = currentRevision
        records = new Map()
        totalBytes = 0
      }

      const key = sha256(normalizeInspectionRequest(args))
      const previous = records.get(key)
      if (previous) {
        return {
          reused: true,
          result: {
            ...JSON.parse(previous.json),
            identicalReadAvailableAt: previous.callId,
            note: '已从当前修订缓存恢复读取正文；不是新的核验进展。',
          },
        }
      }

      const output = await execute()
      const data = output.details
      if (!output.isError && data?.revision === currentRevision && data.pagination) {
        const serialized = JSON.stringify(data)
        const size = Buffer.byteLength(serialized, 'utf8')
        if (size <= MAX_CACHE_BYTES) {
          while (records.size && (records.size >= MAX_CACHE_ENTRIES || totalBytes + size > MAX_CACHE_BYTES)) {
            const oldestKey = records.keys().next().value
            if (!oldestKey) break
            totalBytes -= records.get(oldestKey)!.size
            records.delete(oldestKey)
          }
          records.set(key, { callId, json: serialized, size })
          totalBytes += size
        }
      }

      return { reused: false, result: output }
    },
  }
}
