import { legacyTemplateRuleLabels, templateRuleLabels, textRuleIds } from '../../../shared/layout-template-ranges.ts'
import { documentCoverage } from '../front-matter/coverage.ts'
import { signatureParagraphs } from '../front-matter/front-matter-roles.ts'

const manualHeading = /^(?:第[一二三四五六七八九十百零〇\d]+[章节篇]|\d+(?:[.．]\d+){1,3}(?:\s|[、.．]|(?=\p{Script=Han}))|[一二三四五六七八九十百]+[、.．])/u
export const layoutRuleLabel = id => templateRuleLabels[id] || legacyTemplateRuleLabels[id]

const namedStyleRoles = new Map(textRuleIds.map(id => [layoutRuleLabel(id),id]))
namedStyleRoles.set('标题','title')
namedStyleRoles.set('副标题','subtitle')

function namedStyleRole(paragraph) {
  if (!paragraph.style?.startsWith('PiStyle')) return undefined
  const label = paragraph.styleName?.replace(/ · [0-9a-f]{6}$/u, '').split('·').at(-1)?.trim()
  return namedStyleRoles.get(label)
}

export function keywordLabel(text) {
  const match = /^\s*(关[ \t　]*键[ \t　]*[词字]|key[ \t]*words|mots[ -]clés)([ \t　]*[:：])?(?=$|\s)/iu.exec(text)
    || /^\s*(关[ \t　]*键[ \t　]*[词字]|key[ \t]*words|mots[ -]clés)([ \t　]*[:：])/iu.exec(text)
  if (!match) return
  const language = match[1].startsWith('关') ? 'chinese' : /^mots/iu.test(match[1]) ? 'french' : 'english'
  return {language, text:match[1]+(match[2]||''), content:text.slice(match[0].length).trim()}
}

export function keywordRanges(paragraph) {
  if (paragraph.textTruncated || /[\r\n\f\u000b\u000e]/u.test(paragraph.text)) return []
  const label = keywordLabel(paragraph.text)
  if (!label) return []
  return [[`${label.language}KeywordLabel`, label.text],
    ...(label.content && label.language !== 'french' ? [[`${label.language}Keywords`, label.content]] : [])]
}
const chapterTitle = /^(?:第[一二三四五六七八九十百零〇\d]+章(?:\s+|[、.．])\S|(?:1\s*[、.．]?\s*)?(?:绪论|引言)$|Introduction$|Chapter\s+\d+\s+\S)/iu
const labelledTitle = /^(论文题目|论文题名|中文题目|英文题目|英文题名|Title)\s*[:：][ \u3000]*(\S.*)$/iu
const catalogueStyle = /^(?:(?:[一二三四五六七八九\d]级目录|目录\s*\d+)|TOC\s*\d*|Table of Figures)$/iu
const listHeadings = [
  ['figureListHeading', /^(?:插图|插图清单|图目录|ListofFigures|TableofFigures)$/iu, /^(?:图|fig(?:ure)?\.?)\s*\d/iu],
  ['tableListHeading', /^(?:表格|附表清单|表目录|ListofTables)$/iu, /^(?:表|table)\s*\d/iu],
]
// 清单标题常在去格式时失去大纲级别。前置区及其紧随的条目可独立提供定位依据。
export function listHeadingCandidates(data, {toc, chapter}) {
  const front = data.paragraphs.filter(p => p.index > toc && p.index < (chapter ?? Infinity) && p.text.trim())
  return new Map(listHeadings.map(([id, title, entry]) => [id, front.filter((paragraph, position) => {
    const p = paragraph
    if (p.tableNestingLevel || p.role === 'toc' || catalogueStyle.test(p.styleName ?? '') ||
      !title.test(p.text.replace(/\s/gu, ''))) return false
    return chapter !== undefined && (p.role === 'heading' || entry.test(front[position + 1]?.text.trim() ?? ''))
  }).map(p => p.index)]))
}

const abstractHeadingIds = new Map([['abstract', 'chineseAbstractHeading'], ['englishAbstract', 'englishAbstractHeading']])
const researchRecord = /^攻读(?:硕士|博士|学位)(?:学位)?期间(?:的)?(?:科研情况|研究成果|科研成果|发表的论文)$/u
const protectedBack = new Set(['acknowledgments','appendix','researchRecord'])
const backHeadingIds = new Map([['references','referencesHeading'], ['acknowledgments','acknowledgmentsHeading'],
  ['appendix','appendixHeading'], ['researchRecord','researchRecordHeading']])

export function backHeadingCandidates(data, layout = thesisLayout(data)) {
  const paragraphs = new Map(data.paragraphs.map(p => [p.index,p]))
  const candidates = new Map([...backHeadingIds.values()].map(id => [id,[]]))
  for (const [index,region] of layout.markers) {
    const id = backHeadingIds.get(region), p = paragraphs.get(index)
    if (id && p?.role === 'heading' && p.heading === 1 && !p.tableNestingLevel &&
        (layout.toc === undefined || layout.chapter !== undefined && index >= layout.chapter)) {
      candidates.get(id).push(index)
    }
  }
  return candidates
}

