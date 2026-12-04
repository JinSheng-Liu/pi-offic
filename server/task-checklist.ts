import { currentChecklistItem, tocPageNumbersId, tocPageNumbersReason } from './task-lifecycle.ts'

const TOC_PAGE_NUMBERS_LABEL = '重算并核对目录页码'

export const isDirectoryPageCommand = (request: string): boolean =>
  /^(?:请\s*)?(?:(?:只|仅|并且?|另外)\s*)?(?:(?:重算|重新计算|核对|更新)(?:并核对)?\s*(?:现有|当前)?目录(?:的)?页码|按\s*Studio\s*分页更新(?:目录)?页码)[。！!]?$/iu.test(
    request.normalize('NFKC').trim(),
  )

function requestsTocPageNumbers(request: string): boolean {
  const clauses = request.split(/[。；;\n！？!?]/u)
  const allowUnverified = clauses.some((clause) =>
    /(?:如果|若)[^。]{0,45}(?:不能|无法)[^。]{0,35}(?:重算|计算|核验)[^。]{0,16}页码[^。]{0,35}目录(?:的)?页码未核验/u.test(
      clause,
    ),
  )

  return clauses.some((clause) => {
    if (clause.split(/[，,]/u).some(isDirectoryPageCommand)) return true
    if (
      allowUnverified &&
      (/(?:如果|若).*(?:不能|无法).*目录(?:的)?页码未核验/u.test(clause) ||
        /(?:分别|单独|一并)?(?:说明|报告|列出).*页码是否(?:已)?(?:核验|验证)/u.test(clause))
    ) {
      return false
    }
    if (allowUnverified && /(?:未|没)(?:检查|核验|验证).*目录(?:的)?页码.*(?:不得|不要|不应).*通过/u.test(clause)) {
      return false
    }

    for (const match of clause.matchAll(
      /目录(?:的)?页码|目录[^，,]{0,16}?(?:重算|更新|校准|核对|准确|正确|实际)(?:[^，,]{0,6})?页码/gu,
    )) {
      const before = clause.slice(0, match.index).split(/[，,]/u).at(-1) ?? ''
      const after = clause.slice((match.index ?? 0) + match[0].length).split(/[，,]/u)[0] ?? ''
      if (
        /(?:不(?:要|用|必|需要)|无需|无须|保留)\s*(?:重算|更新|核对|校准|修改|检查)?\s*(?:原有|已有|现有|准确的)?\s*$/u.test(
          before,
        ) ||
        /^\s*(?:不(?:变|用|必|需要|要)|无需|无须|保持|保留|(?:的)?(?:字体|字号|颜色|格式|样式|对齐|缩进|位置|制表位|引导线))/u.test(
          after,
        )
      ) {
        continue
      }
      const matchesBodyPages =
        /^\s*(?:(?:应当|需要|要求|要|应|需|须|必须)\s*)?(?:跟|和|与)\s*(?:正文|实际分页)(?:的?(?:实际)?页码)?\s*(?:一致|对应|对得上|相符)/u.test(
          after,
        )
      if (matchesBodyPages || /(?:重算|重新计算|计算|生成|更新|校准|核对|准确|正确|实际)/u.test(before + match[0] + after)) {
        return true
      }
    }
    return false
  })
}

function addHostItems(checklist: Record<string, any>, request: string): Record<string, any> {
  if (requestsTocPageNumbers(request) && !checklist.items.some((item: any) => item.id === tocPageNumbersId)) {
    checklist.items.push({
      id: tocPageNumbersId,
      label: TOC_PAGE_NUMBERS_LABEL,
      host: true,
      state: 'blocked',
      reason: tocPageNumbersReason,
    })
  }
  return checklist
}

export function createChecklist(request: string): Record<string, any> {
  const requiresPlan =
    !/^(?:请\s*)?(?:读取|查看|只(?:分析|检查|解释))/.test(request.trim()) &&
    /(?:排版|校排|整理|统一|修改|改成|改为|设为|设置|规范|调整|对齐|居中|加粗|缩进|行距|着色|编号|转换|生成|更新|应用)/.test(
      request,
    )
  return addHostItems({ schemaVersion: 2, requiresPlan, items: [], continuations: 0, stopReason: null }, request)
}

export function resumeChecklist(previous: Record<string, any> | undefined, request: string): Record<string, any> {
  if (previous?.schemaVersion === 2) {
    const next = structuredClone(previous)
    next.items = next.items.map(currentChecklistItem).filter(Boolean)
    next.continuations = 0
    next.stopReason = null
    for (const item of next.items) {
      if (item.requirement || item.proof || item.host) continue
      if (['blocked', 'needsDecision', 'addressed', 'notApplicable'].includes(item.state)) {
        item.state = 'pending'
        delete item.evidenceId
        delete item.question
        delete item.failure
        delete item.evidence
      }
    }
    return addHostItems(next, request)
  }
  return createChecklist(request)
}

