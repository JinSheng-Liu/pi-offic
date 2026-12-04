import { join } from 'node:path'
import type { Model } from '@earendil-works/pi-ai'
import { createInspectionReader } from '../document/inspection-cache.ts'
import { inspect } from '../engine.ts'
import type {
  DocumentSessionEntry,
  DocumentStoreLike,
  DocumentTaskState,
  ModelSettingsConfig,
} from './pi.types.ts'
import { createDocumentPiSession } from './session-factory.ts'

export interface DocumentSessionPoolOptions {
  rootDir: string
  store: DocumentStoreLike
  sessions: Map<string, DocumentSessionEntry>
  initializing: Map<string, Promise<DocumentSessionEntry>>
  taskChecklists: Map<string, DocumentTaskState>
  taskPlans: Map<string, any[]>
  planListeners: Map<string, (report: Record<string, any>) => void>
  modelSettings: ModelSettingsConfig
  buildModel: (settings: ModelSettingsConfig) => Model<any>
  summarizeValues: (items: string[]) => Array<{ value: string; count: number }>
}

export function createDocumentSessionPool(options: DocumentSessionPoolOptions) {
  const {
    rootDir,
    store,
    sessions,
    initializing,
    taskChecklists,
    taskPlans,
    planListeners,
    modelSettings,
    buildModel,
    summarizeValues,
  } = options

  async function initializeSession(documentId: string): Promise<DocumentSessionEntry> {
    const existing = sessions.get(documentId)
    if (existing) return existing

    const agentDir = join(rootDir, documentId, 'agent')
    const model = buildModel(modelSettings)
    const readInspection = createInspectionReader(inspect)

    const { session, sessionManager } = await createDocumentPiSession({
      documentId,
      agentDir,
      model,
      apiKey: modelSettings.apiKey,
      store,
      readInspection,
      getTask: () => taskChecklists.get(documentId),
      getPlans: () => taskPlans.get(documentId) || [],
      setPlans: (plans) => {
        taskPlans.set(documentId, plans)
      },
      emitPlanProgress: (report) => {
        planListeners.get(documentId)?.(report)
      },
      summarizeValues,
    })

    const entry: DocumentSessionEntry = {
      session,
      sessionManager,
      readInspection,
      active: false,
      model,
    }
    sessions.set(documentId, entry)
    return entry
  }

  return async function getDocumentSession(documentId: string): Promise<DocumentSessionEntry> {
    const cached = sessions.get(documentId)
    if (cached) return cached

    const pending = initializing.get(documentId)
    if (pending) return pending

    const created = initializeSession(documentId)
    initializing.set(documentId, created)
    try {
      return await created
    } finally {
      initializing.delete(documentId)
    }
  }
}
