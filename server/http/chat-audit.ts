import { existingTocIdentity } from '../document/directory/toc-cache.ts'
import { auditFrontMatter } from '../document/front-matter/front-matter-audit.ts'
import { digest } from '../document/package.ts'
import { auditPlanInspection } from '../document/tasks/plan-audit.ts'
import {
  auditStructures,
  noteFormatTargets,
  pictureLayoutTargets,
  pictureResizeTargets,
  sectionSplitTargets,
  structuralTargets,
  tableAppearanceTargets,
} from '../document/tasks/structural-audit.ts'
import { pageNumberProof } from '../document/tasks/task-intent.ts'

const REGION_LABELS: Record<string, string> = {
  cover: '封面',
  authorization: '授权书',
  declaration: '声明',
}

export async function buildTaskTargets(options: {
  template: any
  readOnly: boolean
  fullMode: boolean
  startBytes: () => Promise<Uint8Array>
  originalRequest: string
  reference?: Record<string, any>
  pageRules: Array<Record<string, any>>
  footerOperation?: Record<string, any>
}): Promise<Array<Record<string, any>>> {
  const { template, readOnly, fullMode, startBytes, originalRequest, reference, pageRules, footerOperation } = options
  if (template || readOnly) return []

  return [
    ...(fullMode ? [] : await structuralTargets(startBytes, originalRequest)),
    ...(await tableAppearanceTargets(startBytes, originalRequest)),
    ...sectionSplitTargets(originalRequest),
    ...pictureLayoutTargets(originalRequest),
    ...(await pictureResizeTargets(startBytes, originalRequest)),
    ...(await noteFormatTargets(originalRequest, startBytes)),
    ...(reference?.regions ?? []).map((region: string) => ({
      id: `reference-${region}`,
      kind: 'taskReference',
      region,
      label: `核验参考${REGION_LABELS[region]}属性`,
    })),
    ...pageRules.map((rule) => ({ ...rule, kind: 'taskPageNumbers' })),
    ...(footerOperation ? [{ id: 'footer-page-alignment', kind: 'taskFooterAlignment', label: '核验页脚页码对齐' }] : []),
  ]
}

export function createTaskAuditReader(options: {
  id: string
  store: any
  readInspection: (bytes: Uint8Array) => Promise<any>
  targets: Array<Record<string, any>>
  reference?: Record<string, any>
  pageRules: Array<Record<string, any>>
  footerOperation?: Record<string, any>
  getTocRefreshFingerprint: () => string | undefined
}) {
  const { id, store, readInspection, targets, reference, pageRules, footerOperation, getTocRefreshFingerprint } = options
  let auditRevision: number | undefined
  let auditedTocRefresh: string | undefined
  let auditResult: any[] = []

  return async function readAudit(revision?: number): Promise<any[]> {
    const tocRefreshFingerprint = getTocRefreshFingerprint()
    if (!targets.length || revision === undefined) return []
    if (auditRevision === revision && auditedTocRefresh === tocRefreshFingerprint) {
      return auditResult
    }

    const bytes = await store.bytes(id, revision)
    const structuralOnly = targets.filter(
      (target) => !['taskPageNumbers', 'taskReference', 'taskFooterAlignment'].includes(target.kind),
    )
    const result: any[] = await auditStructures(bytes, structuralOnly)

    const toc = result.find((item) => item.id === 'structure-native-toc')
    if (toc && targets.some((target) => target.kind === 'toc' && target.preserveEntries)) {
      let fingerprint: string | undefined
      try {
        fingerprint = existingTocIdentity(bytes).fingerprint
      } catch (error: any) {
        if (error.status !== 422) throw error
      }
      if (!fingerprint || fingerprint !== tocRefreshFingerprint) {
        Object.assign(toc, {
          passed: false,
          reason: fingerprint ? '已有目录，等待执行本次刷新并回读。' : '当前稿缺少能安全刷新和回读的目录。',
        })
      }
    }

    if (reference) {
      const meta = await store.metadata(reference.id).catch((error: any) => {
        if ([404, 422].includes(error.status)) return null
        throw error
      })
      const compatible = meta?.revision === reference.revision && meta.current.hash === reference.hash
      const audit = compatible ? auditFrontMatter(bytes, await store.bytes(reference.id, reference.revision)) : null
      for (const region of reference.regions) {
        const matched = audit?.regions.find((item: any) => item.region === region)
        const passed = matched?.status === 'reference-properties-matched'
        const status = matched?.status ?? ''
        result.push({
          id: `reference-${region}`,
          passed,
          revision,
          hash: digest(bytes),
          needsDecision: !compatible || ['unresolved', 'reference-unresolved', 'content-mismatch'].includes(status),
          reason: passed
            ? '当前稿的目标区域参考属性匹配。'
            : matched?.reason ?? (compatible ? '当前稿的参考属性仍不匹配。' : '参考稿已变化或不可用，请重新确认。'),
        })
      }
    }

    if (pageRules.length) {
      const data = await readInspection(bytes)
      for (const rule of pageRules) {
        const proof = pageNumberProof(rule, data, revision)
        result.push({
          ...proof,
          reason: proof.passed
            ? '分节页码格式与起点已回读。'
            : proof.needsDecision
              ? '请明确各区域所在的分节。'
              : '分节页码尚未达到要求。',
        })
      }
    }

    if (footerOperation) {
      const data = await readInspection(bytes)
      const passed = auditPlanInspection(data, [{ label: '页脚页码对齐', operations: [footerOperation] }]).planTargetsVerified
      result.push({
        id: 'footer-page-alignment',
        passed,
        revision,
        hash: digest(bytes),
        reason: passed ? '现有页脚页码对齐已回读。' : '现有页脚页码对齐尚未达到要求。',
      })
    }

    auditRevision = revision
    auditedTocRefresh = tocRefreshFingerprint
    auditResult = result
    return auditResult
  }
}
