export function resolvePolicyOperationName(
  toolName: string,
  input: Record<string, any> | undefined,
): string {
  const action = typeof input?.action === 'string' ? input.action : undefined

  switch (toolName) {
    case 'read_document':
      if (action === 'analyze') return 'analyze_formatting'
      if (action === 'audit_numbering') return 'audit_numbering'
      if (action === 'audit_reference') return 'audit_reference_front_matter'
      return 'inspect_document'

    case 'read_context':
      if (action === 'report') return 'read_task_report'
      if (action === 'skill') return 'read_skill'
      return 'read_task_request'

    case 'format_content':
      return 'apply_formatting'

    case 'format_structure':
      if (action === 'header_footer') return 'set_header_footer'
      if (action === 'page_numbers') return 'set_section_page_numbers'
      if (action === 'update_toc') return 'update_native_toc'
      if (action === 'normalize_toc') return 'normalize_toc_layout'
      if (action === 'add_captions') return 'add_captions'
      if (action === 'normalize_captions') return 'normalize_caption_layout'
      if (action === 'native_numbering') return 'apply_native_numbering'
      if (action === 'convert_tabular') return 'convert_tabular_text'
      if (action === 'restore_reference' && typeof input?.region === 'string') {
        return `restore_reference_${input.region}`
      }
      return 'apply_formatting'

    case 'apply_template':
      return action === 'full' ? 'apply_full_format' : 'apply_layout_template'

    case 'manage_checklist':
      return 'update_task_checklist'

    case 'verify_document':
      return 'verify_formatting'

    default:
      return toolName
  }
}
