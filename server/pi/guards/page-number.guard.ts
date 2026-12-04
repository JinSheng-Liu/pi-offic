import { problem } from '../../document/package.ts'
import type { DocumentTaskState } from '../pi.types.ts'

export function assertPageNumberBoundaries(options: {
  task: DocumentTaskState | undefined
  operationName: string
  args: Record<string, any>
  operations?: Array<Record<string, any>>
}): void {
  const { task, operationName, args, operations } = options
  const pageRules = task?.pageRules
  const footerOperation = task?.footerOperation

  if (
    pageRules?.some((rule) => rule.startOnly) &&
    operations?.some((op) => op.scope === 'ensurePageNumbers' || (op.scope === 'footerPageNumber' && !footerOperation))
  ) {
    throw problem('本次只授权修改已定位分节的起始页码。', 422)
  }

  const sectionNumbers =
    operationName === 'set_section_page_numbers'
      ? args.sections
      : operations?.filter((op) => op.scope === 'sectionPageNumbers').flatMap((op) => op.sections)

  if (
    footerOperation &&
    !pageRules?.length &&
    (sectionNumbers?.length || operations?.some((op) => op.scope === 'ensurePageNumbers'))
  ) {
    throw problem('本次只授权调整现有页脚页码的对齐。', 422)
  }

  if (
    footerOperation &&
    operations?.some(
      (op) =>
        op.scope === 'footerPageNumber' &&
        (op.alignment !== footerOperation.alignment ||
          op.font ||
          op.sectionIndices?.some((index: number) => !footerOperation.sectionIndices.includes(index))),
    )
  ) {
    throw problem('页脚页码操作超出已授权的对齐或分节。', 422)
  }

  if (
    pageRules?.length &&
    sectionNumbers?.some(
      (rule: Record<string, any>) =>
        !pageRules.some(
          (wanted) =>
            wanted.index === rule.index &&
            wanted.expected.format === rule.format &&
            wanted.expected.start === (rule.start ?? null) &&
            rule.alignment === undefined,
        ),
    )
  ) {
    throw problem('分节页码操作超出已确认的节、格式或起点。', 422)
  }

  const touchesPageNumbers =
    Boolean(sectionNumbers?.length) ||
    Boolean(operations?.some((op) => op.scope === 'ensurePageNumbers' || op.scope === 'footerPageNumber'))

  if (
    touchesPageNumbers &&
    task?.checklist.items.some((item) => item.id === 'section-page-numbers-unverified')
  ) {
    throw problem('请先明确页码格式、起点和要调整的现有分节，未修改。', 422)
  }
}
