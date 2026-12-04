import assert from 'node:assert/strict'
import { ALL_DOCUMENT_TOOLS } from '../../server/pi/tool-activation.ts'

const ALLOWED_TOOL_SET = new Set<string>(ALL_DOCUMENT_TOOLS)

function mapLegacyCall(operation: string, input: Record<string, any>): { name: string; args: Record<string, any> } {
  switch (operation) {
    case 'inspect_document':
      return { name: 'read_document', args: { action: 'inspect', ...input } }
    case 'analyze_formatting':
      return { name: 'read_document', args: { action: 'analyze', ...input } }
    case 'audit_numbering':
      return { name: 'read_document', args: { action: 'audit_numbering', ...input } }
    case 'audit_reference_front_matter':
      return { name: 'read_document', args: { action: 'audit_reference', ...input } }
    case 'read_task_request':
      return { name: 'read_context', args: { action: 'request', ...input } }
    case 'read_task_report':
      return { name: 'read_context', args: { action: 'report', ...input } }
    case 'apply_formatting':
      return { name: 'format_content', args: input }
    case 'set_header_footer':
      return { name: 'format_structure', args: { action: 'header_footer', ...input } }
    case 'set_section_page_numbers':
      return { name: 'format_structure', args: { action: 'page_numbers', ...input } }
    case 'update_native_toc':
      return { name: 'format_structure', args: { action: 'update_toc', ...input } }
    case 'normalize_toc_layout':
      return { name: 'format_structure', args: { action: 'normalize_toc', ...input } }
    case 'add_captions':
      return { name: 'format_structure', args: { action: 'add_captions', ...input } }
    case 'normalize_caption_layout':
      return { name: 'format_structure', args: { action: 'normalize_captions', ...input } }
    case 'apply_native_numbering':
      return { name: 'format_structure', args: { action: 'native_numbering', ...input } }
    case 'convert_tabular_text':
      return { name: 'format_structure', args: { action: 'convert_tabular', ...input } }
    case 'restore_reference_cover':
      return { name: 'format_structure', args: { action: 'restore_reference', region: 'cover', ...input } }
    case 'restore_reference_authorization':
      return { name: 'format_structure', args: { action: 'restore_reference', region: 'authorization', ...input } }
    case 'restore_reference_declaration':
      return { name: 'format_structure', args: { action: 'restore_reference', region: 'declaration', ...input } }
    case 'apply_layout_template':
      return { name: 'apply_template', args: { action: 'template', ...input } }
    case 'apply_full_format':
      return { name: 'apply_template', args: { action: 'full', ...input } }
    case 'update_task_checklist':
      return { name: 'manage_checklist', args: input }
    case 'verify_formatting':
      return { name: 'verify_document', args: input }
    default:
      return { name: operation, args: input }
  }
}

export function documentModelDelta(delta: Record<string, any>) {
  if (!delta.tool_calls) return delta
  return {
    ...delta,
    tool_calls: delta.tool_calls.map((call: Record<string, any>) => {
      const { name: operation, arguments: rawInput } = call.function
      const parsed = JSON.parse(rawInput || '{}')
      const mapped = mapLegacyCall(operation, parsed)
      return {
        ...call,
        function: {
          name: mapped.name,
          arguments: JSON.stringify(mapped.args),
        },
      }
    }),
  }
}

export function declaredDocumentOperations(tools: Array<Record<string, any>> | undefined) {
  const declared: Array<{ name: string; parameters: unknown }> = []
  for (const { function: fn } of tools ?? []) {
    assert.ok(ALLOWED_TOOL_SET.has(fn.name), `Unexpected tool name: ${fn.name}`)
    declared.push({ name: fn.name, parameters: fn.parameters })
  }
  return declared
}