export function updateChecklist(
  checklist: Record<string, any>,
  items: Array<Record<string, any>>,
  currentRevision: number,
  evidence: Array<Record<string, any>> = [],
  hostVerified = new Set<string>(),
): Record<string, any> {
  if (!Array.isArray(items) || !items.length || items.length > 60) {
    throw new Error('任务清单需要 1–60 项')
  }

  const next = structuredClone(checklist.items)
  const seen = new Set<string>()
  const validStates = ['pending', 'awaitingVerification', 'addressed', 'blocked', 'needsDecision', 'notApplicable']

  for (const item of items) {
    if (!item.id || seen.has(item.id) || !item.label?.trim() || !validStates.includes(item.state)) {
      throw new Error('任务项 ID、名称或状态无效')
    }
    seen.add(item.id)
    if (item.id === tocPageNumbersId || item.id === 'template-cover-pagination') {
      throw new Error('目录页码和封面的实际页位不能由聊天提交作为证据')
    }
    const existing = next.find((entry: any) => entry.id === item.id)
    if (existing && existing.label !== item.label) {
      throw new Error('已有任务项不能改名；请新增补充项')
    }
    if (item.state !== 'pending' && (!item.reason?.trim() || item.revision !== currentRevision)) {
      throw new Error('关闭任务项必须提供当前版本和具体检查依据或阻塞原因')
    }

    let proof: Record<string, any> | undefined
    if (['addressed', 'notApplicable'].includes(item.state) && !hostVerified.has(item.id)) {
      proof = evidence.find(
        (entry) =>
          entry.toolCallId === item.evidenceId &&
          entry.revision === currentRevision &&
          (item.state === 'notApplicable' ? entry.kind === 'inspection' : ['commit', 'verification'].includes(entry.kind)),
      )
      if (!proof?.targets?.includes(item.target?.trim())) {
        throw new Error('已处理或不适用必须引用当前版本相关工具证据 evidenceId，并使用该证据返回的 target')
      }
    }

    if (item.state === 'blocked') {
      const failure = evidence.find(
        (entry) =>
          entry.toolCallId === item.evidenceId &&
          entry.isError &&
          entry.revision === currentRevision &&
          !['update_task_checklist', 'manage_checklist'].includes(entry.toolName),
      )
      if (!failure || !item.target?.trim()) {
        throw new Error(
          '受阻必须关联当前版本真实失败的工具调用 evidenceId，并限定具体 target；未检查应保持 pending 或 awaitingVerification',
        )
      }
    }

    if (item.state === 'needsDecision' && !item.question?.trim()) {
      throw new Error('需要确认必须给出具体 question，不能用未检查替代')
    }

    const entry: Record<string, any> = {
      id: item.id,
      label: item.label,
      state: item.state,
      ...(item.state !== 'pending' ? { reason: item.reason, revision: item.revision } : {}),
    }
    if (proof) Object.assign(entry, { evidenceId: proof.toolCallId, target: item.target.trim(), evidence: proof })
    if (item.state === 'blocked') {
      Object.assign(entry, {
        evidenceId: item.evidenceId,
        target: item.target,
        failure: structuredClone(evidence.find((e) => e.toolCallId === item.evidenceId)),
      })
    }
    if (item.state === 'needsDecision') entry.question = item.question

    if (existing) next[next.indexOf(existing)] = entry
    else next.push(entry)
  }

  if (next.length > 60) throw new Error('任务清单最多 60 项')
  checklist.items = next
  return checklist
}

export async function runToTaskBoundary(options: {
  prompt: (request: string) => Promise<void>
  request: string
  checklist: Record<string, any>
  revision: () => Promise<number>
  revalidate?: (item: any, revision: number) => Promise<boolean>
  hasCommits: () => boolean
  signal?: AbortSignal
  persist: () => Promise<void>
  stopReason?: () => string | undefined
}): Promise<void> {
  const { prompt, request, checklist, revision, revalidate, hasCommits, signal, persist, stopReason } = options
  signal?.throwIfAborted()
  await prompt(request)
  signal?.throwIfAborted()

  const currentRevision = await revision()
  await refreshChecklistEvidence(checklist, currentRevision, revalidate)
  signal?.throwIfAborted()

  checklist.items = checklist.items.map(currentChecklistItem).filter(Boolean)
  const unresolved = checklist.items.filter((item: any) => !['addressed', 'notApplicable'].includes(item.state))
  const missingPlan = (checklist.requiresPlan || hasCommits()) && !checklist.items.length

  if (unresolved.some((item: any) => item.state === 'needsDecision')) {
    checklist.stopReason = 'needs-decision'
  } else if (unresolved.some((item: any) => ['pending', 'awaitingVerification'].includes(item.state)) || missingPlan) {
    checklist.stopReason = stopReason?.() || 'scope-pending'
  } else if (unresolved.length) {
    checklist.stopReason = 'blocked'
  } else {
    checklist.stopReason = 'scope-addressed'
  }

  await persist()
}

export async function refreshChecklistEvidence(
  checklist: Record<string, any>,
  revision: number,
  revalidate?: (item: any, revision: number) => Promise<boolean>,
): Promise<void> {
  for (const item of checklist.items) {
    if (!['addressed', 'notApplicable'].includes(item.state) || item.revision === revision) continue
    if (item.state === 'addressed' && item.evidence && (await revalidate?.(item, revision))) {
      item.revision = revision
      continue
    }
    item.state = 'awaitingVerification'
    item.reason = '工作稿已变化，请重新定位或回读此项；不要重复已提交操作。'
  }
}
