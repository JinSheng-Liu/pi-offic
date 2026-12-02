import { digest, problem, unpack, W, xml } from '../package.mjs'
import { bindCaptionListPages } from '../objects/caption-list-pages.mjs'
import { computeTocRefresh } from '../structure-operations.mjs'
import { refreshLinkedTocPages } from './linked-toc-pages.mjs'
import { locateToc } from './native-toc.mjs'
import { inspectNativeCaptionCaches, validateTocCacheSource, writeVerifiedTocCache } from './toc-cache.mjs'

async function prepareMainDirectory(bytes) {
  try {
    const plan = validateTocCacheSource(bytes, { optional: true })
    if (plan.kind === 'linked') {
      const { bytes: bound } = await refreshLinkedTocPages(bytes)
      return { bytes: bound, ...plan }
    }
    return { bytes, ...plan }
  } catch (error) {
    if (error.status !== 422) throw error
    try {
      const region = locateToc(xml(unpack(bytes)['word/document.xml']))
      // 空目录域可以按现有标题生成。已有条目、说明或其他字段交由原稿保留。
      const headingField = /^\s*TOC(?:\s+\\[hzu])*\s+\\o\s+"[1-9]-[1-9]"(?:\s+\\[hzu])*\s*$/iu
      const empty = region?.cache.length === 1 && headingField.test(region.instruction.textContent) &&
        ![...region.cache[0].getElementsByTagNameNS(W, 't')].some(node => node.textContent.trim()) &&
        region.cache[0].getElementsByTagNameNS(W, 'instrText').length === 1 &&
        !region.cache[0].getElementsByTagNameNS(W, 'hyperlink').length
      if (!empty) throw error
      const refreshed = await computeTocRefresh(bytes, { mode: 'refresh' })
      return { bytes: refreshed.bytes, ...validateTocCacheSource(refreshed.bytes) }
    } catch (reason) {
      if (reason.status !== 422) throw reason
      return { bytes, kind: 'unsupported', anchors: [], reason: reason.message }
    }
  }
}

export async function prepareDirectoryExport(source, includeBytes = false) {
  // 图表清单用原稿的段落边界定位，随后主目录可按需生成空缺条目。
  let caption = { bytes: source, anchors: [] }
  let captionReason
  try {
    caption = await bindCaptionListPages(source, undefined, { optional: true })
  } catch (error) {
    if (error.status !== 422) throw error
    captionReason = error.message
  }
  const { bytes, kind, anchors, reason } = await prepareMainDirectory(caption.bytes)
  const nativeCaptions = inspectNativeCaptionCaches(bytes, [...anchors, ...caption.anchors])
  if (nativeCaptions.unavailable)
    captionReason = [captionReason, `${nativeCaptions.unavailable} 个原生图表清单缺少完整页码域或唯一目标书签。`].filter(Boolean).join(' ')
  const captionAnchors = [...caption.anchors, ...nativeCaptions.anchors]
  const plan = {
    kind, anchors, reason, captionAnchors, captionReason,
    prepared: bytes !== source,
    ...(anchors.length || captionAnchors.length ? { sourceHash: digest(source) } : {}),
  }
  return includeBytes ? { ...plan, bytes, boundCaptionAnchors: caption.anchors, nativeCaptionAnchors: nativeCaptions.anchors } : plan
}

export async function writeDirectoryExport(source, evidence, prepared) {
  if (evidence?.sourceHash !== digest(source)) throw problem('页码证据与当前文档的文件摘要不一致', 409)
  const plan = prepared ?? await prepareDirectoryExport(source, true)
  const result = writeVerifiedTocCache(plan.bytes, { sourceHash: digest(plan.bytes), labels: evidence.labels },
    plan.boundCaptionAnchors, { optional: true, skipDirectory: plan.kind === 'unsupported',
      nativeCaptionAnchors: plan.nativeCaptionAnchors })
  return { ...result, prepared: plan.prepared }
}
