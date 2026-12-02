import type { TemplateLabel } from './layoutTemplates'

export type ActivityStep = { revision: number; summary: string; time: string }
export type ActiveTask = { id: string; summary: string; state: string; steps: ActivityStep[] }

export type Validation = {
  operationReceipt?: {
    inputRevision: number
    kind: string
    operations: Record<string, unknown>[]
    affected: number
    batchChecks: string[]
    requirementsVerified: boolean
    visualVerified: boolean
  }
  status: string
  checks: string[]
  limitations: string[]
  coverage?: Record<string, string>
  layoutRisks?: {
    floatingCount: number
    floatingTextBoxCount: number
    noWrapCount: number
    tocInstructions: number
    warnings: { code: string; count: number; message: string }[]
    visualVerified: boolean
  }
}

export type DocumentPreviewLine = {
  text: string
  kind: 'heading' | 'body'
  align: 'left' | 'center' | 'right'
}

export type DocumentPreview = {
  revision: number
  title: string
  titleAlign: 'left' | 'center' | 'right'
  lines: DocumentPreviewLine[]
  charCount: number
  paragraphCount: number
  tableCount: number
  imageCount: number
  orientation: 'portrait' | 'landscape'
}

export type DocumentMeta = {
  id: string
  name: string
  revision: number
  updatedAt: string
  preview?: DocumentPreview
  validation: Validation
  activeTask: ActiveTask | null
}

export type ChatStep = {
  id: string
  label: string
  state: string
  category?: 'tool' | 'plan' | 'checklist' | 'save'
  detail?: string
}

export type ChatLine = {
  role: 'user' | 'assistant'
  text: string
  template?: TemplateLabel
  status?: string
  steps?: ChatStep[]
  savedChanges?: boolean
  taskNote?: string
}
