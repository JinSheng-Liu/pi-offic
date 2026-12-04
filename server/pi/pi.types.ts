import type { Model } from '@earendil-works/pi-ai'
import type { AgentSession, SessionManager } from '@earendil-works/pi-coding-agent'
import type { DocumentToolName, TaskMode } from '../../shared/studio-contract.types.ts'

export interface DocumentStoreLike {
  metadata(id: string): Promise<Record<string, any>>
  bytes(id: string, revision?: number): Promise<Uint8Array>
  readSnapshot(id: string): Promise<{ revision: number; bytes: Uint8Array }>
  apply(id: string, revision: number, operations: unknown[], signal?: AbortSignal): Promise<any>
  addCaptions(id: string, revision: number, captions: unknown[], signal?: AbortSignal): Promise<any>
  workflow: {
    execute(id: string, revision: number, action: Record<string, unknown>, signal?: AbortSignal): Promise<any>
  }
}

export interface DocumentChecklistItem {
  id: string
  label: string
  state: string
  revision?: number
  host?: boolean
  reason?: string
  proof?: {
    passed?: boolean
    revision?: number
    checks?: unknown[]
  }
  evidence?: unknown[]
}

export interface DocumentTaskState {
  currentRevision: number
  currentHash?: string
  authorizationText?: string
  guidance: string
  readOnly?: boolean
  resumeReadOnly?: boolean
  requests: string[]
  commits: unknown[]
  requirements: unknown[]
  boundedFormat?: boolean
  targets?: Array<Record<string, any>>
  pageRules?: Array<{ index: number; startOnly?: boolean; expected: Record<string, any> }>
  footerOperation?: { alignment: string; sectionIndices: number[] }
  reference?: { id: string; revision: number; hash: string; regions: string[] }
  paragraphScope?: unknown
  local?: { operation?: Record<string, any> }
  promptSelection?: Record<string, any>
  template?: Record<string, any>
  full?: Record<string, any>
  intent: {
    mode: TaskMode
    restrictions: string[]
  }
  allowedTools?: Set<string>
  activeTools?: Set<DocumentToolName>
  checklist: {
    requiresPlan?: boolean
    items: DocumentChecklistItem[]
  }
  evidence: Array<Record<string, any>>
  failedCalls: Map<string, { message: string; status: number }>
  metrics: {
    modelRequests: number
    modelHeadersMs: number
    modelStreamMs: number
    repeatedReads: number
    effectiveReads: number
    repeatedFailures: number
  }
  reads: {
    run(
      currentRevision: number,
      args: Record<string, any>,
      callId: string,
      execute: () => Promise<ToolExecutionOutput>,
    ): Promise<{ reused: boolean; result: any }>
  }
  pages: {
    project(result: ToolExecutionOutput, toolName: string): ToolExecutionOutput
    read(reportId: string, offset?: number): Record<string, any>
  }
  loop: {
    readonly reason: string | undefined
    readonly turns: number
    finish(turn: { message: any; toolResults: any[] }, task: DocumentTaskState): { action: 'end' } | undefined
  }
  fetchModel?: typeof fetch
  persist(): Promise<void>
  verifyRequirements(revision: number): Promise<any[]>
  readAudit(revision: number): Promise<any[]>
  readFormatChecklist(revision: number): Promise<any[]>
  readSavedPlans(revision: number): Promise<any[]>
  recordTocRefresh(revision: number): Promise<void>
  verifiedProgress?(revision: number): string[]
}

export interface ToolExecutionOutput {
  content: Array<{ type: 'text'; text: string }>
  details: Record<string, any>
  isError?: boolean
  auditSteps?: unknown[]
}

export interface ToolRuntimeDeps {
  documentId: string
  store: DocumentStoreLike
  readInspection: (bytes: Uint8Array) => Promise<any>
  getTask: () => DocumentTaskState | undefined
  getPlans: () => any[]
  setPlans: (plans: any[]) => void
  emitPlanProgress: (report: Record<string, any>) => void
  summarizeValues: (items: string[]) => Array<{ value: string; count: number }>
}

export interface ModelSettingsConfig {
  apiKey: string
  baseUrl: string
  model: string
}

export interface DocumentSessionEntry {
  session: AgentSession
  sessionManager: SessionManager
  readInspection: (bytes: Uint8Array) => Promise<any>
  active: boolean
  model: Model<any>
}
