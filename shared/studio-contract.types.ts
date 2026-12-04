export type DocumentToolName =
  | 'read_document'
  | 'read_context'
  | 'format_content'
  | 'format_structure'
  | 'apply_template'
  | 'manage_checklist'
  | 'verify_document'

export type TaskMode = 'read' | 'template' | 'full' | 'local' | 'ordinary'

export interface PromptTemplateItem {
  name: string
  description: string
  body: string
  filePath: string
}

export interface SkillSummary {
  name: string
  description: string
  skillPath: string
  references: string[]
}

export interface StreamToolEvent {
  id: string
  name: string
  label?: string
  state: 'running' | 'done' | 'error'
  input?: string
  output?: string
  error?: string
}

export interface StreamEventEnvelope {
  event: string
  data: Record<string, unknown>
}
