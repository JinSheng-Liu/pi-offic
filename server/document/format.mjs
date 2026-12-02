import { formatTocEntries } from './directory/entry-layout.mjs'
import { tabularTextToTable } from './tables/text-conversion.mjs'
import {applyCharacterStyle} from './styles/character-style.mjs'
import {applyNamedStyles} from './styles/named-style.mjs'
import {ensurePageNumbers} from './sections/ensure-page-numbers.mjs'
import { formatSectionPageNumbers } from './sections/section-page-numbers.mjs'
import {fitTableWidth} from './tables/table-width.mjs'
import {layoutCover} from './front-matter/cover-layout.mjs'
import {convertCaptions} from './objects/convert-captions.mjs'
import {readOoxmlDocument} from './ooxml-reader.mjs'
import {formatOoxmlParagraphs} from './ooxml-format.mjs'
import { zipSync } from 'fflate'
import { encodeXml } from './word-parts.mjs'
import { unpack, xml, W, digest, canonical, compareProtected, problem } from './package.mjs'
import { inspectStructure } from './structure-read.mjs'
import { isBodyCandidate } from './styles/paragraph-role.mjs'
import { validateOperations, lineSpacingKeys, paginationKeys } from './rules.mjs'
import { formatFooterPageNumber } from './sections/footer-page-number.mjs'
import { formatHeaderFooter } from './sections/header-footer.mjs'
import { separateTocTitle } from './directory/toc-layout.mjs'
import { flowObjects } from './objects/object-flow.mjs'
import { formatNotes } from './objects/note-format.mjs'
import { formatTables } from './tables/table-layout.mjs'
import { formatTableAppearance } from './tables/native-table-borders.mjs'
import { applySectionOperations } from './sections/ooxml-sections.mjs'
import { columnPropertyMatches } from './sections/section-columns.mjs'
import { splitSection } from './sections/section-split.mjs'
import { numberEquations } from './directory/numbering-operations.mjs'
import { applyNativeNumbering } from './directory/native-numbering.mjs'
import { editableParagraphNodes, formatText, verifyLatinFont } from './styles/text-range-format.mjs'

export { formatTemplateText, rangeSnapshot } from './styles/text-range-format.mjs'

export async function format(bytes, operations, signal) {
  validateOperations(operations)
  if(operations[0].scope==='splitSection')return splitSection(bytes,operations[0],signal)
  if (operations[0].scope==='notes') return formatNotes(bytes,operations[0],signal)
  if(operations[0].scope==='tocEntries')return formatTocEntries(bytes,signal,formatParagraphs)
  if (operations[0].scope === 'tabularText') {
    const operation = operations[0]
    const converted = tabularTextToTable(bytes, operation, signal)
    const data = inspectStructure(converted.bytes)
    const recommendation = data.tables[converted.tableIndex]?.layoutRecommendation
    if (!recommendation && !operation.threeLine) return converted
    let result = converted
    // Structural conversion and its verified layout are committed together.
    for (let start = 0; start < (recommendation?.operations.length ?? 0); start += 30) {
      result = await format(result.bytes, recommendation.operations.slice(start, start + 30), signal)
    }
    if (recommendation?.widthOperation) result = await format(result.bytes, [recommendation.widthOperation], signal)
    if (operation.threeLine) result = await format(result.bytes,[{
      scope:'tableAppearance',tableIndex:converted.tableIndex,appearance:{preset:'threeLine'},
    }],signal)
    const verified = inspectStructure(result.bytes)
    if (recommendation && verified.tables[converted.tableIndex]?.layoutRecommendation?.kind !== recommendation.kind) throw problem('转换后的表格分类验证失败', 422)
    return { ...result, affected: converted.affected, tableIndex: converted.tableIndex,
      validation: { ...result.validation, checks: [...converted.validation.checks, ...result.validation.checks, '表格转换及排版原子提交'],
        limitations: result.validation.limitations } }
  }
  if(operations[0].scope==='namedStyle')return formatTemplateStyles(bytes,operations,signal)
  if(operations[0].scope==='ensurePageNumbers')return ensurePageNumbers(bytes,signal)
  if (operations[0].scope === 'sectionPageNumbers') return formatSectionPageNumbers(bytes, operations[0], signal)
  if(operations[0].scope==='fitTableWidth')return fitTableWidth(bytes,operations[0],signal)
  if(operations[0].scope==='tableAppearance')return formatTableAppearance(bytes,operations[0],signal)
  if(operations[0].scope==='coverLayout')return layoutCover(bytes,operations[0],signal)
  if (operations[0].scope==='convertCaptions') return convertCaptions(bytes,operations[0],signal)
  if (operations[0].scope==='footerPageNumber') return formatFooterPageNumber(bytes,operations[0],signal)
  if (operations[0].scope === 'headerFooter') return formatHeaderFooter(bytes, operations[0], signal)
  if (operations[0].scope==='tocTitle') return separateTocTitle(bytes,operations[0],signal)
  if (operations[0].scope==='floatingObjects') return flowObjects(bytes,operations[0],signal)
  if (operations[0].scope === 'nativeNumbering') return applyNativeNumbering(bytes, operations[0], signal)
  if (operations[0].scope === 'numberEquations') return numberEquations(bytes, operations[0], signal)
  if (!operations.some(op => ['characterStyle','text','tableRows','tableCells'].includes(op.scope))) return formatParagraphs(bytes, operations, signal)
  let result = {bytes, affected:0}, checks = new Set(), limitations = new Set()
  const auditOperations = []
  // 混合批次按请求顺序执行。全部操作成功后，存储层统一提交。
  for (const op of operations) {
    const next = op.scope==='characterStyle' ? await applyCharacterStyle(result.bytes,op,signal,formatText,editableParagraphNodes) : ['tableRows','tableCells'].includes(op.scope) ? formatTables(result.bytes, op, signal) : op.scope === 'text' ? await formatText(result.bytes, op, signal) : await formatParagraphs(result.bytes, [op], signal)
    auditOperations.push(...(next.auditOperations || [op]))
    result = {bytes:next.bytes, affected:result.affected + next.affected}
    next.validation.checks.forEach(c => checks.add(c)); next.validation.limitations.forEach(c => limitations.add(c))
  }
  return {...result, auditOperations, validation:{status:'passed',checks:[...checks],limitations:[...limitations]}}
}

