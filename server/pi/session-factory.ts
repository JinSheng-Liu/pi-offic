import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Model } from '@earendil-works/pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type CompactionSettings,
  type ExtensionFactory,
} from '@earendil-works/pi-coding-agent'
import { diagnosticFetch } from '../model-transport.ts'
import { createDocxContextExtension } from './extensions/docx-context.ext.ts'
import { createDocxGuardExtension } from './extensions/docx-guard.ext.ts'
import { createDocxTelemetryExtension } from './extensions/docx-telemetry.ext.ts'
import { createDocxToolsExtension } from './extensions/docx-tools.ext.ts'
import type { DocumentStoreLike, DocumentTaskState, ToolRuntimeDeps } from './pi.types.ts'
import { loadLayeredSystemPrompt, PI_PROMPTS_DIR, PI_SKILLS_DIR } from './prompt-loader.ts'
import { ALL_DOCUMENT_TOOLS } from './tool-activation.ts'

export interface CreateDocumentPiSessionOptions {
  documentId: string
  agentDir: string
  model: Model<any>
  apiKey: string
  store: DocumentStoreLike
  readInspection: (bytes: Uint8Array) => Promise<Record<string, any>>
  getTask: () => DocumentTaskState | undefined
  getPlans: () => any[]
  setPlans: (plans: any[]) => void
  emitPlanProgress: (report: Record<string, any>) => void
  summarizeValues: (items: string[]) => Array<{ value: string; count: number }>
  sessionManager?: SessionManager
  systemPrompt?: string
  compaction?: Partial<CompactionSettings>
  extraExtensions?: ExtensionFactory[]
  includeSkillDirectory?: boolean
}

export async function createDocumentPiSession(options: CreateDocumentPiSessionOptions): Promise<{
  session: AgentSession
  sessionManager: SessionManager
}> {
  const {
    documentId,
    agentDir,
    model,
    apiKey,
    store,
    readInspection,
    getTask,
    getPlans,
    setPlans,
    emitPlanProgress,
    summarizeValues,
    compaction,
    extraExtensions = [],
    includeSkillDirectory = true,
  } = options

  await mkdir(agentDir, { recursive: true })
  const systemPrompt = options.systemPrompt ?? loadLayeredSystemPrompt()
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: true, ...compaction },
  })
  const sessionManager =
    options.sessionManager ?? SessionManager.continueRecent(agentDir, join(agentDir, 'sessions'))

  const toolDeps: ToolRuntimeDeps = {
    documentId,
    store,
    readInspection,
    getTask,
    getPlans,
    setPlans,
    emitPlanProgress,
    summarizeValues,
  }

  const extensionFactories: ExtensionFactory[] = [
    createDocxToolsExtension(toolDeps),
    createDocxContextExtension({ getTask, includeSkillDirectory }),
    createDocxGuardExtension({
      documentId,
      store,
      readInspection,
      getTask,
    }),
    createDocxTelemetryExtension({ agentDir, getTask }),
    ...extraExtensions,
  ]

  const resourceLoader = new DefaultResourceLoader({
    cwd: agentDir,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    additionalSkillPaths: [PI_SKILLS_DIR],
    additionalPromptTemplatePaths: [PI_PROMPTS_DIR],
    extensionFactories,
    systemPromptOverride: () => systemPrompt,
    appendSystemPromptOverride: () => [],
    agentsFilesOverride: () => ({ agentsFiles: [] }),
  })
  await resourceLoader.reload()

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: null,
    refreshOnCreate: false,
  })
  if (apiKey) {
    await modelRuntime.setRuntimeApiKey(model.provider || 'openai', apiKey)
  }

  const { session } = await createAgentSession({
    cwd: agentDir,
    agentDir,
    model,
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    noTools: 'builtin',
    tools: [...ALL_DOCUMENT_TOOLS],
    thinkingLevel: 'high',
  })

  const diagnosticsDir = join(agentDir, 'diagnostics')
  const recordTransport = async (event: Record<string, any>) => {
    const metrics = getTask()?.metrics
    if (metrics && event.phase === 'headers') {
      metrics.modelHeadersMs += event.elapsedMs
    }
    if (metrics && ['complete', 'connect-error', 'stream-error', 'consumer-closed'].includes(event.phase)) {
      metrics.modelStreamMs += event.elapsedMs
    }
    await mkdir(diagnosticsDir, { recursive: true })
    await appendFile(join(diagnosticsDir, 'transport.jsonl'), `${JSON.stringify(event)}\n`, 'utf8')
  }

  const defaultTransport = diagnosticFetch(recordTransport)
  session.agent.streamFunction = (targetModel: any, context: any, streamOptions: any) => {
    const task = getTask()
    const customFetch = task?.fetchModel
      ? diagnosticFetch(recordTransport, task.fetchModel)
      : defaultTransport
    return streamSimple(targetModel, context, {
      ...streamOptions,
      apiKey,
      maxTokens: 4096,
      maxRetries: 2,
      maxRetryDelayMs: 10_000,
      timeoutMs: 120_000,
      fetch: customFetch,
    })
  }

  session.agent.finishTurn = (turn) => {
    const task = getTask()
    if (!task) return undefined
    return task.loop.finish(turn, task)
  }

  session.setActiveToolsByName(['read_document'])
  return { session, sessionManager }
}
