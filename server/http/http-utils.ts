import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import type { Model } from '@earendil-works/pi-ai'
import { retiredTemplateItems } from '../document/templates/layout-template.ts'
import { problem } from '../engine.ts'
import type { ModelSettingsConfig } from '../pi/pi.types.ts'
import { currentChecklistItem, currentTaskGuidance } from '../task-lifecycle.ts'

export const API_PREFIX = '/api'

const STATIC_MIME_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(value))
}

export function sendSseEvent(res: ServerResponse, event: string, data: unknown): void {
  if (res.destroyed) return
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

export async function readRequestBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw problem('请求内容超过大小限制', 413)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

export async function readRequestJson(req: IncomingMessage): Promise<any> {
  const body = await readRequestBody(req, 64 * 1024)
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw problem('请求 JSON 无效')
  }
}

export function readDocumentRevisionHeader(req: IncomingMessage): number {
  return Number(req.headers['x-document-revision'])
}

export function sanitizeDocumentMetadata(document: Record<string, any>): Record<string, any> {
  const { schema: _schema, current, closedTask: _closed, activeTask, ...meta } = document
  const { baselineHash: _baseline, ...task } = activeTask || {}
  return { ...meta, activeTask: activeTask ? task : null, validation: current.validation }
}

export function sanitizeTaskResult(result: Record<string, any> | null | undefined): Record<string, any> | null | undefined {
  if (!result) return result
  const {
    layoutCheck: _lc,
    delivery: _dl,
    deliveryRequired: _dr,
    visualSummary: _vs,
    visualReview: _vr,
    visualCycle: _vc,
    pageRefProof: _prp,
    templateSnapshot: _ts,
    readAllPages: _rap,
    readAllDestination: _rad,
    layoutVersion: _lv,
    ...rest
  } = result

  rest.guidance = currentTaskGuidance(result)
  if (rest.metrics) {
    const { visual: _visual, ...metrics } = rest.metrics
    rest.metrics = metrics
  }
  if (rest.templateApplication?.results) {
    rest.templateApplication = {
      ...rest.templateApplication,
      results: rest.templateApplication.results.filter((item: any) => !retiredTemplateItems.has(item.id)),
    }
  }
  if (rest.checklist?.items) {
    rest.checklist = {
      ...rest.checklist,
      items: rest.checklist.items
        .map(currentChecklistItem)
        .filter((item: any) => item && !retiredTemplateItems.has(item.id.replace(/^template-/u, ''))),
    }
  }
  return rest
}

export function summarizeCounts(items: string[]): Array<{ value: string; count: number }> {
  const counts = new Map<string, number>()
  for (const item of items) {
    counts.set(item, (counts.get(item) || 0) + 1)
  }
  return [...counts.entries()].map(([value, count]) => ({ value, count }))
}

export function buildConfiguredModel(settings: ModelSettingsConfig): Model<any> {
  return {
    id: settings.model,
    name: settings.model,
    api: 'openai-completions',
    provider: 'openai',
    baseUrl: settings.baseUrl,
    reasoning: true,
    compat: { supportsReasoningEffort: true },
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
  }
}

export async function tryServeStaticAsset(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  staticRoot?: string | null,
): Promise<boolean> {
  if (!staticRoot || req.method !== 'GET' || pathname.startsWith('/@') || pathname.includes('..')) {
    return false
  }
  const resolvedRoot = resolve(staticRoot)
  const relative = pathname === '/' ? 'index.html' : pathname.slice(1)
  const filePath = resolve(resolvedRoot, relative)
  if (!filePath.startsWith(`${resolvedRoot}${sep}`) && filePath !== join(resolvedRoot, 'index.html')) {
    return false
  }
  try {
    const data = await readFile(filePath)
    res.writeHead(200, { 'content-type': STATIC_MIME_TYPES[extname(filePath)] || 'application/octet-stream' })
    res.end(data)
    return true
  } catch {
    if (extname(pathname) === '') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(await readFile(join(resolvedRoot, 'index.html')))
      return true
    }
    return false
  }
}
