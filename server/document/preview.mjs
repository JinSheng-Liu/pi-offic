function normalizeAlign(raw) {
  const value = String(raw || '').toLowerCase()
  if (value === 'center' || value === 'centered') return 'center'
  if (value === 'right') return 'right'
  return 'left'
}

function cleanText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim()
}

export const PREVIEW_VERSION = 2

export function buildDocumentPreview(inspected, revision) {
  const allParagraphs = Array.isArray(inspected?.paragraphs) ? inspected.paragraphs : []
  const topNonEmpty = allParagraphs.filter(
    (p) => p.tableNestingLevel === 0 && cleanText(p.text).length > 0,
  )
  const sourceParagraphs = topNonEmpty.length
    ? topNonEmpty
    : allParagraphs.filter((p) => cleanText(p.text).length > 0)

  let charCount = 0
  let paragraphCount = 0
  for (const p of allParagraphs) {
    const compact = String(p.text || '').replace(/\s+/g, '')
    if (compact.length > 0) {
      paragraphCount += 1
      charCount += compact.length
    }
  }

  let title = ''
  let titleAlign = 'left'
  let startIndex = 0

  if (sourceParagraphs.length > 0) {
    const first = sourceParagraphs[0]
    const firstText = cleanText(first.text)
    const firstAlign = normalizeAlign(first.paragraph?.alignment)
    const looksLikeTitle =
      first.heading > 0 ||
      firstAlign === 'center' ||
      Boolean(first.font?.bold) ||
      firstText.length <= 42
    if (looksLikeTitle) {
      title = firstText.slice(0, 56)
      titleAlign = firstAlign
      startIndex = 1
    }
  }

  const lines = []
  for (let i = startIndex; i < sourceParagraphs.length && lines.length < 10; i += 1) {
    const p = sourceParagraphs[i]
    const text = cleanText(p.text)
    if (!text) continue
    const isHeading = p.heading > 0 || (Boolean(p.font?.bold) && text.length <= 36)
    lines.push({
      text: text.slice(0, 120),
      kind: isHeading ? 'heading' : 'body',
      align: normalizeAlign(p.paragraph?.alignment),
    })
  }

  const orientation =
    inspected?.sections?.[0]?.page?.orientation === 'landscape' ? 'landscape' : 'portrait'

  return {
    version: PREVIEW_VERSION,
    revision,
    title,
    titleAlign,
    lines,
    charCount,
    paragraphCount,
    tableCount: Array.isArray(inspected?.tables) ? inspected.tables.length : 0,
    imageCount: Number(inspected?.elements?.images || 0),
    orientation,
  }
}
