import {documentCoverage} from './front-matter/coverage.ts'
export function qualityReport(data, validation, { contentVerified = true } = {}) {
  const risks = data.layoutRisks?.warnings || []
  const limitations = [...new Set([...(validation.limitations || []),
    '分页、重叠、留白及实际字体显示尚未核验。',
    ...risks.map(risk => risk.message),
    ...(contentVerified ? [] : ['当前操作未验证正文内容保持。']),
  ])]
  return { documentCoverage:documentCoverage(data), status: limitations.length ? 'partial' : 'passed', checks: validation.checks,
    ...(validation.verifiedTargets?.length ? {verifiedTargets:validation.verifiedTargets} : {}),
    limitations, coverage: { package: 'verified', targetedFormatting: validation.checks.includes('目标格式重读验证') ? 'verified' : 'not-applicable',
      floatingObjects: data.layoutRisks?.floatingCount > 0 ? 'not-fully-processed' : 'no-structural-risk-detected', visualLayout: 'not-verified', content: contentVerified ? 'verified' : 'not-verified' },
    layoutRisks: data.layoutRisks || {warnings:[],visualVerified:false} }
}

// 仅以下操作能保持段落顺序不变；结构级变更需要重新定位锚点。
export function committedParagraphTargets(validation) {
  const operations = validation?.operationReceipt?.operations || []
  if (!operations.length || operations.some((op) => !['namedStyle', 'characterStyle', 'indices', 'text'].includes(op.scope))) return []
  return [...new Set(operations.flatMap((op) => op.indices || []))].filter((index) => Number.isInteger(index) && index >= 0)
}
