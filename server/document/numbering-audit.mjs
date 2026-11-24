const headingPrefix = /^(\s*)(第\s*(?:\d+|[零〇一二两三四五六七八九十百千]+)\s*章|[（(](?:\d+|[一二三四五六七八九十百千]+)[）)]|(?:\d+(?:\.\d+){0,8}|[一二三四五六七八九十百千]+)[、.)．]|\d+(?:\.\d+){0,8}(?=\s|$))(\s*)/u
const compact = (value, limit = 120) => String(value || '').slice(0, limit)

export function auditNumbering(data, revision) {
  const headings = data.paragraphs.filter(paragraph => paragraph.heading > 0)
  const numbered = []
  const unprefixed = []
  const chapters = []
  const native = []
  for (const paragraph of headings) {
    if (Number(paragraph.numbering?.id) > 0) {
      native.push({ index: paragraph.index, level: paragraph.heading, numbering: paragraph.numbering, text: compact(paragraph.text) })
      continue
    }
    const match = headingPrefix.exec(paragraph.text)
    if (!match) {
      unprefixed.push({ index: paragraph.index, level: paragraph.heading, text: compact(paragraph.text) })
      continue
    }
    numbered.push({ index: paragraph.index, level: paragraph.heading, number: match[2], text: compact(paragraph.text) })
    const chapter = /^第\s*(\d+)\s*章$/u.exec(match[2])
    if (chapter && Number.isSafeInteger(Number(chapter[1]))) chapters.push(Number(chapter[1]))
  }
  const chapterGaps = []
  const uniqueChapters = [...new Set(chapters)].sort((a, b) => a - b)
  const present = new Set(uniqueChapters)
  for (let expected = 1; expected <= Math.min(uniqueChapters.at(-1) || 0, 1000); expected++) if (!present.has(expected)) chapterGaps.push(`第${expected}章`)
  const captions = data.captions || []
  const manual = captions.filter(caption => caption.numbering !== 'sequence-field')
  const report = {
    revision,
    headings: { total: headings.length, native: native.slice(0, 80), nativeCount: native.length, numbered: numbered.slice(0, 80), numberedCount: numbered.length, unprefixed: unprefixed.slice(0, 80), unprefixedCount: unprefixed.length, chapterGaps, truncated: native.length > 80 || numbered.length > 80 || unprefixed.length > 80, chapterGapLimit: 1000 },
    nativeLists: { paragraphCount: data.elements?.lists || 0, note: '原生列表编号由编辑器或 Word 列表能力维护，不应与手工标题序号混合重排。' },
    captions: { total: captions.length, sequenceFields: captions.length - manual.length, manualOrUnverified: manual.length, unassociated: captions.filter(caption => !caption.associationVerified).length, examples: manual.slice(0, 30).map(caption => ({ index: caption.index, kind: caption.kind, text: compact(caption.text) })) },
    equations: { total: data.elements?.equations || 0, capability: '仅独立显示 OMML 公式可由 numberEquations 添加 SEQ 域；行内、图片或混排公式需报告限制。' },
    recommendations: [],
  }
  if (report.headings.unprefixedCount) report.recommendations.push('存在未带手工序号且无直接原生编号的已识别标题；用户明确要求自动编号时，用 apply_native_numbering 按真实段落分组，样式继承编号需以工具校验为准。')
  if (report.headings.chapterGaps.length) report.recommendations.push('阿拉伯章节手工序号存在缺口；按用户要求使用原生编号，不能用文本替换冒充自动编号。')
  if (report.captions.manualOrUnverified) report.recommendations.push('存在手工或未验证关联的题注；明确要求正式题注时再用 convertCaptions 或 add_captions，避免重复添加。')
  if (report.equations.total) report.recommendations.push('发现公式；明确要求公式编号时单独调用 numberEquations，并回读域结果。')
  return report
}
