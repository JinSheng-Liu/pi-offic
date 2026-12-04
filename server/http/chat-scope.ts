import { resolveParagraphScope } from '../document/tasks/paragraph-scope.ts'
import { auditPlanInspection } from '../document/tasks/plan-audit.ts'
import { bindLocalFormatPlan } from '../document/tasks/local-format-plan.ts'
import { problem } from '../document/package.ts'
import {
  localOperation,
  localRequirement,
  ordinaryProof,
  ordinaryRequirements,
  pageNumberRequirements,
  referenceRequest,
  requestAllows,
  requestedFooterAlignment,
  requestsSectionPageNumbers,
  taskIntent,
  verifyLocalRequirement,
} from '../document/tasks/task-intent.ts'

export async function resolveChatScopeAndRequirements(options: {
  id: string
  input: Record<string, any>
  selection?: Record<string, any>
  continuing: boolean
  resumed: Record<string, any> | null
  requestHistory: string[]
  template: any
  checklist: Record<string, any>
  store: any
  readInspection: (bytes: Uint8Array) => Promise<any>
  startBytes: () => Promise<Uint8Array>
}) {
  const { id, input, selection, continuing, resumed, requestHistory, template, checklist, store, readInspection, startBytes } =
    options

  const initialAuthorization = resumed?.authorizationText ?? requestHistory[0] ?? input.message
  const supplement = continuing ? taskIntent(input.message) : null
  const resolvesLocal = Boolean(
    continuing &&
      resumed?.paragraphScope === null &&
      taskIntent(initialAuthorization).mode === 'local' &&
      supplement?.paragraph &&
      supplement.paragraph.kind !== 'unresolved',
  )

  const authorizationText = resolvesLocal ? input.message : initialAuthorization
  let intent = taskIntent(authorizationText, { template: Boolean(template), lockedFull: Boolean(resumed?.fullFormat) })
  const boundedRequirements = intent.mode === 'local'
    ? resumed?.requirements?.filter((item: any) => item.id.startsWith('local-plan-')) ??
      (!continuing ? bindLocalFormatPlan(authorizationText, await startBytes()) : [])
    : []
  const boundedFormat = boundedRequirements.length > 0
  if (boundedFormat && continuing) {
    const rebound = bindLocalFormatPlan(authorizationText, await store.bytes(id, input.revision))
    if (JSON.stringify(rebound) !== JSON.stringify(boundedRequirements)) {
      throw problem('工作稿中的授权段落已变化，请重新发起排版任务。', 409)
    }
  }
  if (boundedFormat) intent = { ...intent, mode: 'ordinary', paragraph: undefined }
  const readOnly = intent.mode === 'read'
  const resumeReadOnly = Boolean(continuing && !template && taskIntent(input.message).mode === 'read')
  if (readOnly) checklist.requiresPlan = false

  const scopeRequest = intent.paragraph
  const paragraphScope =
    !boundedFormat && !resolvesLocal && resumed?.paragraphScope !== undefined
      ? resumed.paragraphScope
      : scopeRequest
        ? resolveParagraphScope(
            resolvesLocal ? await store.bytes(id, input.revision) : await startBytes(),
            scopeRequest,
            continuing && !resolvesLocal ? undefined : selection,
          )
        : undefined

  const promptSelection =
    selection &&
    resolveParagraphScope(
      await (continuing ? store.bytes(id, input.revision) : startBytes()),
      { kind: 'selection' },
      selection,
    )
      ? { index: selection.index, text: selection.text }
      : undefined

  const localOp = localOperation(paragraphScope, scopeRequest) ?? undefined
  const localConflict = Boolean(
    continuing &&
      !resolvesLocal &&
      paragraphScope &&
      scopeRequest &&
      supplement?.paragraph &&
      JSON.stringify(supplement.paragraph) !== JSON.stringify(scopeRequest),
  )
  const local = localOp ? { ...localRequirement(paragraphScope, localOp), sourceRequestIndex: 0 } : undefined
  const directLocal = Boolean(!resumeReadOnly && intent.mode === 'local' && !localConflict && local)

  const setHostItem = (hostEntry: Record<string, any>) => {
    const idx = checklist.items.findIndex((item: any) => item.id === hostEntry.id)
    if (idx < 0) checklist.items.push(hostEntry)
    else checklist.items[idx] = hostEntry
  }

  const verifyLocal = async (revision: number) => {
    const proof = await verifyLocalRequirement(store, id, revision, local, readInspection, auditPlanInspection)
    setHostItem({
      id: local!.id,
      label: local!.label,
      requirement: true,
      host: true,
      revision,
      proof,
      state: proof.passed ? 'addressed' : 'awaitingVerification',
      reason: proof.passed ? '当前工作稿的目标属性符合要求。' : '当前稿尚未满足限定格式，或无法独立回读。',
    })
    return proof
  }

  if (intent.mode === 'local') {
    checklist.requiresPlan = true
    if (localConflict) {
      setHostItem({
        id: 'local-format',
        label: '指定范围的格式',
        host: true,
        state: 'needsDecision',
        revision: input.revision,
        reason: '补充的局部要求与已锁定任务不同，未修改。',
        question: '请确认沿用原要求继续，或按新目标另发任务。',
      })
    } else if (local && !directLocal) {
      await verifyLocal(input.revision)
    } else if (!directLocal) {
      setHostItem({
        id: 'local-format',
        label: '指定范围的格式',
        host: true,
        state: 'needsDecision',
        revision: input.revision,
        reason: '无法唯一核对局部范围或属性。',
        question: '请明确唯一段落或重新选择文字，并说明要修改的格式和值。',
      })
    }
  }

  const referenceSpec = intent.mode === 'ordinary' ? referenceRequest(authorizationText) : null
  let reference = resumed?.reference
  if (referenceSpec && !continuing) {
    const { documents, unavailable } = await store.list()
    const sameName = (item: any) =>
      item.name?.normalize('NFC').toLowerCase() === referenceSpec.name.normalize('NFC').toLowerCase()
    const found = documents.filter(sameName)
    if (found.length === 1 && found[0].id !== id && !unavailable.some(sameName)) {
      reference = {
        id: found[0].id,
        revision: found[0].revision,
        hash: found[0].current.hash,
        regions: referenceSpec.regions,
      }
    }
  }
  if (referenceSpec && !reference) {
    setHostItem({
      id: 'reference-source',
      label: '确定参考稿',
      host: true,
      state: 'needsDecision',
      revision: input.revision,
      reason: '无法绑定唯一可用的其他工作稿。',
      question: '请明确指定一份名称唯一且当前可打开的参考 DOCX。',
    })
  }

  let requirements: any[] = boundedFormat ? boundedRequirements : ['ordinary', 'read'].includes(intent.mode)
    ? resumed?.requirements ??
      (requestAllows(authorizationText, /正文|标题|全文|上边距/u)
        ? ordinaryRequirements(authorizationText, await readInspection(await startBytes()))
        : [])
    : []

  let requirementProofs: Array<Record<string, any>> = []
  const verifyRequirements = async (revision: number) => {
    if (!requirements.length) return []
    if (requirementProofs[0]?.revision === revision) return requirementProofs
    const data = await readInspection(await store.bytes(id, revision))
    requirementProofs = requirements.map((requirement) => ordinaryProof(requirement, data, revision, auditPlanInspection))
    for (const [idx, proof] of requirementProofs.entries()) {
      setHostItem({
        id: proof.requirementId,
        label: requirements[idx].label,
        host: true,
        requirement: true,
        state: proof.passed ? 'addressed' : 'awaitingVerification',
        revision,
        proof: { ...proof, checks: proof.checks.slice(0, 40) },
        reason: proof.passed ? '当前稿目标格式符合要求。' : '当前稿未通过该要求的独立回读。',
      })
    }
    return requirementProofs
  }
  await verifyRequirements(input.revision)

  const sectionPageRequest = intent.mode === 'ordinary' && requestsSectionPageNumbers(authorizationText)
  const pageRules = sectionPageRequest
    ? resumed?.pageRules ?? pageNumberRequirements(authorizationText, await readInspection(await startBytes()))
    : []
  const footerAlignment = intent.mode === 'ordinary' ? requestedFooterAlignment(authorizationText) : undefined
  const footerSections = footerAlignment
    ? (await readInspection(await startBytes())).pageNumbers
        .filter((section: any) => section.footers.some((footer: any) => footer.pageFields.length))
        .map((section: any) => section.index)
    : []
  const footerOperation = footerSections.length
    ? { scope: 'footerPageNumber', sectionIndices: footerSections, alignment: footerAlignment }
    : undefined

  if (
    intent.mode === 'ordinary' &&
    !pageRules.length &&
    !footerOperation &&
    (sectionPageRequest || requestAllows(authorizationText, /(?:页脚.{0,18}页码|分节页码|正文.{0,16}页码|页码从)/u))
  ) {
    setHostItem({
      id: 'section-page-numbers-unverified',
      label: '分节或页脚页码',
      host: true,
      state: 'needsDecision',
      revision: input.revision,
      reason: '宿主无法唯一确定页码的分节与期望值。',
      question: '请确认要设置的现有分节、编号格式和起点。',
    })
  }

  return {
    resolvesLocal,
    authorizationText,
    intent,
    readOnly,
    resumeReadOnly,
    boundedFormat,
    paragraphScope,
    promptSelection,
    localOp,
    localConflict,
    local,
    directLocal,
    reference,
    pageRules,
    footerOperation,
    setHostItem,
    verifyLocal,
    verifyRequirements,
    getRequirements: () => requirements,
    setRequirements: (value: any[]) => {
      requirements = value
    },
  }
}
