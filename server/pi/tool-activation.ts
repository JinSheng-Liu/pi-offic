import type { DocumentToolName, TaskMode } from '../../shared/studio-contract.types.ts'

export const ALL_DOCUMENT_TOOLS: readonly DocumentToolName[] = [
  'read_document',
  'read_context',
  'format_content',
  'format_structure',
  'apply_template',
  'manage_checklist',
  'verify_document',
]

export const READ_ONLY_TOOLS: readonly DocumentToolName[] = [
  'read_document',
  'read_context',
  'verify_document',
]

export const TEMPLATE_MODE_TOOLS: readonly DocumentToolName[] = [
  'read_document',
  'apply_template',
  'verify_document',
]

export const LOCAL_MODE_TOOLS: readonly DocumentToolName[] = [
  'read_document',
  'format_content',
  'verify_document',
]

const STRUCTURE_OPERATIONS = new Set([
  'set_header_footer',
  'set_section_page_numbers',
  'update_native_toc',
  'normalize_toc_layout',
  'add_captions',
  'normalize_caption_layout',
  'apply_native_numbering',
  'convert_tabular_text',
  'restore_reference_cover',
  'restore_reference_authorization',
  'restore_reference_declaration',
])

export function isStructureOperation(operationName: string): boolean {
  return STRUCTURE_OPERATIONS.has(operationName)
}

export function resolveActiveToolsForTask(options: {
  mode: TaskMode
  readOnly?: boolean
  allowedOperations?: Set<string>
  needsStructure?: boolean
}): DocumentToolName[] {
  if (options.readOnly || options.mode === 'read') {
    return READ_ONLY_TOOLS.filter(tool => tool !== 'verify_document' || !options.allowedOperations || options.allowedOperations.has('verify_formatting'))
  }
  if (options.mode === 'full') {
    return ['read_document', 'read_context', 'apply_template', 'verify_document']
  }
  if (options.mode === 'template') {
    return [...TEMPLATE_MODE_TOOLS]
  }
  if (options.mode === 'local') {
    return [...LOCAL_MODE_TOOLS]
  }

  const tools: DocumentToolName[] = ['read_document', 'read_context', 'verify_document']
  const allowed = options.allowedOperations

  const hasContent = !allowed || allowed.has('apply_formatting')
  const hasStructure =
    options.needsStructure === true ||
    !allowed ||
    [...allowed].some((operation) => STRUCTURE_OPERATIONS.has(operation))
  const hasChecklist = !allowed || allowed.has('update_task_checklist')

  if (hasContent) tools.push('format_content')
  if (hasStructure) tools.push('format_structure')
  if (hasChecklist) tools.push('manage_checklist')

  return tools
}