// Only the host's template worker may call this with more than one operation.
export function formatTemplateStyles(bytes,operations,signal) {
  if(!Array.isArray(operations)||!operations.length||operations.length>30||operations.some(op=>op?.scope!=='namedStyle'))throw problem('模板样式批次无效')
  for(const op of operations)validateOperations([op])
  return applyNamedStyles(bytes,operations,signal,formatParagraphs,editableParagraphNodes)
}

function ensureRequestedStyles(bytes, operations) {
  const requested = [...new Set(operations.map(op => op.style).filter(Boolean))]
  if (!requested.length) return bytes
  const parts = unpack(bytes)
  if (!parts['word/styles.xml']) throw problem('缺少样式定义部分，无法安全应用标题样式', 422)
  const document = xml(parts['word/styles.xml'])
  const styles = Array.from(document.getElementsByTagNameNS(W, 'style'))
  const missing = requested.filter(id => !styles.some(s => s.getAttributeNS(W, 'styleId') === id))
  if (!missing.length) return bytes
  const defaultStyle = styles.find(s => s.getAttributeNS(W, 'type') === 'paragraph' && ['1','true','on'].includes(s.getAttributeNS(W, 'default')))?.getAttributeNS(W, 'styleId')
  for (const id of missing) {
    const style = document.createElementNS(W, 'w:style')
    style.setAttributeNS(W, 'w:type', 'paragraph'); style.setAttributeNS(W, 'w:styleId', id)
    const add = (parent, key, value) => { const node = document.createElementNS(W, `w:${key}`); if (value !== undefined) node.setAttributeNS(W, 'w:val', String(value)); parent.appendChild(node); return node }
    add(style, 'name', id.replace(/Heading(\d)/, 'heading $1'))
    if (defaultStyle && defaultStyle !== id) add(style, 'basedOn', defaultStyle)
    if (/^Heading[1-9]$/.test(id)) {
      const pPr = add(style, 'pPr')
      add(pPr, 'keepNext'); add(pPr, 'keepLines'); add(pPr, 'outlineLvl', Number(id.slice(-1))-1)
    }
    document.documentElement.appendChild(style)
  }
  parts['word/styles.xml'] = encodeXml(document)
  return zipSync(parts)
}

