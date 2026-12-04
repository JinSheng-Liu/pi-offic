import { requestsThreeLineTables } from '../../document/tasks/structural-audit.ts'
import { requestAllows, requestsSectionPageNumbers, singleDocumentOperation } from '../../document/tasks/task-intent.ts'
import { DOCUMENT_READ_OPERATIONS } from './scope.guard.ts'

export function resolveOrdinaryOperations(
  requestText: string,
  reference?: { regions: string[] },
): string[] {
  const singleOperation = singleDocumentOperation(requestText)
  if (singleOperation) {
    return [...DOCUMENT_READ_OPERATIONS, 'update_task_checklist', singleOperation, 'verify_formatting']
  }

  const operations = [
    'inspect_document',
    'apply_formatting',
    'verify_formatting',
    'read_task_request',
    'read_task_report',
    'update_task_checklist',
  ]

  const keywordGroups: Array<[RegExp, ...string[]]> = [
    [/页眉|页脚|首页不同|奇偶页/u, 'set_header_footer'],
    [/页码|续编/u, 'set_section_page_numbers'],
    [/编号|列表|条款/u, 'audit_numbering', 'apply_native_numbering'],
    [/目录|\bTOC\b|Table of Contents/iu, 'update_native_toc', 'normalize_toc_layout'],
    [/题注|图题|表题|caption/iu, 'add_captions', 'normalize_caption_layout'],
    [/(?:转成|转为|转换成|转换为|做成).*表格/u, 'convert_tabular_text'],
    [/一致性|格式分布/u, 'analyze_formatting'],
  ]

  for (const [pattern, ...tools] of keywordGroups) {
    if (requestAllows(requestText, pattern)) {
      operations.push(...tools)
    }
  }

  if (requestsSectionPageNumbers(requestText) && !operations.includes('set_section_page_numbers')) {
    operations.push('set_section_page_numbers')
  }
  if (requestsThreeLineTables(requestText) && !operations.includes('convert_tabular_text')) {
    operations.push('convert_tabular_text')
  }
  if (reference) {
    operations.push(
      'audit_reference_front_matter',
      ...reference.regions.map((region) => `restore_reference_${region}`),
    )
  }

  return operations
}
