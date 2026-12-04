import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AccountClient } from '../accounts/client.ts'
import { runDocumentJob } from '../document/document-jobs.ts'
import { templateTaskSummary } from '../document/templates/layout-template.ts'
import { inspect, problem } from '../engine.ts'
import type { DocumentSessionEntry, ModelSettingsConfig } from '../pi/pi.types.ts'
import { readTaskResult } from '../task-result.ts'
import {
  API_PREFIX,
  readDocumentRevisionHeader,
  readRequestBody,
  readRequestJson,
  sanitizeDocumentMetadata,
  sanitizeTaskResult,
  sendJson,
} from './http-utils.ts'
import { buildChatHistoryResponse } from './routes-chat-history.ts'

export interface DocumentRoutesDeps {
  store: any
  modelSettings: ModelSettingsConfig
  publicModelSettings: () => Promise<Record<string, any>>
  accountClient?: AccountClient
  activeTasks: Set<string>
  initializing: Map<string, Promise<DocumentSessionEntry>>
  sessions: Map<string, DocumentSessionEntry & { cancel?: (() => void) | null }>
  taskPlans: Map<string, any[]>
  taskChecklists: Map<string, any>
  planListeners: Map<string, any>
  documentForReopen: (id: string, task?: any) => Promise<Record<string, any>>
  getSession: (id: string) => Promise<DocumentSessionEntry>
  runChat: (req: IncomingMessage, res: ServerResponse, id: string) => Promise<void>
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const HEALTH_CAPABILITIES = [
  'east-asian-fonts',
  'text-range-format',
  'pagination-flags',
  'mixed-text-ranges',
  'explicit-line-spacing',
  'latin-font-slot',
  'document-commit-events',
  'single-working-document',
  'structural-body-exclusions',
  'locked-sample-execution',
  'template-target-readback',
  'native-toc-page-cache',
  'pi-v1-native-extensions',
]

export async function handleDocumentAndSystemRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: DocumentRoutesDeps,
): Promise<boolean> {
  const { pathname } = url
  const {
    store,
    modelSettings,
    publicModelSettings,
    accountClient,
    activeTasks,
    initializing,
    sessions,
    taskPlans,
    taskChecklists,
    planListeners,
    documentForReopen,
    getSession,
    runChat,
  } = deps

  if (req.method === 'GET' && pathname === `${API_PREFIX}/health`) {
    sendJson(res, 200, {
      ok: true,
      capabilities: HEALTH_CAPABILITIES,
      modelConfigured: (await publicModelSettings()).configured,
      testMode: process.env.DOCX_TEST_MODE === '1',
    })
    return true
  }

  if (req.method === 'GET' && pathname === `${API_PREFIX}/settings/model`) {
    sendJson(res, 200, await publicModelSettings())
    return true
  }

  if (req.method === 'PUT' && pathname === `${API_PREFIX}/settings/model`) {
    if (accountClient) throw problem('内置模型由管理员配置', 403)
    if (activeTasks.size > 0 || initializing.size > 0) throw problem('AI 任务运行期间不能切换模型设置', 409)
    const settings = await readRequestJson(req)
    if (activeTasks.size > 0 || initializing.size > 0) throw problem('AI 任务运行期间不能切换模型设置', 409)
    if (typeof settings.apiKey !== 'string' || settings.apiKey.length > 500) throw problem('API 密钥无效')
    if (typeof settings.model !== 'string' || !/^[\w.-]{1,100}$/u.test(settings.model)) throw problem('模型名称无效')

    let endpoint: URL
    try {
      endpoint = new URL(settings.baseUrl)
    } catch {
      throw problem('模型地址必须是有效的 HTTP 或 HTTPS URL')
    }
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw problem('模型地址无效')
    }

    modelSettings.apiKey = settings.apiKey.trim() || modelSettings.apiKey
    modelSettings.model = settings.model
    modelSettings.baseUrl = endpoint.toString().replace(/\/$/u, '')
    for (const entry of sessions.values()) entry.session.dispose()
    sessions.clear()
    sendJson(res, 200, await publicModelSettings())
    return true
  }

  if (req.method === 'GET' && pathname === `${API_PREFIX}/documents`) {
    const { documents, unavailable } = await store.list()
    sendJson(res, 200, { documents: documents.map(sanitizeDocumentMetadata), unavailable })
    return true
  }

  if (req.method === 'POST' && pathname === `${API_PREFIX}/documents`) {
    const isDocx = String(req.headers['content-type'] || '').startsWith(DOCX_MIME)
    const payload = await readRequestBody(req, 20 * 1024 * 1024)
    if (!isDocx && payload.length) throw problem('上传文件必须使用 DOCX Content-Type；新建空白文档请发送空请求', 415)
    if (isDocx && !payload.length) throw problem('上传的 DOCX 文件为空')
    const meta = await store.create(url.searchParams.get('name') || undefined, isDocx ? payload : undefined)
    sendJson(res, 201, sanitizeDocumentMetadata(meta))
    return true
  }

  const match = pathname.match(
    /^\/api\/documents\/([a-f0-9-]{36})(?:\/(file|outline|validate|format|style-impact|style-update|chat|pause|task|task-directory-layout|candidate-preview))?$/u,
  )
  if (!match) return false

  const [, id, action] = match
  if (['PUT', 'POST'].includes(req.method || '') && ['file', 'format', 'style-impact', 'style-update'].includes(action) && activeTasks.has(id)) {
    throw problem('请等待该文档的校排任务暂停或结束', 409)
  }

  if (req.method === 'GET' && !action) {
    sendJson(res, 200, sanitizeDocumentMetadata(await documentForReopen(id)))
    return true
  }

  if (req.method === 'DELETE' && !action) {
    if (activeTasks.has(id) || initializing.has(id)) throw problem('该文档正在执行 AI 任务，请先停止任务', 409)
    const entry = sessions.get(id)
    if (entry) {
      try {
        entry.session.dispose()
      } catch {
        /* 忽略清理异常 */
      }
      sessions.delete(id)
    }
    taskPlans.delete(id)
    taskChecklists.delete(id)
    planListeners.delete(id)
    sendJson(res, 200, await store.remove(id))
    return true
  }

  if (req.method === 'GET' && action === 'task') {
    const task = await readTaskResult(store.folder(id))
    if (task?.templateSnapshot && !task.templateApplication) {
      task.templateApplication = { ...templateTaskSummary(task.templateSnapshot), rulesVerified: false }
    }
    const active = activeTasks.has(id)
    const document = await documentForReopen(id, task)
    if (task && !active) {
      if (task.taskId === document.activeTask?.id) {
        task.state = document.activeTask.state === 'running' ? 'paused' : document.activeTask.state
        task.currentRevision = document.revision
        task.committedRevisions = document.activeTask.steps.map(({ revision, summary }: any) => ({ revision, summary }))
      } else {
        task.state = document.closedTask?.id === task.taskId && document.closedTask.state === 'finished' ? 'complete' : 'closed'
      }
    }
    sendJson(res, 200, { result: sanitizeTaskResult(task), active })
    return true
  }

  if (req.method === 'GET' && action === 'candidate-preview') {
    const { bytes, sequence } = store.readCandidatePreview(id, url.searchParams.get('key'))
    res.writeHead(200, { 'content-type': DOCX_MIME, 'cache-control': 'no-store', 'x-candidate-sequence': String(sequence) })
    res.end(bytes)
    return true
  }

  if (req.method === 'GET' && action === 'file') {
    const requested = url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined
    const snapshot = await store.readSnapshot(id, requested)
    res.writeHead(200, { 'content-type': DOCX_MIME, 'cache-control': 'no-store', 'x-document-revision': String(snapshot.revision) })
    res.end(snapshot.bytes)
    return true
  }

  if (req.method === 'GET' && ['outline', 'validate'].includes(action)) {
    const expected = url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined
    const { bytes, revision, validation } = await store.readSnapshot(id, expected)
    sendJson(res, 200, { revision, ...(await inspect(bytes)), ...(action === 'validate' ? { validation } : {}) })
    return true
  }

  if (req.method === 'GET' && action === 'chat') {
    sendJson(res, 200, await buildChatHistoryResponse({ id, store, activeTasks, getSession, documentForReopen }))
    return true
  }

  if (req.method === 'PUT' && action === 'task-directory-layout') {
    const { key, pages } = (await readRequestJson(req)) ?? {}
    const pending = taskChecklists.get(id)?.directoryLayout
    if (!pending) throw problem('当前任务没有待收取的目录页码。', 409)
    pending.accept(key, readDocumentRevisionHeader(req), pages)
    sendJson(res, 202, { accepted: true })
    return true
  }

  if (req.method === 'PUT' && action === 'file') {
    const bytes = await readRequestBody(req, 20 * 1024 * 1024)
    sendJson(res, 200, sanitizeDocumentMetadata(await store.save(id, readDocumentRevisionHeader(req), bytes)))
    return true
  }

  if (req.method === 'POST' && action === 'format') {
    const body = await readRequestJson(req)
    let result: any
    if (body.expectedParagraph !== undefined) {
      const { expectedParagraph: target, operations, revision } = body
      if (
        !target ||
        !Number.isSafeInteger(target.index) ||
        target.index < 0 ||
        typeof target.text !== 'string' ||
        !target.text.trim() ||
        !Array.isArray(operations) ||
        operations.length !== 1 ||
        operations[0]?.scope !== 'namedStyle' ||
        operations[0]?.indices?.length !== 1 ||
        operations[0].indices[0] !== target.index
      ) {
        throw problem('另存样式须绑定到单个已保存正文段落')
      }
      result = await store.workflow.execute(id, revision, { kind: 'format', operations, expectedParagraph: target })
    } else {
      result = await store.apply(id, body.revision, body.operations)
    }
    sendJson(res, 200, {
      document: sanitizeDocumentMetadata(result.document),
      affected: result.affected,
      validation: result.validation,
    })
    return true
  }

  if (req.method === 'POST' && ['style-impact', 'style-update'].includes(action)) {
    const body = await readRequestJson(req)
    const allowedKeys = action === 'style-update' ? ['revision', 'styleId', 'font', 'confirmation'] : ['revision', 'styleId', 'font']
    if (!body || Object.keys(body).some((key) => !allowedKeys.includes(key)) || !Number.isSafeInteger(body.revision) || body.revision < 1) {
      throw problem('样式操作需要已保存工作稿的准确版本')
    }
    const { revision, styleId, font, confirmation } = body
    if (action === 'style-impact') {
      const snapshot = await store.readSnapshot(id, revision)
      sendJson(res, 200, await runDocumentJob('style-impact', { bytes: snapshot.bytes, input: { styleId, font }, revision }, undefined))
      return true
    }
    if (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/u.test(confirmation)) {
      throw problem('请先核对影响范围并确认更新')
    }
    const result = await store.workflow.execute(id, revision, { kind: 'update-style', styleId, font, confirmation })
    sendJson(res, 200, { document: sanitizeDocumentMetadata(result.document), affected: result.affected })
    return true
  }

  if (req.method === 'POST' && action === 'chat') {
    await runChat(req, res, id)
    return true
  }

  if (req.method === 'POST' && action === 'pause') {
    const entry = sessions.get(id)
    if (!entry?.cancel) throw problem('没有正在执行的校排任务', 409)
    entry.cancel()
    sendJson(res, 202, { state: 'pausing' })
    return true
  }

  throw problem('API 操作不存在', 404)
}
