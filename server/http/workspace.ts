import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createAccountClient } from '../accounts/client.ts'
import { problem } from '../engine.ts'
import { LayoutTemplateStore } from '../layout-templates.ts'
import { createDocumentSessionPool } from '../pi/session-pool.ts'
import type { DocumentSessionEntry, ModelSettingsConfig } from '../pi/pi.types.ts'
import { removeExpiredSamples } from '../sample-retention.ts'
import { DocumentStore } from '../store.ts'
import { recoverTaskFinalization } from '../task-coordinator.ts'
import { readTaskResult } from '../task-result.ts'
import { acquireWorkspaceLock } from '../workspace-lock.ts'
import { createChatRunner } from './chat-runner.ts'
import {
  API_PREFIX,
  buildConfiguredModel,
  sendJson,
  sendSseEvent,
  summarizeCounts,
  tryServeStaticAsset,
} from './http-utils.ts'
import { handleDocumentAndSystemRoutes } from './routes-documents.ts'
import { handlePromptAndSkillRoutes } from './routes-prompts.ts'
import { handleTemplateRoutes } from './routes-templates.ts'

const workspaceHeader = 'x-studio-workspace'

function verifyWorkspace(req: IncomingMessage, userId: string): void {
  if (req.headers[workspaceHeader] !== userId) {
    throw problem('当前工作台的账号已变更，请重新登录。', 401)
  }
}

