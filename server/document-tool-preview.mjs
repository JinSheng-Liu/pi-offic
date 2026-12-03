// 对话只展示工具输入输出中的文档字段，避免把运行时数据原样发送到浏览器。
const inputFields = new Set(`revision view detail offset limit indices tableIndex query name section operations batches
  ids summaryOnly sections scope heading index reportId items captions paragraphIndex mode kind variant
  rules structure skipUncertain splitInlineAbstracts levels text alignment font paragraph columnRatios`.split(/\s+/u))
const outputFields = new Set(`revision currentRevision affected writeOutcome state code committed retryable correction
  view detail items pagination totals elements recommendations limitations count styles fonts alignments example
  proof proofSummary proofs validation audit steps savedBatchChecks results requestCount nextOffset index total
  name section request fragment checked passed formatted converted formattedEntries captions regions
  pageNumbersRecalculated visualVerified detailsOmitted requiresReread error reason identicalReadAvailableAt`.split(/\s+/u))

function previewFields(value, fields) {
  if (!value || typeof value !== 'object') return
  const selected = Object.fromEntries(Object.entries(value).filter(([key]) => fields.has(key)))
  if (!Object.keys(selected).length) return
  const preview = JSON.stringify(selected, (key, content) => {
    if (/^(?:api.?key|authorization|credential|password|secret|token|stack|hash|path|thinking|reasoning(?:_content)?|content)$/iu.test(key)) return
    return content
  }, 2)
  return preview.length > 12_000 ? preview.slice(0, 12_000) + '\n… 内容较长，已截断' : preview
}

export function toolInputPreview(args) {
  return previewFields(args, inputFields)
}

export function toolOutputPreview(event) {
  const details = event.result?.details
  if (event.toolName === 'load_document_skill' && typeof details?.content === 'string') {
    return previewFields({ name: details.name, section: details.section ?? '正文', count: details.content.length }, outputFields)
  }
  return previewFields(details, outputFields)
}