export function thesisLayout(data, coverage = documentCoverage(data)) {
  const markers = new Map(coverage.regions.filter(item => item.region !== 'body').flatMap(item => item.headingIndices.map(index => [index, item.region])))
  for (const p of data.paragraphs) if (p.role==='heading' && researchRecord.test(p.text.replace(/\s/gu,''))) markers.set(p.index,'researchRecord')
  const first = name => coverage.regions.find(item=>item.region===name&&item.status==='identified')?.headingIndices[0]
  const toc = first('toc'), cover = first('cover')
  const abstract = Math.min(first('abstract')??Infinity, first('englishAbstract')??Infinity)
  const hasFront = toc !== undefined || cover !== undefined || Number.isFinite(abstract)
  const after = toc ?? (Number.isFinite(abstract)?abstract:cover)
  const chapter = hasFront ? data.paragraphs.find(p=>p.index>after && p.role==='heading' && p.heading===1 && !p.tableNestingLevel &&
    !catalogueStyle.test(p.styleName??'') && !/\t\s*\d+\s*$/u.test(p.text) && chapterTitle.test(p.text.trim()))?.index : undefined
  const coverEnd = Math.min(abstract, toc??Infinity, chapter??Infinity, (data.sections?.[0]?.paragraphRange?.last??Infinity)+1)
  const titles = new Map(), duplicate = new Set()
  // 优先依据明确标签与前置区域边界识别，不凭字号或猜测页码判断。
  if (Number.isFinite(coverEnd) && hasFront) for (const p of data.paragraphs.slice(0,Math.min(coverEnd,100))) {
    if (p.tableNestingLevel || p.inlinePictureCount || p.textTruncated || /[\t\r\n\f\u000b\u000e]/u.test(p.text)) continue
    const m = labelledTitle.exec(p.text.trim())
    if (!m || /^[（(]|^_+$/u.test(m[2])) continue
    const role = /^(?:英文|Title)/iu.test(m[1])?'englishTitle':'title'
    if (titles.has(role)) duplicate.add(role)
    titles.set(role,{index:p.index,text:m[2].trim(),id:role})
  }
  return { markers, toc, cover, chapter, titles:[...titles.values()].filter(title=>!duplicate.has(title.id)) }
}

export function templateTableIndices(data, layout = thesisLayout(data)) {
  const eligible = new Set((data.tables ?? []).filter(table=>!table.equationLayout).map(table=>table.index))
  if (layout.chapter === undefined && layout.toc === undefined) return eligible
  const byTable = Map.groupBy(data.cells ?? [], cell => cell.tableIndex)
  return new Set([...byTable].flatMap(([index,cells]) => {
    const paragraphs = cells.flatMap(cell=>cell.paragraphIndices??[])
    return eligible.has(index) && paragraphs.length && paragraphs.every(i=>i>=layout.chapter) ? [index] : []
  }))
}

const proseWithOutline = p => p.role==='heading' && /^(?:Normal|正文)$/iu.test(p.styleName??'') &&
  /^第[一二三四五六七八九十百零〇\d]+章[^\s、.．]/u.test(p.text.trim()) && /[。！？；]$/u.test(p.text.trim())

function inferBoundedHeadings(paragraphs, roles) {
  const digits = '〇一二三四五六七八九'
  const ordinal = value => {
    const [tens, units] = value.split('十')
    return units === undefined ? digits.indexOf(tens) : (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0)
  }
  const candidates = paragraphs.flatMap(p => {
    const role = roles.get(p.index)
    if ((role !== 'unknown' && !/^heading[1-4]$/u.test(role ?? '')) || p.tableNestingLevel || p.textTruncated || p.text.length > 80) return []
    const marker = /^([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])、[^\t\r\n\f\v]+$/u.exec(p.text.trim())
    return marker ? [{p, role, number:ordinal(marker[1])}] : []
  })
  let left = -1
  for (const [right, next] of candidates.entries()) {
    if (next.role === 'unknown') continue
    const previous = candidates[left]
    if (previous?.role === next.role && previous.p.style === next.p.style && right > left + 1) {
      const between = candidates.slice(left + 1, right)
      // 只补齐被同级标题夹住的连续序号；有重复、缺号或样式不同就不猜。
      if (next.number === previous.number + right - left && between.every(({p,number}, i) =>
        number === previous.number + i + 1 && p.style === previous.p.style)) {
        for (const {p} of between) roles.set(p.index,next.role)
      }
    }
    left = right
  }
}

function inferredDocumentTitle(paragraphs) {
  const front = paragraphs.filter(p => !p.tableNestingLevel && p.text.trim()).slice(0, 7)
  if (front.some(p => p.role === 'title' || ['title','subtitle'].includes(namedStyleRole(p)))) return undefined
  const candidates = front.slice(0, 3).filter((paragraph, position) => {
    const text = paragraph.text.trim()
    const size = paragraph.font?.size
    if (paragraph.role !== 'unclassified-text' || !size || paragraph.hasLayoutObject ||
        front.slice(0, position).some(p => p.role === 'heading' || p.role === 'toc') ||
        text.length > 120 || /[\t\f]/u.test(text) || /[：:。！？；.!?;]$/u.test(text) ||
        manualHeading.test(text) || labelledTitle.test(text)) return false
    const following = front.slice(position + 1, position + 5)
      .filter(p => ['heading', 'unclassified-text', 'list'].includes(p.role) && p.font?.size)
    const ratio = paragraph.paragraph?.alignment === 'Centered' || paragraph.font.bold ? 1.25 : 1.33
    return following.length >= 2 && following.every(p => size >= p.font.size * ratio)
  })
  return candidates.length === 1 ? candidates[0].index : undefined
}

export function layoutTemplateRoles(data, modern, rules) {
  const layout = thesisLayout(data)
  const { markers, toc, chapter } = layout
  const sectionHeadings = new Map()
  if (modern) {
    for (const [region, id] of abstractHeadingIds) {
      const matches = [...markers].filter(([, value]) => value === region)
      if (matches.length === 1) sectionHeadings.set(matches[0][0], id)
    }
    if (toc !== undefined) sectionHeadings.set(toc, 'contentsHeading')
    for (const [id, indices] of [...listHeadingCandidates(data, layout), ...backHeadingCandidates(data, layout)]) {
      if (indices.length === 1) sectionHeadings.set(indices[0], id)
    }
  }
  const coverTitles = new Map(modern ? layout.titles.map(title=>[title.index,title.id]) : [])
  // 直接格式化的总标题可使用普通样式。只在开头有唯一显著字号差异时识别。
  const documentTitle = modern && !markers.size ? inferredDocumentTitle(data.paragraphs) : undefined
  const captions = new Map((data.captions || []).map(caption => [caption.index, caption.kind]))
  const equationTables = new Set((data.tables ?? []).filter(table=>table.equationLayout).map(table=>table.index))
  const equationParagraphs = new Set((data.cells ?? []).filter(cell=>equationTables.has(cell.tableIndex))
    .flatMap(cell=>cell.paragraphIndices ?? []))
  const roles = new Map()
  const signatures = signatureParagraphs(data.paragraphs)
  let region
  let boundedAbstract = false

  for (const [position, paragraph] of data.paragraphs.entries()) {
    const { index, role, heading, text, style, styleName } = paragraph
    if (signatures.has(index)) continue
    if (coverTitles.has(index)) { roles.set(index,coverTitles.get(index)); continue }
    if (index === documentTitle) { roles.set(index, 'title'); continue }
    if (sectionHeadings.has(index)) roles.set(index, sectionHeadings.get(index))
    if (role==='toc' || catalogueStyle.test(styleName??'') || (toc!==undefined && index>=toc && (chapter===undefined || index<chapter))) continue
    if (index===chapter) region = undefined
    if (markers.has(index)) {
      region = markers.get(index)
      if (region === 'abstract' || region === 'englishAbstract') {
        boundedAbstract = data.paragraphs.slice(position + 1).some(p => markers.has(p.index) || p.role === 'heading')
      }
    } else if (role === 'heading' && !(modern && protectedBack.has(region))) region = undefined

    if (region) {
      const contents = !markers.has(index) && ['unclassified-text', 'list'].includes(role) && text.trim()
      if (modern && region === 'references' && contents) roles.set(index, 'references')
      else if (modern && (region === 'abstract' || region === 'englishAbstract') && boundedAbstract && contents) {
        const chinese = region === 'abstract'
        const keyword = keywordLabel(text)?.language === (chinese ? 'chinese' : 'english')
        const abstractRole = chinese ? 'chineseAbstract' : 'englishAbstract'
        if (keyword) roles.set(index, chinese ? 'chineseKeywordLine' : 'englishKeywordLine')
        else roles.set(index, rules && !rules[abstractRole] ? 'abstract' : abstractRole)
      }
      else if (modern && region === 'cover' && role === 'title') roles.set(index, /^subtitle$/i.test(style) ? 'subtitle' : 'title')
      continue
    }
    if (modern && chapter!==undefined && index<chapter && role!=='title') continue
    if (modern && chapter!==undefined && proseWithOutline(paragraph)) continue
    if (role === 'title') roles.set(index, /^subtitle$/i.test(style) ? 'subtitle' : 'title')
    if (role === 'heading') roles.set(index, `heading${heading}`)
    if (role === 'table' && text.trim() && !equationParagraphs.has(index)) roles.set(index, 'tableText')
    if (role === 'caption') {
      if (!modern) roles.set(index, 'caption')
      else if (captions.get(index) === 'figure') roles.set(index, 'figureCaption')
      else if (captions.get(index) === 'table') roles.set(index, 'tableCaption')
    }
    if (role === 'unclassified-text') {
      const styledRole = modern && namedStyleRole(paragraph)
      const candidate = text.trim()
      roles.set(index, styledRole || (manualHeading.test(candidate) && !/[。！？；!?;]$/u.test(candidate) ? 'unknown' : 'body'))
    }
  }
  if (modern) inferBoundedHeadings(data.paragraphs, roles)
  return roles
}