async function formatParagraphs(bytes, operations, signal) {
  validateOperations(operations)
  const originalBytes = bytes
  bytes = ensureRequestedStyles(bytes, operations)
  operations = operations.map(op => ({
    ...op,
    ...(op.font ? { font: { ...op.font, ...(op.font.color ? { color: op.font.color.startsWith('#') ? op.font.color : `#${op.font.color}` } : {}) } } : {}),
    ...(op.paragraph ? { paragraph: { ...op.paragraph, ...(op.paragraph.alignment ? { alignment: ({ Center: 'Centered', Justify: 'Justified' })[op.paragraph.alignment] || op.paragraph.alignment } : {}) } } : {}),
  })).map(op => /^Heading[1-9]$/.test(op.style || '')
    ? {...op, paragraph:{outlineLevel:Number(op.style.slice(-1)), ...op.paragraph}} : op)
  unpack(bytes)
  const body = readOoxmlDocument(bytes)
  const text = body.text
  const navigationStyles = new Map()
  const targets = []
  const tabTargets = new Set()
  const originalTabNodes = operations.some(op=>op.paragraph?.tocPageTabPosition!==undefined||op.paragraph?.leadingTabPosition!==undefined) ? editableParagraphNodes(xml(unpack(bytes)['word/document.xml'])) : []
  const sectionOperations = operations.filter(op => op.scope === 'sections')
  for (const op of operations) {
    signal?.throwIfAborted()
    if (op.scope === 'sections') continue
    if (op.indices?.some(i => i >= body.paragraphs.length)) throw problem('段落索引超出范围')
    const indices = body.paragraphs.flatMap((p, i) => (op.scope === 'all' ||
      (op.scope === 'body' && isBodyCandidate(p)) ||
      (op.scope === 'tableText' && p.tableNestingLevel > 0) ||
      (op.scope === 'inlinePictures' && p.inlinePictures.length > 0 && !p.text.trim()) ||
      (op.scope === 'headings' && p.outlineLevel <= 9 && (!op.heading || p.outlineLevel === op.heading)) ||
      (op.scope === 'indices' && op.indices.includes(i))) ? [i] : [])
    if (!indices.length) throw problem('操作未匹配任何段落；请明确标题或段落范围', 422)
    for (const i of indices) {
      const p = body.paragraphs[i]
      if (op.style) {
        p.styleId = op.style
        // Direct body outline levels in imported files override style inheritance.
        if (/^Heading[1-9]$/.test(op.style) && op.paragraph?.outlineLevel === undefined) p.outlineLevel = Number(op.style.slice(-1))
      }
      for (const [key, value] of Object.entries(op.paragraph || {})) {
        if (key === 'tocPageTabPosition') {
          if (!/^[^\t]+\t[0-9IVXLCDMivxlcdm]+\s*$/.test(p.text) || p.tableNestingLevel || p.inlinePictures.length || (p.effectivePPr?.tabs?.tab||[]).some(t=>t.val!=='right'||t.leader!=='dot') || value<=0) throw problem('仅支持单Tab加页码、无制表位或已有右对齐点线制表位的目录条目',422)
          p.p.pPr ||= {}; p.p.pPr.tabs={tab:[{val:'right',leader:'dot',pos:Math.round(value*20)}]};tabTargets.add(i)
        }
        else if (key === 'leadingTabPosition') {
          if (!/^\t[^\t]/.test(p.text) || p.text.slice(1).includes('\t') || p.tableNestingLevel || p.inlinePictures.length || p.p.pPr?.numPr) throw problem('仅支持普通段落的单个前导Tab', 422)
          if (p.effectivePPr?.tabs?.tab?.length || p.leftIndent !== 0 || p.firstLineIndent !== 0 || p.firstLineIndentChars || value <= 0) throw problem('存在制表位或缩进，不能自动覆盖；请先检查', 422)
          p.p.pPr ||= {}; p.p.pPr.tabs = {tab:[{val:'left',pos:Math.round(value*20)}]}; tabTargets.add(i)
        }
        else if (key === 'outlineLevel') p[key] = value
      }
      if (op.paragraph?.outlineLevel <= 9 && !op.style) {
        const base = p.styleId
        const level = op.paragraph.outlineLevel
        const styleId = `PiNav${level}_${digest(new TextEncoder().encode(base)).slice(0, 12)}`
        navigationStyles.set(styleId, { base, level })
        p.styleId = styleId
      }
    }
    targets.push({ indices, op })
  }
  const hasSupplementalWrites = targets.some(({op}) => op.style || ['outlineLevel','leadingTabPosition','tocPageTabPosition'].some(key => op.paragraph?.[key] !== undefined))
  let output = bytes
  if (hasSupplementalWrites) {
    // Apply style assignments, outline levels and tab stops to the selected paragraphs.
    const parts=unpack(output),document=xml(parts['word/document.xml'])
    const nodes=editableParagraphNodes(document)
    for(const {indices,op} of targets)for(const index of indices) {
      const node=nodes[index],p=body.paragraphs[index]
      let pr=Array.from(node.childNodes).find(n=>n.namespaceURI===W&&n.localName==='pPr')
      if(!pr){pr=document.createElementNS(W,'w:pPr');node.insertBefore(pr,node.firstChild)}
      const set=(name,value)=>{
        let el=Array.from(pr.childNodes).find(n=>n.namespaceURI===W&&n.localName===name)
        if(!el){el=document.createElementNS(W,`w:${name}`);pr.appendChild(el)}
        el.setAttributeNS(W,'w:val',String(value));return el
      }
      if(op.style||op.paragraph?.outlineLevel<=9)set('pStyle',p.styleId)
      if(op.paragraph?.outlineLevel!==undefined)set('outlineLvl',p.outlineLevel-1)
      if(op.paragraph?.leadingTabPosition!==undefined||op.paragraph?.tocPageTabPosition!==undefined) {
        for(const old of Array.from(pr.childNodes).filter(n=>n.namespaceURI===W&&n.localName==='tabs'))pr.removeChild(old)
        const tabs=document.createElementNS(W,'w:tabs'),tab=document.createElementNS(W,'w:tab')
        for(const [key,value] of Object.entries(p.p.pPr.tabs.tab[0]))tab.setAttributeNS(W,`w:${key}`,String(value))
        tabs.appendChild(tab);pr.appendChild(tabs)
      }
    }
    parts['word/document.xml'] = encodeXml(document)
    output=zipSync(parts)
  }
  if (targets.length) output = formatOoxmlParagraphs(output, targets, signal)
  if (navigationStyles.size) {
    const parts = unpack(output)
    const styles = xml(parts['word/styles.xml'])
    for (const [id, { base, level }] of navigationStyles) {
      if (Array.from(styles.getElementsByTagNameNS(W, 'style')).some(s => s.getAttributeNS(W, 'styleId') === id)) continue
      const style = styles.createElementNS(W, 'w:style')
      style.setAttributeNS(W, 'w:type', 'paragraph'); style.setAttributeNS(W, 'w:styleId', id)
      const add = (parent, name, value) => { const element = styles.createElementNS(W, `w:${name}`); if (value !== undefined) element.setAttributeNS(W, 'w:val', String(value)); parent.appendChild(element); return element }
      add(style, 'name', `导航标题 ${level}（保留原格式）`)
      add(style, 'basedOn', base)
      add(add(style, 'pPr'), 'outlineLvl', level - 1)
      styles.documentElement.appendChild(style)
    }
    parts['word/styles.xml'] = encodeXml(styles)
    output = zipSync(parts)
  }
  // 比对副本只撤去本次已核对的目标制表位，用于检查其余制表位的保真。
  let comparisonOutput = output
  if (tabTargets.size) {
    const parts = unpack(output), document = xml(parts['word/document.xml'])
    const nodes = editableParagraphNodes(document)
    for (const index of tabTargets) {
      const pPr = Array.from(nodes[index].childNodes).find(n=>n.namespaceURI===W && n.localName==='pPr')
      const tabs = Array.from(pPr?.childNodes || []).filter(n=>n.namespaceURI===W && n.localName==='tabs')
      if (tabs.length !== 1) throw problem('目标制表位结构验证失败',422)
      const originalPr=Array.from(originalTabNodes[index].childNodes).find(n=>n.namespaceURI===W&&n.localName==='pPr')
      const originalTabs=Array.from(originalPr?.childNodes||[]).find(n=>n.namespaceURI===W&&n.localName==='tabs')
      if(originalTabs)pPr.replaceChild(document.importNode(originalTabs,true),tabs[0]);else pPr.removeChild(tabs[0])
    }
    parts['word/document.xml'] = encodeXml(document)
    comparisonOutput = zipSync(parts)
  }
  const validation = compareProtected(originalBytes, comparisonOutput)
  if (targets.length) {
    const selected = new Set(targets.flatMap(target => target.indices))
    const main = snapshot => editableParagraphNodes(xml(unpack(snapshot)['word/document.xml']))
    const before = main(originalBytes), after = main(output)
    if (before.length !== after.length || before.some((node, i) => !selected.has(i) && canonical(node) !== canonical(after[i]))) {
      throw problem('格式批次影响了未选中的段落', 422)
    }
    validation.checks.push('未选中段落属性保持')
  }
  let sectionAffected = 0
  if (sectionOperations.length) {
    const result = applySectionOperations(output, sectionOperations)
    output = result.bytes
    sectionAffected = result.affected
    const verified = inspectStructure(output)
    const expectedSections = new Map()
    for (const op of sectionOperations) for (const index of op.sectionIndices) {
      const previous = expectedSections.get(index) || { page: {}, margins: {}, columns: {} }
      expectedSections.set(index, { page: { ...previous.page, ...op.page }, margins: { ...previous.margins, ...op.margins }, columns: { ...previous.columns, ...op.columns } })
    }
    for (const [index, expected] of expectedSections) {
      for (const kind of ['page', 'margins', 'columns']) for (const [key, value] of Object.entries(expected[kind])) {
        const actual=verified.sections[index]?.[kind]
        if (!(kind==='columns' ? columnPropertyMatches(actual,key,value) : actual?.[key]===value)) throw problem(`分节 ${index + 1} 的 ${key} 重读验证失败`, 422)
      }
    }
    validation.checks.push('目标分节页面属性重读验证')
  }
  signal?.throwIfAborted()
  const result = readOoxmlDocument(output)
  if (result.text !== text || result.paragraphs.length !== body.paragraphs.length) throw problem('正文内容验证失败', 422)
  // Later overlapping operations intentionally win.
  const expected = new Map()
  for (const { indices, op } of targets) for (const i of indices) {
    const prev = expected.get(i) || { font: {}, paragraph: {} }
    if (op.font?.name && !op.font.latinName) delete prev.font.latinName
    if (lineSpacingKeys.some(key => op.paragraph?.[key] !== undefined)) {
      for (const key of lineSpacingKeys) delete prev.paragraph[key]
    }
    const paragraph = { ...prev.paragraph, ...op.paragraph }
    if (op.paragraph?.firstLineIndent !== undefined) delete paragraph.firstLineIndentChars
    if (op.paragraph?.firstLineIndentChars !== undefined) delete paragraph.firstLineIndent
    expected.set(i, { style: op.style ?? prev.style, font: { ...prev.font, ...op.font }, paragraph })
  }
  for (const [i, e] of expected) {
    const p = result.paragraphs[i]
    if (e.font.latinName) verifyLatinFont([...p.runs.map(r => r.value), p.p.pPr], e.font.latinName)
    if (e.style && p.styleId !== e.style) throw problem('标题样式验证失败', 422)
    if (/^Heading[1-9]$/.test(e.style || '') && e.paragraph.outlineLevel === undefined && p.outlineLevel !== Number(e.style.slice(-1))) throw problem('标题大纲层级验证失败', 422)
    if (e.font.name) {
      const holders = [...p.runs.map(run => run.value), p.p.pPr]
      for (const holder of holders) {
        const fonts = holder?.rPr?.rFonts
        if (fonts?.eastAsia !== e.font.name || fonts.eastAsiaTheme) throw problem('中文字体保存验证失败', 422)
      }
    }
    for (const [key, val] of Object.entries(e.font)) {
      const expectedValue = key === 'name' ? e.font.latinName || val : key === 'size' ? Math.round(val * 2) / 2 : val
      if (p.font[key === 'latinName' ? 'name' : key] !== expectedValue) throw problem(`字体属性 ${key} 保存验证失败`, 422)
    }
    for (const [key, val] of Object.entries(e.paragraph)) {
      let actual = p[key], expectedValue = val
      if (['leadingTabPosition', 'tocPageTabPosition'].includes(key)) {
        const tabs = p.p.pPr?.tabs?.tab
        actual = tabs?.length === 1 && tabs[0].val === (key === 'leadingTabPosition' ? 'left' : 'right') ? tabs[0].pos / 20 : undefined
        expectedValue = Math.round(val * 20) / 20
      } else if (lineSpacingKeys.includes(key)) {
        const spacing = p.p.pPr?.spacing
        const rule = { lineSpacing: 'exact', lineSpacingMultiple: 'auto', lineSpacingAtLeast: 'atLeast' }[key]
        const units = key === 'lineSpacingMultiple' ? 240 : 20
        actual = spacing?.lineRule === rule ? spacing.line / units : undefined
        expectedValue = Math.round(val * units) / units
      } else if (paginationKeys.has(key)) {
        actual = p.p.pPr?.[key]?.val
      } else if (['leftIndent','rightIndent','firstLineIndent','spaceBefore','spaceAfter'].includes(key)) {
        expectedValue = Math.round(val * 20) / 20
      }
      if (actual !== expectedValue) throw problem(`段落属性 ${key} 保存验证失败`, 422)
    }
  }
  validation.checks.push('目标格式重读验证', '正文文本一致')
  const auditOperations = [...targets.map(({indices, op}) => ({...op, scope:'indices', indices})), ...sectionOperations]
  return { bytes: output, validation, affected: expected.size + sectionAffected, auditOperations }
}
