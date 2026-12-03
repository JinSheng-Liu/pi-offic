import { sectionNodes } from './sections/nodes.mjs'
import {inspectFooters} from './sections/footer-inspection.mjs'
import {isCaptionLabel, isNumberedFigureCaption} from './objects/caption-label.mjs'
import {readOoxmlDocument, paragraphNodes} from './ooxml-reader.mjs'
import { unpack, xml, W, A, M, V, digest } from './package.mjs'
import { paginationKeys } from '../../shared/ooxml-format-properties.mjs'
import { paragraphRole } from './styles/paragraph-role.mjs'
import { captionFieldDetails } from './objects/caption-fields.mjs'
import { inspectTables } from './tables/inspection.mjs'
import { readSectionColumns } from './sections/section-columns.mjs'
import { inspectNotes } from './objects/note-format.mjs'
function layoutDetails(p, defaultTabStop) {
  const effective = p.effectivePPr
  const spacing = effective?.spacing
  const rule = spacing?.lineRule || (spacing?.line != null ? 'auto' : 'unspecified')
  const raw = spacing?.line
  const tabs = value => (value?.tab || []).map(t => ({
    positionTwips: t.pos, alignment: t.val, leader: t.leader || 'none',
  }))
  return {
    lineSpacing: { rule, ...(raw != null ? { rawValue: raw,
      ...(rule === 'auto' ? { multiple: Number(raw) / 240 } : { points: Number(raw) / 20 }) } : {}),
      direct: { line: p.p.pPr?.spacing?.line ?? null, rule: p.p.pPr?.spacing?.lineRule ?? null } },
    tabStops: { direct: tabs(p.p.pPr?.tabs), effective: tabs(effective?.tabs), defaultIntervalTwips: defaultTabStop,
      note: '位置相对段落区域；clear 表示清除制表位。字符宽度、列表及环绕仍影响视觉起点，不能仅据此保证页面效果。' },
  }
}
export function readStructure(bytes) {
  const parts = unpack(bytes)
  const body = readOoxmlDocument(bytes)
  const mainDocument = xml(parts['word/document.xml'])
  const documentBody = mainDocument.getElementsByTagNameNS(W, 'body')[0]
  const settings = parts['word/settings.xml'] ? xml(parts['word/settings.xml']) : undefined
  const tabSetting = settings?.getElementsByTagNameNS(W, 'defaultTabStop')[0]
  const defaultTabStop = tabSetting ? Number(tabSetting.getAttributeNS(W, 'val')) : null
  const sdkParagraphs = body.paragraphs
  const cellIds = new Map()
  const cells = []
  for (const [index, p] of sdkParagraphs.entries()) {
    const cell = p.parentTableCell
    if (!cell) continue
    if (!cellIds.has(cell.tc)) {
      cellIds.set(cell.tc, cells.length)
      cells.push({ index: cells.length, tableIndex: cell.tableIndex, rowIndex: cell.rowIndex, cellIndex: cell.cellIndex,
        nestingLevel: p.tableNestingLevel, isHeader: cell.parentRow.isHeader,
        widthPoints: cell.width, paragraphIndices: [], text: cell.text.slice(0, 500) })
    }
    cells[cellIds.get(cell.tc)].paragraphIndices.push(index)
  }
  const paragraphs = sdkParagraphs.map((p, index) => ({ index, address: `body/${index}`, tableNestingLevel: p.tableNestingLevel,
    text: p.text.slice(0, 1000), textTruncated: p.text.length > 1000, style: p.styleId, styleName:p.styleName,
    role: paragraphRole(p), inlinePictureCount: p.inlinePictures.length, hasLayoutObject: p.hasLayoutObject, hasDisplayEquation: p.hasDisplayEquation,
    ...(p.linkedDirectoryEntry && {linkedDirectoryEntry:true}),
    cell: p.parentTableCell ? { id: cellIds.get(p.parentTableCell.tc), rowIndex: p.parentTableCell.rowIndex, cellIndex: p.parentTableCell.cellIndex } : undefined,
    leadingWhitespace: { tabs: (p.text.match(/^\t+/)?.[0] || '').length, prefix: p.text.match(/^[\t \u3000]+/)?.[0] || '' },
    indentWarning: p.text.startsWith('\t') && (p.firstLineIndent !== 0 || p.firstLineIndentChars || p.leftIndent !== 0)
      ? '前导制表符与段落缩进同时存在，实际首行位置由制表位决定，需检查是否重复缩进；不要批量删除标题或列表的合法缩进' : undefined,
    heading: p.outlineLevel <= 9 ? p.outlineLevel : 0,
    defaultParagraphStyleSize: p.defaultParagraphStyleSize,
    inheritsParagraphStyleSize: p.inheritsParagraphStyleSize,
    styleEmphasis: p.styleEmphasis,
    font: { effectiveFonts:p.runs.length?p.runs.map(r=>r.effectiveFonts):[p.effectiveMarkFonts], paragraphMarkFonts:p.p.pPr?.rPr?.rFonts ? Object.fromEntries(['ascii','hAnsi','eastAsia'].map(key=>[key,p.p.pPr.rPr.rFonts[key]??null])) : null, name: p.font.name, size: p.font.size, bold: p.font.bold, italic: p.font.italic, color:p.font.color, underline:p.font.underline,
      asciiDirect: [...new Set(p.runs.map(run => run.value.rPr?.rFonts?.ascii ?? null))],
      hAnsiDirect: [...new Set(p.runs.map(run => run.value.rPr?.rFonts?.hAnsi ?? null))],
      eastAsiaDirect: [...new Set(p.runs.map(run => run.value.rPr?.rFonts?.eastAsia ?? null))],
      eastAsiaThemes: [...new Set(p.runs.map(run => run.value.rPr?.rFonts?.eastAsiaTheme ?? null))] },
    numbering: p.p?.pPr?.numPr ? { level: p.p.pPr.numPr.ilvl?.val, id: p.p.pPr.numPr.numId?.val } : undefined,
    ...layoutDetails(p, defaultTabStop),
    pagination: Object.fromEntries([...paginationKeys].map(key => [key, p.effectivePPr?.[key] ? ![false,'false',0,'0','off'].includes(p.effectivePPr[key].val) : null])),
    paragraph: p.format }))
  const captionFields = captionFieldDetails(mainDocument)
  const captions = paragraphs.filter(p => p.style === 'Caption' || isCaptionLabel(p.text)).map(p=>({index:p.index,kind:/^\s*图/u.test(p.text)||isNumberedFigureCaption(p.text)?'figure':/^\s*表/u.test(p.text)?'table':'unknown',text:p.text,style:p.style,
    ...(captionFields.length===paragraphs.length?captionFields[p.index]:{numbering:'manual-or-unverified',sequenceIdentifiers:[]}),
    associationVerified:false}))
  const elements = (node, name) => Array.from(node?.getElementsByTagNameNS(W, name) || [])
  const attr = (node, name) => node?.getAttributeNS(W, name) || undefined
  const children = (node, name) => Array.from(node?.childNodes || []).filter(child => child.nodeType === 1 && child.namespaceURI === W && child.localName === name)
  const sectionElements = sectionNodes(documentBody)
  const enabled = element => Boolean(element) && !['0', 'false', 'off'].includes(element.getAttributeNS(W, 'val'))
  const evenAndOddHeaders = enabled(settings?.getElementsByTagNameNS(W, 'evenAndOddHeaders')[0])
  const sections = sectionElements.map((section, index) => {
    const size = children(section, 'pgSz')[0], margins = children(section, 'pgMar')[0]
    const refs = name => children(section, name).map(reference => ({ type: attr(reference, 'type') || '', relationshipId: reference.getAttribute('r:id') || reference.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') }))
    return { index, page: size ? { widthTwips: Number(attr(size, 'w')), heightTwips: Number(attr(size, 'h')), orientation: attr(size, 'orient') || 'portrait' } : undefined,
      margins: margins ? Object.fromEntries(['top','right','bottom','left','header','footer','gutter'].map(key => [key, Number(attr(margins, key) || 0)])) : undefined,
      columns: readSectionColumns(section),
      breakType: attr(children(section, 'type')[0], 'val') || 'nextPage',
      titlePage: enabled(children(section, 'titlePg')[0]), evenAndOddHeaders,
      headers: refs('headerReference'), footers: refs('footerReference') }
  })
  const pageNumbers=inspectFooters(parts,sectionElements)
  // Only publish paragraph ranges when the reader's paragraph order can be mapped
  // to top-level section breaks; a page break is not a section boundary.
  const ordered = paragraphNodes(documentBody)
  let first = 0
  if (ordered.length === paragraphs.length && sectionElements.every(section => section.parentNode === documentBody
    || (section.parentNode.parentNode.parentNode === documentBody && ordered.includes(section.parentNode.parentNode)))) {
    for (const [index, section] of sectionElements.entries()) {
      const last = section.parentNode === documentBody ? ordered.length - 1 : ordered.indexOf(section.parentNode.parentNode)
      if (last < first) continue
      const sample = paragraphs.slice(first, last + 1).filter(p => p.text.trim() && !p.tableNestingLevel).slice(0, 3)
      sections[index].paragraphRange = { first, last, sample: sample.map(p => ({ index: p.index, text: p.text.slice(0, 100) })) }
      first = last + 1
    }
  }
  const blockParagraphs=[]
  const collect=node=>{if(node.namespaceURI===W&&node.localName==='p'){blockParagraphs.push(node);return}for(const child of Array.from(node.childNodes||[]))collect(child)}
  collect(documentBody)
  for(const caption of captions){
    const node=blockParagraphs[caption.index]
    if(!node||node.parentNode!==documentBody)continue
    let neighbor=caption.kind==='figure'?node.previousSibling:node.nextSibling
    while(neighbor&&neighbor.nodeType!==1)neighbor=caption.kind==='figure'?neighbor.previousSibling:neighbor.nextSibling
    caption.associationVerified=caption.kind==='table'?neighbor?.namespaceURI===W&&neighbor.localName==='tbl':caption.kind==='figure'&&neighbor?.namespaceURI===W&&neighbor.localName==='p'&&elements(neighbor,'t').every(t=>!t.textContent.trim())&&neighbor.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing','inline').length===1
  }
  const tables = inspectTables({ mainDocument, documentBody, parts, blockParagraphs, sdkParagraphs })
  const topBlocks = Array.from(documentBody.childNodes).filter(node => node.nodeType === 1 && node.namespaceURI === W)
  const captionTargets = { figures: [], tables: [] }
  let tableIndex = 0, paragraphIndex = 0
  for (const block of topBlocks) {
    if (block.localName === 'tbl') captionTargets.tables.push({index:tableIndex++, text:elements(block, 't').map(t=>t.textContent||'').join('').slice(0,300)})
    if (block.localName === 'p') {
      if (block.getElementsByTagNameNS(W, 'drawing').length) captionTargets.figures.push({index:paragraphIndex,
        text:elements(block, 't').map(t=>t.textContent||'').join('').slice(0,300), floating:block.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing','anchor').length>0})
      paragraphIndex++
    }
  }
  const nestedParagraphs = elements(documentBody, 'p').filter(paragraph => {
    let parent = paragraph.parentNode
    while (parent && parent !== documentBody) { if (parent.namespaceURI === W && parent.localName === 'tbl') return true; parent = parent.parentNode }
    return false
  }).map(paragraph => ({ text: elements(paragraph, 't').map(text => text.textContent || '').join('').slice(0, 500),
    style: children(paragraph, 'pPr').flatMap(pPr => children(pPr, 'pStyle'))[0]?.getAttributeNS(W, 'val') || 'Normal' }))
  const count = (namespace, name, matcher) => Object.keys(parts).filter(path => matcher.test(path)).reduce((sum, path) =>
    sum + Array.from(xml(parts[path]).getElementsByTagNameNS(namespace, name)).length, 0)
  const relationshipIds = name => elements(documentBody, name).length
  const pagePartCount = Object.keys(parts).filter(path => /^word\/(header|footer)\d+\.xml$/.test(path)).length
  const data = { paragraphs, nestedParagraphs, tables, cells, sections, pageNumbers, notes:inspectNotes(parts,mainDocument), partCount: Object.keys(parts).length, hash: digest(bytes),
    elements: { images: Array.from(documentBody.getElementsByTagNameNS(A, 'blip')).length + Array.from(documentBody.getElementsByTagNameNS(V, 'imagedata')).length,
      equations: Array.from(documentBody.getElementsByTagNameNS(M, 'oMath')).length,
      lists: paragraphs.filter(p => p.numbering).length, hyperlinks: elements(documentBody, 'hyperlink').length,
      fields: elements(documentBody, 'fldSimple').length + elements(documentBody, 'instrText').length,
      footnotes: count(W, 'footnote', /^word\/footnotes\.xml$/), endnotes: count(W, 'endnote', /^word\/endnotes\.xml$/),
      headerFooterParts: pagePartCount, headerFooterReferences: relationshipIds('headerReference') + relationshipIds('footerReference') },
    captions, captionTargets, tocs: body.tocs, limitations: ['font.name 是西文字体；eastAsiaDirect/eastAsiaThemes 是各文本运行的中文直接字体/主题引用，null 表示未直接指定，需继承样式或默认值，不能据此推断最终中文字体', '标题仅依据 Word 样式和大纲级别识别，不自动猜测无样式标题', '原生目录结构包括标题及链接。复杂页脚和题注对象需单独核对。'] }
  return { data, sdkParagraphs, mainDocument }
}

export function inspectStructure(bytes) {
  return readStructure(bytes).data
}
