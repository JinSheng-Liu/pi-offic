import { problem } from '../../document/package.ts'
import { selectNotes } from '../../document/objects/note-format.ts'
import { assertParagraphScope } from '../../document/tasks/paragraph-scope.ts'
import { authorizesNoteFormat } from '../../document/tasks/structural-audit.ts'
import {
  requireExplicitStyleCreation,
  assertLocalOperations,
  assertOrdinaryOperations,
  locksOrdinaryScope,
  requestsMergedHeaderFill,
} from '../../document/tasks/task-intent.ts'
import { tocPageNumbersId } from '../../task-lifecycle.ts'
import type { DocumentStoreLike, DocumentTaskState } from '../pi.types.ts'
import { assertPageNumberBoundaries } from './page-number.guard.ts'
import { assertPreservedStructures } from './preserved-structure.guard.ts'
import { assertTocAndSectionPermissions } from './structure-permission.guard.ts'

export const DOCUMENT_READ_OPERATIONS = ['inspect_document', 'read_task_request', 'read_task_report', 'read_skill']
export const TEMPLATE_OPERATIONS = [
  'inspect_document',
  'analyze_formatting',
  'apply_layout_template',
  'verify_formatting',
  'read_task_report',
  'read_task_request',
  'read_skill',
]
export const FULL_FORMAT_OPERATIONS = [
  'inspect_document',
  'read_task_request',
  'read_task_report',
  'read_skill',
  'apply_full_format',
  'verify_formatting',
]

const NON_PLAN_OPERATIONS = new Set([
  ...DOCUMENT_READ_OPERATIONS,
  'update_task_checklist',
  'analyze_formatting',
  'audit_numbering',
  'audit_reference_front_matter',
  'verify_formatting',
])

const REFERENCE_REGION_MAP: Record<string, string> = {
  restore_reference_cover: 'cover',
  restore_reference_declaration: 'declaration',
  restore_reference_authorization: 'authorization',
}

export function assertTaskPlanned(
  task: DocumentTaskState | undefined,
  operationName: string,
  args: Record<string, any>,
): void {
  if (task?.intent.mode !== 'ordinary' || !task.checklist.requiresPlan || task.readOnly || task.resumeReadOnly) {
    return
  }
  if (
    task.checklist.items.some((item) => item.id !== tocPageNumbersId) ||
    (['set_section_page_numbers', 'update_native_toc'].includes(operationName) &&
      task.checklist.items.some((item) => item.host))
  ) {
    return
  }
  if (NON_PLAN_OPERATIONS.has(operationName)) return
  if (operationName === 'apply_formatting' && args.requirements?.length && args.batches?.length) return
  throw problem('执行修改前需要本次排版清单。', 422)
}

async function assertObjectAndNoteAuthorization(
  task: DocumentTaskState | undefined,
  operations: Array<Record<string, any>> | undefined,
  inspectCurrent: () => Promise<Record<string, any>>,
): Promise<void> {
  if (!operations?.length) return
  const targets = task?.targets ?? []

  if (
    operations.some(
      (op) =>
        op.objectLayout === 'rightSquare' &&
        !targets.some(
          (target) => target.kind === 'pictureLayout' && target.property === 'square' && target.name === op.expectedName,
        ),
    )
  ) {
    throw problem('请明确指定要移到正文右侧并设为四周型环绕的图片原名', 422)
  }

  if (
    operations.some(
      (op) =>
        op.objectLayout === 'resizeToWidth' &&
        !targets.some(
          (target) =>
            target.kind === 'pictureResize' &&
            target.heightEmu &&
            target.name === op.expectedName &&
            target.widthEmu === op.widthEmu,
        ),
    )
  ) {
    throw problem('等比缩放需明确图片原名和目标宽度，且与本任务要求一致', 422)
  }

  if (
    operations.some(
      (op) =>
        op.objectLayout === 'topBottom' &&
        !targets.some(
          (target) =>
            target.kind === 'pictureLayout' && target.property === 'topBottom' && target.name === op.expectedName,
        ),
    )
  ) {
    throw problem('请明确指定要改为上下型环绕的图片原名', 422)
  }

  for (const op of operations) {
    if (op?.scope !== 'notes') continue
    const target = authorizesNoteFormat(targets, op)
    if (!target) {
      throw problem('请明确注释范围和格式；按原文定位时须唯一匹配并使用用户给出的片段', 422)
    }
    if (op.noteText !== undefined) {
      const entries = selectNotes((await inspectCurrent()).notes, op as any)
      if (
        entries.length !== 1 ||
        entries[0].id !== target.resolvedId ||
        !entries[0].supported ||
        entries[0].referenceCount !== 1
      ) {
        throw problem('当前稿的注释原文不再唯一匹配任务起点的目标，未修改', 422)
      }
    }
  }
}

