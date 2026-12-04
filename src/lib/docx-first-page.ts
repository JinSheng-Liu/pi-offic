import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

/** 低于该体积的文档本身解析极快，无需裁剪 */
export const FIRST_PAGE_SLICE_THRESHOLD_BYTES = 160 * 1024

const MAX_BODY_BLOCKS = 48
const MAX_VISIBLE_CHARS = 5200

type BodyChild = {
  tag: string
  raw: string
}

/**
 * 在 <w:body> 内部扫描所有直接子元素（处理注释、CDATA、指令与属性引号，避免误截断）。
 */
function scanTopLevelElements(inner: string): BodyChild[] {
  const children: BodyChild[] = []
  const len = inner.length
  let i = 0
  let depth = 0
  let start = -1
  let rootTag = ''

  while (i < len) {
    const lt = inner.indexOf('<', i)
    if (lt === -1) break

    // XML 注释 <!-- ... -->
    if (inner.startsWith('<!--', lt)) {
      const end = inner.indexOf('-->', lt + 4)
      i = end === -1 ? len : end + 3
      continue
    }

    // 解析 CDATA 区块 <![CDATA[ ... ]]>
    if (inner.startsWith('<![CDATA[', lt)) {
      const end = inner.indexOf(']]>', lt + 9)
      i = end === -1 ? len : end + 3
      continue
    }

    // 处理指令 <? ... ?> 或声明 <! ... >
    if (inner.startsWith('<?', lt)) {
      const end = inner.indexOf('?>', lt + 2)
      i = end === -1 ? len : end + 2
      continue
    }
    if (inner.startsWith('<!', lt)) {
      const end = inner.indexOf('>', lt + 2)
      i = end === -1 ? len : end + 1
      continue
    }

    // 找到当前标签对应的结束 '>'（跳过属性引号内的 '>'）
    let gt = lt + 1
    let quote: string | null = null
    while (gt < len) {
      const ch = inner[gt]!
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      gt++
    }
    if (gt >= len) break

    const isClosing = inner[lt + 1] === '/'
    const isSelfClosing = !isClosing && inner[gt - 1] === '/'

    if (depth === 0) {
      if (!isClosing) {
        let nameEnd = lt + 1
        while (nameEnd < gt && !/[\s/>]/.test(inner[nameEnd]!)) nameEnd++
        rootTag = inner.slice(lt + 1, nameEnd)
        start = lt
        if (isSelfClosing) {
          children.push({ tag: rootTag, raw: inner.slice(start, gt + 1) })
          start = -1
          rootTag = ''
        } else {
          depth = 1
        }
      }
    } else if (isClosing) {
      depth -= 1
      if (depth === 0 && start !== -1) {
        children.push({ tag: rootTag, raw: inner.slice(start, gt + 1) })
        start = -1
        rootTag = ''
      }
    } else if (!isSelfClosing) {
      depth += 1
    }

    i = gt + 1
  }

  return children
}

function countVisibleText(blockXml: string): number {
  let count = 0
  const textRe = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g
  let match: RegExpExecArray | null
  while ((match = textRe.exec(blockXml)) !== null) {
    count += match[1]?.trim().length ?? 0
  }
  return count
}

function hasExplicitPageBreakBefore(blockXml: string): boolean {
  const match = blockXml.match(/<w:pageBreakBefore(?:\s+w:val=["']([^"']+)["'])?\s*\/>/)
  if (!match) return false
  const val = match[1]?.toLowerCase()
  return val !== '0' && val !== 'false' && val !== 'off'
}

function extractInlineSectPr(paragraphXml: string): { cleaned: string; sectPr: string } | null {
  const pPrStart = paragraphXml.indexOf('<w:pPr')
  if (pPrStart === -1) return null
  const pPrEnd = paragraphXml.indexOf('</w:pPr>', pPrStart)
  if (pPrEnd === -1) return null
  const sectStart = paragraphXml.indexOf('<w:sectPr', pPrStart)
  if (sectStart === -1 || sectStart > pPrEnd) return null
  const sectEndTag = paragraphXml.indexOf('</w:sectPr>', sectStart)
  if (sectEndTag === -1 || sectEndTag > pPrEnd) {
    // 兼容自闭合 <w:sectPr/>
    const selfEnd = paragraphXml.indexOf('/>', sectStart)
    if (selfEnd === -1 || selfEnd > pPrEnd) return null
    const sectPr = paragraphXml.slice(sectStart, selfEnd + 2)
    const cleaned = paragraphXml.slice(0, sectStart) + paragraphXml.slice(selfEnd + 2)
    return { cleaned, sectPr }
  }
  const sectEnd = sectEndTag + '</w:sectPr>'.length
  const sectPr = paragraphXml.slice(sectStart, sectEnd)
  const cleaned = paragraphXml.slice(0, sectStart) + paragraphXml.slice(sectEnd)
  return { cleaned, sectPr }
}

function normalizeWordTarget(target: string): string {
  const cleaned = target.replace(/\\/g, '/').replace(/^\/+/, '')
  if (cleaned.startsWith('word/')) return cleaned
  if (cleaned.startsWith('../')) return cleaned.replace(/^\.\.\//, '')
  return `word/${cleaned}`
}

function collectRelIds(xml: string, out: Set<string>): void {
  const re = /\b(?:r:embed|r:id|r:link|r:blip|o:relid)=["']([^"']+)["']/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    if (m[1]) out.add(m[1])
  }
}

/**
 * 为首页卡片缩略图裁剪出“仅含首页内容 + 首页引用媒体 + 完整样式与节属性”的轻量 DOCX。
 * - 只影响首页预览，不修改用户上传的原文件。
 * - 若文档较小或 XML 结构异常，直接原样返回原始字节。
 */
