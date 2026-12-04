import { digest, unpack, W, xml } from '../package.ts'
import { attr, paragraphNodes, readOoxmlDocument } from '../ooxml-reader.ts'
import { ordinalNumber } from './paragraph-scope.ts'
import { localOperation } from './task-intent.ts'

const ordinal = '[0-9０-９一二两三四五六七八九十百千零〇]+'
const chapterPattern = new RegExp(`^第(${ordinal})章`, 'u')
const ordinalTarget = new RegExp(`^(?:首段(?:通知标题|标题)?|第(${ordinal})段)`, 'u')
const quotedTarget = new RegExp(`^(?:(?:第(${ordinal})章)?正文(?:中(?:的)?)?)?[“「]([^”」\\r\\n]+)[”」](?:(?:所在的?)?(?:这|那)?一?段(?:落)?|整段)?`, 'u')

type Paragraph = ReturnType<typeof readOoxmlDocument>['paragraphs'][number]

function enclosingHeading(paragraphs: Paragraph[], index: number) {
  for (let i = index; i >= 0; i--) {
    const p = paragraphs[i]
    if (!p.generatedToc && !p.linkedDirectoryEntry && !p.tableNestingLevel && p.outlineLevel === 1 && p.text.trim()) return i
  }
  return -1
}
function chapterOf(paragraphs: Paragraph[], nodes: ReturnType<typeof paragraphNodes>, index: number) {
  for (let i = index - 1; i >= 0; i--) {
    const heading = paragraphs[i]
    if (heading.generatedToc || heading.linkedDirectoryEntry || heading.outlineLevel !== 1 || !heading.text.trim()) continue
    const direct = chapterPattern.exec(heading.text.trim())
    if (direct) return ordinalNumber(direct[1])
    const bookmarks = Array.from(nodes[i].getElementsByTagNameNS(W, 'bookmarkStart')).map(node => attr(node, 'name')).filter(Boolean)
    const chapters = new Set<number>()
    for (const [entryIndex, entry] of paragraphs.entries()) {
      if (!entry.generatedToc && !entry.linkedDirectoryEntry) continue
      const match = chapterPattern.exec(entry.text.trim())
      if (match && Array.from(nodes[entryIndex].getElementsByTagNameNS(W, 'hyperlink')).some(node => bookmarks.includes(attr(node, 'anchor')))) {
        chapters.add(ordinalNumber(match[1]))
      }
    }
    return chapters.size === 1 ? [...chapters][0] : undefined
  }
}

export function bindLocalFormatPlan(text: string, bytes: Uint8Array) {
  // Mask quoted text while splitting clauses so punctuation inside a target stays intact.
  const quotes: string[] = []
  const clauses = text.replace(/^\[当前编辑器选区提示：[^\n]*\]\r?\n/u, '')
    .replace(/[“「][^”」\r\n]+[”」]/gu, value => `\u0000${quotes.push(value) - 1}\u0000`)
    .split(/[，,。；;！!？?\n]/u)
    .map(value => value.replace(/\u0000(\d+)\u0000/gu, (_, index) => quotes[Number(index)]).trim())
    .filter(Boolean)
  const { paragraphs } = readOoxmlDocument(bytes)
  const root = xml(unpack(bytes)['word/document.xml'])
  const nodes = paragraphNodes(root.getElementsByTagNameNS(W, 'body')[0])
  let needsAttributes = false
  const keepAbstract = clauses.some(clause => /^(?:请)?保留(?:英文|中文)?摘要原样$/u.test(clause))
  const isAbstract = (index: number) => /^(?:摘要|中文摘要|英文摘要|abstract)$/iu.test(paragraphs[enclosingHeading(paragraphs, index)]?.text.trim() ?? '')
  const pending: number[] = []
  const groups: Array<{ indices: number[]; operation: Record<string, any> }> = []
  const eligible = (index: number) => {
    const p = paragraphs[index]
    return Boolean(p?.text.trim() && !p.generatedToc && !p.linkedDirectoryEntry && !p.tableNestingLevel &&
      !p.hasLayoutObject && !p.hasDisplayEquation && (!keepAbstract || !isAbstract(index)))
  }
  function target(value: string) {
    const ordinalMatch = ordinalTarget.exec(value)
    if (ordinalMatch) {
      const index = ordinalMatch[1] ? ordinalNumber(ordinalMatch[1]) - 1 : 0
      return eligible(index) ? { index, length: ordinalMatch[0].length } : null
    }
    const quoted = quotedTarget.exec(value)
    if (!quoted) return null
    const chapter = quoted[1] ? ordinalNumber(quoted[1]) : undefined
    const matches = paragraphs.flatMap((p, index) => p.text === quoted[2] &&
      (!quoted[0].startsWith('正文') || !isAbstract(index)) &&
      (chapter === undefined || chapterOf(paragraphs, nodes, index) === chapter) ? [index] : [])
    return matches.length === 1 && eligible(matches[0]) ? { index: matches[0], length: quoted[0].length } : null
  }
  for (const clause of clauses) {
    if (/^(?:(?:其余|其他|剩余)[^。]*保持(?:原样|不变)|(?:英文|中文)?摘要中也有[“「][^”」]+[”」]|(?:请)?保留(?:英文|中文)?摘要原样|(?:完成后|最后|随后)?回读核验)$/u.test(clause)) {
      continue
    }
    let rest = clause.replace(/^(?:请\s*)?(?:只|仅)?\s*(?:(?:修改|调整|设置|把|将)\s*)?/u, '')
    let matched = target(rest)
    if (matched) {
      if (needsAttributes) return []
      pending.length = 0
      needsAttributes = true
    }
    while (matched) {
      pending.push(matched.index)
      rest = rest.slice(matched.length).trim()
      const separator = /^(?:以及|和|与|及|、)\s*/u.exec(rest)
      if (!separator) break
      rest = rest.slice(separator[0].length)
      matched = target(rest)
      if (!matched) return []
    }
    const count = new RegExp(`^(?:这|该)(${ordinal})段\\s*`, 'u').exec(rest)
    if (count && ordinalNumber(count[1]) !== new Set(pending).size) return []
    const tail = count ? rest.slice(count[0].length) : rest
    if (!tail && pending.length) continue
    if (!pending.length) return []
    const operation = localOperation({ index: pending[0] }, { tail })
    if (!operation) return []
    const previous = groups.at(-1)
    const indices = [...new Set(pending)]
    if (previous && JSON.stringify(previous.indices) === JSON.stringify(indices)) {
      for (const group of ['font', 'paragraph']) {
        for (const [key, value] of Object.entries(operation[group] ?? {})) {
          if (Object.hasOwn(previous.operation[group] ?? {}, key) && previous.operation[group][key] !== value) return []
          ;(previous.operation[group] ??= {})[key] = value
        }
      }
    } else groups.push({ indices, operation })
    needsAttributes = false
  }
  const indices = groups.flatMap(group => group.indices)
  if (needsAttributes || new Set(indices).size < 2 || new Set(indices).size !== indices.length) return []
  return groups.map(({ indices, operation }, index) => ({
    id: `local-plan-${index + 1}`,
    label: indices.map(i => `第 ${i + 1} 段「${paragraphs[i].text.slice(0, 40)}」`).join('、'),
    targets: indices.map(i => ({ index: i, textHash: digest(Buffer.from(paragraphs[i].text)) })),
    operation: { ...operation, indices },
  }))
}