export async function authorizeDocumentOperation(options: {
  store: DocumentStoreLike
  documentId: string
  task: DocumentTaskState | undefined
  readInspection: (bytes: Uint8Array) => Promise<Record<string, any>>
  operationName: string
  args: Record<string, any>
}): Promise<Record<string, any>> {
  const { store, documentId, task, readInspection, operationName } = options
  let args = options.args

  if (task?.allowedTools && !task.allowedTools.has(operationName)) {
    throw problem('本阶段没有开放该文档工具。', 422)
  }

  const operations = operationName === 'apply_formatting' ? args.operations : undefined
  const tableOperations =
    operationName === 'apply_full_format'
      ? args.structure?.tables
      : operations?.filter((op: Record<string, any>) => op.scope === 'tableAppearance')

  if (
    tableOperations?.some((op: Record<string, any>) => op.appearance?.includeMergedHeaderCells) &&
    !requestsMergedHeaderFill(task?.authorizationText ?? '')
  ) {
    throw problem('请明确是否将整个跨行合并单元格一起着色，未修改。', 422)
  }

  assertPageNumberBoundaries({ task, operationName, args, operations })

  const inspectCurrent = () => store.bytes(documentId, args.revision).then(readInspection)

  if (task?.intent.mode === 'local' && operations) {
    assertLocalOperations(task.local?.operation, operations)
  }
  if (task?.boundedFormat && operations?.some(op => op.scope !== 'indices' ||
      !Array.isArray(op.indices) || !op.indices.length ||
      op.indices.some(index => !task.requirements.some((requirement: any) => requirement.targets?.some(target => target.index === index))))) {
    throw problem('操作超出已授权的段落范围。', 422)
  }
  if (task?.requirements.length && operations) {
    assertOrdinaryOperations(
      task.requirements,
      operations,
      await inspectCurrent(),
      task.boundedFormat === true || locksOrdinaryScope(task.authorizationText, task.requirements),
    )
  }

  await assertPreservedStructures({ task, operationName, args, operations, inspectCurrent })
  await assertTocAndSectionPermissions({ store, documentId, task, operationName, args, operations, inspectCurrent })

  if (/^restore_reference_|^audit_reference_front_matter$/u.test(operationName)) {
    const reference = task?.reference
    const region = REFERENCE_REGION_MAP[operationName]
    if (!reference || (region && !reference.regions.includes(region))) {
      throw problem('本次任务未绑定该参考稿或区域。', 422)
    }
    const current = await store.metadata(reference.id)
    if (current.revision !== reference.revision || current.current.hash !== reference.hash) {
      throw problem('参考稿已变化，请重新发起任务确认参考稿。', 409)
    }
    args = { ...args, referenceId: reference.id, referenceRevision: reference.revision }
  }

  if ((task?.readOnly || task?.resumeReadOnly) && !DOCUMENT_READ_OPERATIONS.includes(operationName) && operationName !== 'verify_formatting') {
    throw problem('本阶段仅复核，不允许修改文档', 409)
  }
  if (task?.template && !TEMPLATE_OPERATIONS.includes(operationName)) {
    throw problem('模板任务只能通过应用模板工具写入文档', 409)
  }
  if (task?.full && !FULL_FORMAT_OPERATIONS.includes(operationName)) {
    throw problem('全文格式任务只允许通过宿主清单修改文档', 409)
  }

  assertParagraphScope(task?.paragraphScope, operationName, args)
  if (operations) (requireExplicitStyleCreation as (ops: unknown[], requests?: string[]) => void)(operations, task?.requests)
  await assertObjectAndNoteAuthorization(task, operations, inspectCurrent)

  return args
}