export function sliceDocxFirstPage(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength <= FIRST_PAGE_SLICE_THRESHOLD_BYTES) return bytes

  try {
    const entries = unzipSync(bytes)
    const docEntry = entries['word/document.xml']
    if (!docEntry) return bytes

    const docXml = strFromU8(docEntry)
    const bodyOpenMatch = docXml.match(/<w:body(?:\s[^>]*)?>/)
    if (!bodyOpenMatch || bodyOpenMatch.index === undefined) return bytes
    const bodyContentStart = bodyOpenMatch.index + bodyOpenMatch[0].length
    const bodyCloseIdx = docXml.lastIndexOf('</w:body>')
    if (bodyCloseIdx === -1 || bodyCloseIdx <= bodyContentStart) return bytes

    const bodyInner = docXml.slice(bodyContentStart, bodyCloseIdx)
    const children = scanTopLevelElements(bodyInner)
    if (children.length === 0) return bytes

    let trailingSectPr = ''
    let contentEnd = children.length
    if (children[children.length - 1]?.tag === 'w:sectPr') {
      trailingSectPr = children[children.length - 1]!.raw
      contentEnd = children.length - 1
    }

    const kept: string[] = []
    let firstSectionPr = ''
    let visibleChars = 0

    for (let idx = 0; idx < contentEnd; idx++) {
      const child = children[idx]!

      // 已有可见内容且下一段显式强制分页，直接截止在上一块
      if (kept.length > 0 && visibleChars > 0 && child.tag === 'w:p' && hasExplicitPageBreakBefore(child.raw)) {
        break
      }

      // 段落内分节符（封面/首页常见）：保留该段并把它的 sectPr 提升为 body 末尾 sectPr
      if (child.tag === 'w:p') {
        const inlineSect = extractInlineSectPr(child.raw)
        if (inlineSect) {
          kept.push(inlineSect.cleaned)
          firstSectionPr = inlineSect.sectPr
          break
        }
      }

      kept.push(child.raw)
      visibleChars += countVisibleText(child.raw)

      // 遇到显式分页符或 Word 记录的首页分页点，保留当前块后即停止
      if (/<w:br\b[^>]*w:type=["']page["']/.test(child.raw)) {
        break
      }
      if (visibleChars > 0 && /<w:lastRenderedPageBreak\b/.test(child.raw)) {
        break
      }
      if (kept.length >= MAX_BODY_BLOCKS || visibleChars >= MAX_VISIBLE_CHARS) {
        break
      }
    }

    // 若根本没有裁剪掉多少块，且没有大量媒体，直接返回
    const trimmedDocXml =
      docXml.slice(0, bodyContentStart) +
      kept.join('') +
      (firstSectionPr || trailingSectPr) +
      docXml.slice(bodyCloseIdx)

    // 收集裁剪后 document.xml 中仍被引用的关系 ID
    const referencedDocRelIds = new Set<string>()
    collectRelIds(trimmedDocXml, referencedDocRelIds)

    // 收集其他辅助 XML（页眉、页脚、样式、编号、脚注等）引用的媒体，避免遗漏页眉徽标
    const keptTargets = new Set<string>()
    for (const [name, data] of Object.entries(entries)) {
      if (!name.startsWith('word/_rels/') || !name.endsWith('.rels')) continue
      if (name === 'word/_rels/document.xml.rels') continue
      const relXml = strFromU8(data)
      const relRe = /<Relationship\b[^>]*Target=["']([^"']+)["'][^>]*\/?>/g
      let rm: RegExpExecArray | null
      while ((rm = relRe.exec(relXml)) !== null) {
        if (rm[1]) keptTargets.add(normalizeWordTarget(rm[1]))
      }
    }

    // 过滤 word/_rels/document.xml.rels，记录首页仍需的媒体文件，并剔除已丢弃的媒体关系
    const nextEntries: Record<string, Uint8Array> = {}
    const docRelsRaw = entries['word/_rels/document.xml.rels']
    let nextDocRelsBytes: Uint8Array | null = null

    if (docRelsRaw) {
      const docRelsXml = strFromU8(docRelsRaw)
      const filteredDocRels = docRelsXml.replace(/<Relationship\b[^>]*\/?>/g, (tag) => {
        const idMatch = tag.match(/\bId=["']([^"']+)["']/)
        const targetMatch = tag.match(/\bTarget=["']([^"']+)["']/)
        if (!targetMatch?.[1]) return tag
        const normalized = normalizeWordTarget(targetMatch[1])
        const isHeavyAsset =
          normalized.startsWith('word/media/') ||
          normalized.startsWith('word/embeddings/') ||
          normalized.startsWith('word/charts/')
        if (!isHeavyAsset) {
          keptTargets.add(normalized)
          return tag
        }
        if (idMatch?.[1] && referencedDocRelIds.has(idMatch[1])) {
          keptTargets.add(normalized)
          return tag
        }
        return ''
      })
      nextDocRelsBytes = strToU8(filteredDocRels)
    }

    for (const [name, data] of Object.entries(entries)) {
      if (name === 'word/document.xml') {
        nextEntries[name] = strToU8(trimmedDocXml)
        continue
      }
      if (name === 'word/_rels/document.xml.rels' && nextDocRelsBytes) {
        nextEntries[name] = nextDocRelsBytes
        continue
      }
      const isHeavyAsset =
        name.startsWith('word/media/') ||
        name.startsWith('word/embeddings/') ||
        name.startsWith('word/charts/')
      if (isHeavyAsset && !keptTargets.has(name)) {
        continue
      }
      nextEntries[name] = data
    }

    // level: 0 不做二次压缩，极快打包且主线程零解压 CPU 开销
    return zipSync(nextEntries, { level: 0 })
  } catch {
    return bytes
  }
}