export function createStudioServerRuntime() {
  const accountClient = createAccountClient(process.env.ACCOUNT_SERVICE_URL)
  const modelSettings: ModelSettingsConfig = {
    apiKey: accountClient ? 'studio-managed' : process.env.MODEL_API_KEY?.trim() || '',
    baseUrl: accountClient
      ? new URL('/v1', process.env.ACCOUNT_SERVICE_URL).href
      : process.env.MODEL_BASE_URL?.trim() || 'https://api.openai.com/v1',
    model: accountClient ? '内置模型' : process.env.MODEL_ID?.trim() || 'gpt-4o-mini',
  }

  async function publicModelSettings() {
    const { apiKey, model, baseUrl } = modelSettings
    if (!accountClient) return { configured: Boolean(apiKey), model, baseUrl, managed: false }
    const remote = await accountClient.modelSettings().catch(() => null)
    return { configured: remote?.configured === true, model: remote?.model || model, baseUrl, managed: true }
  }

  function createWorkspace(rootDir: string) {
    const store = new DocumentStore(rootDir)
    const templates = new LayoutTemplateStore(join(rootDir, 'templates'))
    const sessions = new Map<string, DocumentSessionEntry & { cancel?: (() => void) | null }>()
    const initializing = new Map<string, Promise<DocumentSessionEntry>>()
    const activeTasks = new Set<string>()
    const taskPlans = new Map<string, any[]>()
    const planListeners = new Map<string, any>()
    const taskChecklists = new Map<string, any>()
    let workspaceActivity = 0
    let mutations = 0

    async function documentForReopen(id: string, result?: any) {
      const document = await store.metadata(id)
      if (activeTasks.has(id) || !['running', 'paused'].includes(document.activeTask?.state)) return document
      const saved = result ?? (await readTaskResult(store.folder(id)))
      if (activeTasks.has(id)) return document
      if (saved?.taskId !== document.activeTask.id && !document.activeTask.steps.length) {
        return store.discardUnstartedTask(id, document.revision, document.activeTask.id, () => activeTasks.has(id)).catch((error: any) => {
          if (error.status !== 409) throw error
          return store.metadata(id)
        })
      }
      const recovered = await recoverTaskFinalization(store, document, saved)
      if (recovered.activeTask?.state !== 'running' || activeTasks.has(id)) return recovered
      return store
        .finishTask(id, recovered.activeTask, { conversationState: 'paused', currentRevision: recovered.revision })
        .catch((error: any) => {
          if (error.status !== 409) throw error
          return store.metadata(id)
        })
    }

    const getSession = createDocumentSessionPool({
      rootDir,
      store,
      sessions,
      initializing,
      taskChecklists,
      taskPlans,
      planListeners,
      modelSettings,
      buildModel: buildConfiguredModel,
      summarizeValues: summarizeCounts,
    })

    const runChat = createChatRunner({
      store,
      templates,
      activeTasks,
      taskPlans,
      planListeners,
      taskChecklists,
      modelSettings,
      accountClient,
      getSession,
    })

    function createMiddleware(options: { staticRoot?: string | null } = {}) {
      const { staticRoot } = options
      return async (
        req: IncomingMessage,
        res: ServerResponse,
        next: () => void = () => {
          res.writeHead(404)
          res.end()
        },
      ) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        if (!url.pathname.startsWith(API_PREFIX)) {
          if (await tryServeStaticAsset(req, res, url.pathname, staticRoot)) return
          next()
          return
        }

        const finishMutation = ['POST', 'PUT', 'DELETE'].includes(req.method || '')
          ? (() => {
              workspaceActivity++
              mutations++
              return () => {
                mutations--
              }
            })()
          : undefined

        try {
          if (handlePromptAndSkillRoutes(req, res, url.pathname)) return
          if (await handleTemplateRoutes(req, res, url, { store, templates, modelSettings, accountClient })) return
          const handled = await handleDocumentAndSystemRoutes(req, res, url, {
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
          })
          if (!handled) throw problem('API 路径不存在', 404)
        } catch (error: any) {
          if (!res.headersSent && !res.destroyed) {
            sendJson(res, error.status || 500, { error: error.message || '内部错误' })
          } else if (!res.destroyed) {
            sendSseEvent(res, 'error', { message: error.message || 'AI 任务失败', status: error.status })
            res.end()
          }
        } finally {
          finishMutation?.()
        }
      }
    }

    async function cleanSamples() {
      if (mutations || activeTasks.size || initializing.size) return
      const version = workspaceActivity
      await removeExpiredSamples({
        store,
        templates,
        unchanged: () => version === workspaceActivity && !mutations && !activeTasks.size && !initializing.size,
      })
    }

    return {
      createMiddleware,
      cleanSamples,
      stopCleaning: () => {
        workspaceActivity++
      },
    }
  }

  const localRoot = resolve(process.env.DOCX_DATA_DIR || 'data/documents')
  const appData =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
        : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  const accountsRoot = join(process.env.DOCX_DATA_DIR ? localRoot : join(appData, '文序'), 'accounts')
  const workspaceStorageRoots = [...new Set([resolve('data/documents'), localRoot, accountsRoot])]
  const localWorkspace = createWorkspace(localRoot)
  const accountWorkspaces = new Map<string, ReturnType<typeof createWorkspace>>()

  function createApiMiddleware(options: { staticRoot?: string | null } = {}) {
    const local = localWorkspace.createMiddleware(options)
    const handlers = new WeakMap<
      ReturnType<typeof createWorkspace>,
      ReturnType<ReturnType<typeof createWorkspace>['createMiddleware']>
    >()

    return async (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
      try {
        const { origin, host } = req.headers
        if (origin && origin !== `http://${host}` && origin !== `https://${host}`) {
          throw problem('不允许跨站访问本地文档服务', 403)
        }
        if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/iu.test(host ?? '')) {
          throw problem('无效的本地服务地址', 403)
        }

        const { pathname } = new URL(req.url || '/', 'http://127.0.0.1')
        if (pathname.startsWith('/api/')) {
          res.setHeader('cross-origin-resource-policy', 'same-origin')
        }

        if (req.method === 'GET' && pathname === '/api/account/config') {
          sendJson(res, 200, { enabled: Boolean(accountClient), adminUrl: accountClient?.adminUrl })
          return
        }

        if (accountClient && pathname.startsWith('/api/account/')) {
          if (
            req.method === 'POST' &&
            (pathname === '/api/account/feedback' ||
              (pathname === '/api/account/logout' && req.headers[workspaceHeader]))
          ) {
            verifyWorkspace(req, (await accountClient.authenticate(req)).user.id)
          }
          await accountClient.proxy(req, res)
          return
        }

        if (accountClient && /^\/api\/(?:documents|templates)(?:\/|$)/u.test(pathname)) {
          const { user } = await accountClient.authenticate(req)
          verifyWorkspace(req, user.id)
          let workspace = accountWorkspaces.get(user.id)
          if (!workspace) {
            workspace = createWorkspace(join(accountsRoot, user.id, 'documents'))
            accountWorkspaces.set(user.id, workspace)
          }
          let handler = handlers.get(workspace)
          if (!handler) {
            handler = workspace.createMiddleware(options)
            handlers.set(workspace, handler)
          }
          await handler(req, res, next)
          return
        }

        await local(req, res, next)
      } catch (error: any) {
        if (!res.headersSent && !res.destroyed) {
          sendJson(res, error.status || 500, { error: error.message || '内部错误' })
        } else if (!res.destroyed) {
          res.end()
        }
      }
    }
  }

  function lockDocumentWorkspace(): () => void {
    const release = acquireWorkspaceLock(accountClient ? accountsRoot : localRoot)
    const workspaces = () => (accountClient ? accountWorkspaces.values() : [localWorkspace])
    let cleaning = false

    const interval = setInterval(async () => {
      if (cleaning) return
      cleaning = true
      try {
        for (const workspace of workspaces()) await workspace.cleanSamples()
      } catch (error: any) {
        console.warn('样板清理暂未完成', error.code || error.name)
      } finally {
        cleaning = false
      }
    }, 60 * 60 * 1000)
    interval.unref()

    return () => {
      clearInterval(interval)
      for (const workspace of workspaces()) workspace.stopCleaning()
      release()
    }
  }

  function startServer(options: { port?: number; staticRoot?: string | null } = {}) {
    const port = options.port ?? Number(process.env.PORT || 5173)
    const staticRoot = options.staticRoot === undefined ? resolve('dist') : options.staticRoot
    const release = lockDocumentWorkspace()
    const server = createServer(createApiMiddleware({ staticRoot }))
    server.once('close', release)

    const onListenError = () => {
      server.off('close', release)
      release()
    }
    server.once('error', onListenError)
    server.once('listening', () => server.off('error', onListenError))

    try {
      server.listen(port, '127.0.0.1')
    } catch (error) {
      onListenError()
      throw error
    }
    return server
  }

  return {
    workspaceStorageRoots,
    createApiMiddleware,
    lockDocumentWorkspace,
    startServer,
  }
}
