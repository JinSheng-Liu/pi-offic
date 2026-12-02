import { paginationKeys, lineSpacingKeys } from '../../shared/ooxml-format-properties.mjs'
export { paginationKeys, lineSpacingKeys } from '../../shared/ooxml-format-properties.mjs'
import { problem } from './package.mjs'
import { validateNumberingGroups } from './directory/native-numbering.mjs'
import { validateFurniture } from './sections/header-footer.mjs'
import { validateSectionPageNumbers } from './sections/section-page-numbers.mjs'
import { validateTableAppearance } from './tables/native-table-borders.mjs'
import { validateColumns } from './sections/section-columns.mjs'
import { validateSectionSplit } from './sections/section-split.mjs'
import { noteKinds, noteFontKeys, noteParagraphKeys, noteIdPattern, noteTextLimit } from './objects/note-format.mjs'
const fontKeys = new Set(['name', 'latinName', 'size', 'bold', 'italic', 'color', 'underline', 'strikeThrough', 'doubleStrikeThrough', 'subscript', 'superscript'])
const paragraphKeys = new Set([...paginationKeys, ...lineSpacingKeys, 'alignment', 'leftIndent', 'rightIndent', 'firstLineIndent', 'firstLineIndentChars', 'spaceBefore', 'spaceAfter', 'leadingTabPosition', 'tocPageTabPosition', 'outlineLevel'])
const marginKeys = new Set(['top', 'right', 'bottom', 'left', 'gutter'])

export function validatePage(page) {
  if (!page || typeof page !== 'object' || Object.keys(page).some(key => !['widthTwips', 'heightTwips', 'orientation'].includes(key))) throw problem('页面设置字段无效')
  for (const key of ['widthTwips', 'heightTwips']) if (page[key] !== undefined && (!Number.isInteger(page[key]) || page[key] < 1000 || page[key] > 31680)) throw problem('页面宽高必须为 1000–31680 twips 的整数')
  if (page.orientation !== undefined && !['portrait', 'landscape'].includes(page.orientation)) throw problem('页面方向必须为 portrait 或 landscape')
  if (!Object.keys(page).length) throw problem('没有页面设置属性')
}

export function validateMargins(margins) {
  if (!margins || typeof margins !== 'object' || !Object.keys(margins).length || Object.keys(margins).some(key => !marginKeys.has(key))) throw problem('页边距字段无效')
  for (const [key, value] of Object.entries(margins)) if (!Number.isInteger(value) || value < 0 || value > 31680) throw problem(`页边距 ${key} 必须为 0–31680 twips 的整数`)
}

export function validateOperations(operations) {
  if (!Array.isArray(operations) || !operations.length || operations.length > 30) throw problem('需要 1–30 项格式操作')
  for (const op of operations) {
    if (op?.scope === 'sectionPageNumbers') {
      validateOperationSectionPageNumbers(op, operations)
      continue
    }
    if (op?.scope === 'headerFooter') {
      validateOperationHeaderFooter(op, operations)
      continue
    }
    if (op?.scope === 'nativeNumbering') {
      validateOperationNativeNumbering(op, operations)
      continue
    }
    if (op?.scope==='tableAppearance') {
      validateOperationTableAppearance(op, operations)
      continue
    }
    if (op?.scope==='splitSection') {
      validateOperationSplitSection(op, operations)
      continue
    }
    if(op?.scope==='notes') {
      validateOperationNotes(op, operations)
      continue
    }
    if(op?.scope==='floatingObjects' && ['rightSquare','resizeToWidth','topBottom'].includes(op.objectLayout)) {
      validateOperationFloatingObjectsSize(op, operations)
      continue
    }
    if (!op || typeof op !== 'object' || Object.keys(op).some(k => !['scope','indices','heading','font','paragraph','style','styleName','sectionIndices','page','margins','columns','text','occurrence','tableIndex','rowIndices','cellTargets','table','objectIndices','objectLayout','alignment','cover','columnRatios','format','prefix','suffix','preserveInlineEmphasis','threeLine'].includes(k))) throw problem('未知格式操作字段')
    if (op.threeLine!==undefined && (op.scope!=='tabularText'||op.threeLine!==true)) throw problem('三线表选项仅用于 Tab 转表格')
    if (!['tocEntries','tabularText','characterStyle','namedStyle','all','body','tableText','inlinePictures','headings','indices','sections','text','tableRows','tableCells','floatingObjects','tocTitle','footerPageNumber','fitTableWidth','ensurePageNumbers','convertCaptions','coverLayout','renumberHeadings','numberEquations'].includes(op.scope)) throw problem('无效操作范围')
    if(op.columnRatios!==undefined&&op.scope!=='fitTableWidth')throw problem('列宽比例仅用于表格版心适配')
    if (op.scope !== 'numberEquations' && ['format', 'prefix', 'suffix'].some(key => Object.hasOwn(op, key))) throw problem('编号格式参数仅用于公式编号')
    if (op.preserveInlineEmphasis !== undefined && (op.scope !== 'namedStyle' || op.preserveInlineEmphasis !== true
      || (op.font?.bold === undefined && op.font?.italic === undefined))) throw problem('保留段内强调仅用于命名样式的加粗或斜体')
    if(op.scope==='tocEntries') {
      validateOperationTocEntries(op, operations)
      continue
    }
    if(op.scope==='tabularText') {
      validateOperationTabularText(op, operations)
      continue
    }
    if(op.scope==='characterStyle') {
      validateOperationCharacterStyle(op)
      continue
    }
    if(op.scope==='namedStyle') {
      validateOperationNamedStyle(op, operations)
      continue
    }
    if(op.styleName!==undefined)throw problem('styleName仅用于namedStyle')
    if(op.scope==='ensurePageNumbers') {
      validateOperationEnsurePageNumbers(op, operations)
      continue
    }
    if(op.scope==='fitTableWidth') {
      validateOperationFitTableWidth(op, operations)
      continue
    }
    if(op.scope==='coverLayout') {
      validateOperationCoverLayout(op, operations)
      continue
    }
    if(op.cover!==undefined)throw problem('cover仅用于coverLayout')
    if(op.scope==='convertCaptions') {
      validateOperationConvertCaptions(op, operations)
      continue
    }
    if (op.scope === 'renumberHeadings') {
      throw problem('手工文本编号重排已停用；请使用 apply_native_numbering 创建原生列表')
    }
    if (op.scope === 'numberEquations') {
      validateOperationNumberEquations(op, operations)
      continue
    }
    if(op.scope==='footerPageNumber') {
      validateOperationFooterPageNumber(op, operations)
      continue
    }
    if(op.alignment!==undefined)throw problem('alignment仅用于页脚页码，段落请使用paragraph.alignment')
    if (op.scope==='tocTitle') {
      validateOperationTocTitle(op, operations)
      continue
    }
    if (op.scope==='floatingObjects') {
      validateOperationFloatingObjects(op, operations)
      continue
    }
    if (op.objectIndices!==undefined||op.objectLayout!==undefined) throw problem('对象字段只能用于 floatingObjects')
    if (['tableRows','tableCells'].includes(op.scope)) {
      const allowed = new Set(['scope','tableIndex',op.scope==='tableRows'?'rowIndices':'cellTargets','table'])
      if (Object.keys(op).some(key=>!allowed.has(key))) throw problem('表格操作包含不适用的字段')
      if (!Number.isInteger(op.tableIndex)||op.tableIndex<0) throw problem('表格索引无效')
      if (op.scope==='tableRows') {
        if (!Array.isArray(op.rowIndices)||!op.rowIndices.length||op.rowIndices.length>100||op.rowIndices.some(i=>!Number.isInteger(i)||i<0)||new Set(op.rowIndices).size!==op.rowIndices.length||!op.table||Object.keys(op.table).some(k=>!['repeatHeader','cantSplit','autoHeight'].includes(k))||!Object.keys(op.table).length||Object.values(op.table).some(v=>typeof v!=='boolean')) throw problem('表格行操作需提供不重复的有效行索引及布尔型重复表头、禁止跨页或自动行高属性')
      } else if (!Array.isArray(op.cellTargets)||!op.cellTargets.length||op.cellTargets.length>100||op.cellTargets.some(c=>!c||typeof c!=='object'||Object.keys(c).some(k=>!['rowIndex','cellIndex'].includes(k))||!Number.isInteger(c.rowIndex)||c.rowIndex<0||!Number.isInteger(c.cellIndex)||c.cellIndex<0)||!op.table||Object.keys(op.table).some(k=>k!=='verticalAlignment')||!['Top','Center','Bottom'].includes(op.table.verticalAlignment)) throw problem('单元格操作需提供有效物理行列索引及垂直对齐方式')
      continue
    }
    if (['tableIndex','rowIndices','cellTargets','table'].some(key=>Object.hasOwn(op,key))) throw problem('表格字段只能用于 tableRows 或 tableCells 范围')
    if (op.indices !== undefined && !['indices','text'].includes(op.scope)) throw problem('indices 只能用于 indices 或 text 范围，不能与全文或其他范围混用')
    if (['indices','text'].includes(op.scope) && (!Array.isArray(op.indices) || !op.indices.length || op.indices.some(i => !Number.isInteger(i) || i < 0))) throw problem('段落索引无效')
    if (op.scope === 'sections' && (!Array.isArray(op.sectionIndices) || !op.sectionIndices.length || (!op.page && !op.margins && !op.columns))) throw problem('分节操作必须提供 sectionIndices，并设置 page、margins 或 columns')
    if (op.scope === 'sections' && (op.font || op.paragraph || op.style)) throw problem('分节操作只接受 page、margins 和 columns；请将 font、paragraph、style 格式拆成独立的段落操作')
    if (Object.hasOwn(op,'columns')) {
      if (op.scope!=='sections') throw problem('分栏仅用于现有分节')
      validateColumns(op.columns)
    }
    if (op.scope === 'text' && (op.indices.length !== 1 || typeof op.text !== 'string' || !op.text.length || op.text.length > 1000 || op.paragraph || op.style || !Object.keys(op.font || {}).length)) throw problem('文字范围需要一个段落索引、准确原文和字体属性')
    if (op.scope !== 'text' && (op.text !== undefined || op.occurrence !== undefined)) throw problem('文字定位字段只能用于 text 范围')
    if (op.occurrence !== undefined && (!Number.isInteger(op.occurrence) || op.occurrence < 0)) throw problem('出现序号必须为非负整数')
    if (op.heading !== undefined && (!Number.isInteger(op.heading) || op.heading < 1 || op.heading > 9 || op.scope !== 'headings')) throw problem('标题层级必须为 1–9')
    if (op.style !== undefined && !/^(Normal|Title|Subtitle|Heading[1-9])$/.test(op.style)) throw problem('仅支持原生正文与标题样式')
    if (op.scope !== 'sections' && (!op.style && !Object.keys(op.font || {}).length && !Object.keys(op.paragraph || {}).length || op.sectionIndices || op.page || op.margins)) throw problem('段落操作格式属性无效')
    if (op.scope === 'sections') {
      if (op.page) validatePage(op.page)
      if (op.margins) validateMargins(op.margins)
    }
    if (lineSpacingKeys.filter(key => op.paragraph?.[key] !== undefined).length > 1) throw problem('固定值、最小值和多倍行距不能同时设置')
    if (op.paragraph?.firstLineIndent !== undefined && op.paragraph.firstLineIndentChars !== undefined) throw problem('首行缩进只能使用磅值或字符数')
    if (op.paragraph?.tocPageTabPosition !== undefined && (op.scope !== 'indices' || op.paragraph.leadingTabPosition !== undefined || op.style)) throw problem('目录页码制表位只能用于明确索引，不能与样式或前导Tab混用')
    if (op.paragraph?.leadingTabPosition !== undefined && (op.scope !== 'indices' || op.paragraph.firstLineIndent !== undefined || op.paragraph.firstLineIndentChars !== undefined || op.paragraph.leftIndent !== undefined || op.style)) throw problem('前导Tab定位只能使用明确索引，且不能同时修改缩进或样式')
    if (op.font?.subscript && op.font?.superscript) throw problem('上标和下标不能同时启用')
    validateFontProperties(op)
    validateParagraphProperties(op)
  }
}


function validateOperationSectionPageNumbers(op, operations) {
  if (operations.length !== 1) throw problem('分节页码需独立提交')
  validateSectionPageNumbers(op)
}

function validateOperationHeaderFooter(op, operations) {
  if (operations.length !== 1) throw problem('页眉页脚需独立提交')
  validateFurniture(op)
}

function validateOperationNativeNumbering(op, operations) {
  if (operations.length !== 1 || Object.keys(op).some(k => !['scope', 'groups'].includes(k))) throw problem('原生编号需要独立执行')
  validateNumberingGroups(op.groups)
}

function validateOperationTableAppearance(op, operations) {
  if (operations.length!==1 || Object.keys(op).some(key=>!['scope','tableIndex','appearance'].includes(key)) || !Number.isInteger(op.tableIndex) || op.tableIndex<0) throw problem('表格边框与底纹需独立提交有效表格索引')
  validateTableAppearance(op.appearance)
}

function validateOperationSplitSection(op, operations) {
  if (operations.length!==1) throw problem('新增分节需独立提交，之后重读分节索引')
  validateSectionSplit(op)
}

function validateOperationNotes(op, operations) {
  if(op.noteId!==undefined && (typeof op.noteId!=='string'||!new RegExp(noteIdPattern,'u').test(op.noteId)))throw problem('注释 ID 必须是非负整数的字符串，不能使用显示编号')
  if(op.noteText!==undefined) {
    if(op.noteId!==undefined)throw problem('注释内部 ID 与原文片段不能同时指定')
    if(typeof op.noteText!=='string'||!op.noteText.trim()||op.noteText.length>noteTextLimit||/[\u0000-\u001f]/u.test(op.noteText))throw problem(`注释原文须为不超过 ${noteTextLimit} 字符的非空单行片段`)
  }
  if(operations.length!==1 || !noteKinds.includes(op.kind) || Object.keys(op).some(key=>!['scope','kind','noteId','noteText','font','paragraph'].includes(key)) ||
    [op.font,op.paragraph].some(value=>value!==undefined && (!value || typeof value!=='object' || Array.isArray(value) || !Object.keys(value).length)) ||
    Object.keys(op.font||{}).some(key=>!noteFontKeys.includes(key)) || Object.keys(op.paragraph||{}).some(key=>!noteParagraphKeys.includes(key))) {
    throw problem('请独立指定脚注或尾注，以及支持的字体和段落属性')
  }
  validateOperations([{scope:'indices',indices:[0],font:op.font,paragraph:op.paragraph}])
}

function validateOperationFloatingObjectsSize(op, operations) {
  const resize=op.objectLayout==='resizeToWidth'
  const keys=['scope','objectIndices','objectLayout','expectedName',...(resize?['widthEmu']:[])]
  if(operations.length!==1 || Object.keys(op).some(key=>!keys.includes(key)) ||
    !Array.isArray(op.objectIndices) || op.objectIndices.length!==1 || !Number.isSafeInteger(op.objectIndices[0]) || op.objectIndices[0]<0 ||
    typeof op.expectedName!=='string' || !op.expectedName.trim() || op.expectedName.length>160)throw problem('浮动图片调整必须独立提交单个对象索引和图片原名')
  if(resize && (!Number.isSafeInteger(op.widthEmu) || op.widthEmu<1 || op.widthEmu>2147483647))throw problem('图片宽度必须为正整数 EMU')
}

function validateOperationTocEntries(op, operations) {
  if(operations.length!==1||Object.keys(op).length!==1)throw problem('目录条目整理需独立提交')
}

function validateOperationTabularText(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','indices','threeLine'].includes(k))||!Array.isArray(op.indices)||op.indices.length<2||op.indices.length>100||op.indices.some((v,i)=>!Number.isInteger(v)||v<0||i>0&&v!==op.indices[i-1]+1))throw problem('Tab 转表格需独立提交 2–100 个连续段落索引')
}

function validateOperationCharacterStyle(op) {
  if(Object.keys(op).some(k=>!['scope','indices','text','occurrence','styleName','font'].includes(k))||typeof op.styleName!=='string'||!op.styleName.trim()||op.styleName.length>80||/[\x00-\x1f]/.test(op.styleName))throw problem('字符样式需提供名称、单段索引、准确文字和字体')
  const {styleName,...range}=op
  validateOperations([{...range,scope:'text'}]);
}

function validateOperationNamedStyle(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','indices','styleName','font','paragraph','preserveInlineEmphasis'].includes(k))||typeof op.styleName!=='string'||!op.styleName.trim()||op.styleName.length>80||/[\x00-\x1f]/.test(op.styleName))throw problem('命名样式需独立提交段落索引、名称及格式')
  if(op.paragraph?.leadingTabPosition!==undefined||op.paragraph?.tocPageTabPosition!==undefined)throw problem('命名样式不支持专项制表位')
  validateOperations([{scope:'indices',indices:op.indices,font:op.font,paragraph:op.paragraph}])
}

function validateOperationEnsurePageNumbers(op, operations) {
  if(operations.length!==1||Object.keys(op).length!==1)throw problem('全文页码规范需独立提交且仅指定scope')
}

function validateOperationFitTableWidth(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','tableIndex','columnRatios'].includes(k))||!Number.isInteger(op.tableIndex)||op.tableIndex<0)throw problem('表格版心适配需独立提交tableIndex')
  if(op.columnRatios!==undefined&&(!Array.isArray(op.columnRatios)||op.columnRatios.length<2||op.columnRatios.length>20||op.columnRatios.some(v=>!Number.isFinite(v)||v<=0||v>100)))throw problem('列宽比例必须是2至20个正数且不超过100')
}

function validateOperationCoverLayout(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','indices','cover'].includes(k))||!Array.isArray(op.indices)||op.indices.length<2||op.indices.length>20||op.indices.some(i=>!Number.isInteger(i)||i<0)||new Set(op.indices).size!==op.indices.length||!op.cover||Object.keys(op.cover).some(k=>!['widthPt','labelWidthPt'].includes(k))||!Number.isFinite(op.cover.widthPt)||!Number.isFinite(op.cover.labelWidthPt)||op.cover.widthPt<200||op.cover.widthPt>500||op.cover.labelWidthPt<40||op.cover.labelWidthPt>op.cover.widthPt-100)throw problem('封面重排需独立提交连续段落索引及有效总宽和标签列宽（pt）')
}

function validateOperationConvertCaptions(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','indices'].includes(k))||!Array.isArray(op.indices)||!op.indices.length||op.indices.length>200||op.indices.some(i=>!Number.isInteger(i)||i<0)||new Set(op.indices).size!==op.indices.length)throw problem('题注转换必须独立提交不重复的明确段落索引')
}

function validateOperationNumberEquations(op, operations) {
  if (operations.length !== 1 || Object.keys(op).some(k => !['scope', 'format', 'prefix', 'suffix'].includes(k))) throw problem('公式编号需独立提交')
  if (op.format !== undefined && !['arabic', 'upperRoman', 'lowerRoman', 'upperLetter', 'lowerLetter'].includes(op.format)) throw problem('公式编号格式无效')
  for (const key of ['prefix', 'suffix']) if (op[key] !== undefined && (typeof op[key] !== 'string' || op[key].length > 20 || /[\r\n\u0000-\u001f]/u.test(op[key]))) throw problem('公式编号前后缀无效')
}

function validateOperationFooterPageNumber(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','sectionIndices','font','alignment'].includes(k))||!Array.isArray(op.sectionIndices)||!op.sectionIndices.length||op.sectionIndices.some(i=>!Number.isInteger(i)||i<0)||(!op.font&&!op.alignment)) throw problem('页脚页码格式需单独提交明确分节与字体或对齐')
  if(op.alignment!==undefined&&!['Left','Centered','Right'].includes(op.alignment))throw problem('页码对齐无效')
  if(op.font&&(!Object.keys(op.font).length||Object.keys(op.font).some(k=>!['name','size'].includes(k))||op.font.name!==undefined&&(typeof op.font.name!=='string'||!op.font.name.trim()||op.font.name.length>100)||op.font.size!==undefined&&(!Number.isFinite(op.font.size)||op.font.size<1||op.font.size>200||op.font.size*2!==Math.round(op.font.size*2))))throw problem('页码字体或字号无效，字号须为半磅倍数')
}

function validateOperationTocTitle(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','indices'].includes(k))||!Array.isArray(op.indices)||!op.indices.length||op.indices.some(i=>!Number.isInteger(i)||i<0)||new Set(op.indices).size!==op.indices.length) throw problem('目录标题分离必须单独提交有效且不重复的段落索引')
}

function validateOperationFloatingObjects(op, operations) {
  if(operations.length!==1||Object.keys(op).some(k=>!['scope','objectIndices','objectLayout','alignment','cover','columnRatios'].includes(k))||!Array.isArray(op.objectIndices)||!op.objectIndices.length||op.objectIndices.length>150||op.objectIndices.some(i=>!Number.isInteger(i)||i<0)||new Set(op.objectIndices).size!==op.objectIndices.length||!['inlinePicture','captionInFlow'].includes(op.objectLayout)) throw problem('对象转换必须单独提交，提供不重复的对象索引与明确布局方式')
}

function validateFontProperties(op) {
  for (const [key, value] of Object.entries(op.font || {})) {
    if (!fontKeys.has(key)) throw problem(`不支持字体属性 ${key}`)
    if (['name','latinName'].includes(key) && (typeof value !== 'string' || !value.trim() || value.length > 100)) throw problem('字体名称无效')
    if (key === 'size' && (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 200)) throw problem('字号必须为 1–200 pt')
    if (['bold','italic','strikeThrough','doubleStrikeThrough','subscript','superscript'].includes(key) && typeof value !== 'boolean') throw problem('粗体和斜体必须为布尔值')
    if (key === 'underline' && !['None', 'Single', 'Double', 'Dotted', 'Dash', 'Wave'].includes(value)) throw problem('不支持的下划线类型')
    if (key === 'color' && (typeof value !== 'string' || !/^#?[0-9a-fA-F]{6}$/.test(value))) throw problem('颜色必须为 #RRGGBB')
  }
}

function validateParagraphProperties(op) {
  for (const [key, value] of Object.entries(op.paragraph || {})) {
    if (!paragraphKeys.has(key)) throw problem(`不支持段落属性 ${key}`)
    if (key === 'lineSpacing' && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 720)) throw problem('固定行距必须大于0；单倍行距请使用 lineSpacingMultiple: 1')
    if (key === 'lineSpacingAtLeast' && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 720)) throw problem('最小行距须大于 0 且不超过 720 磅')
    if (key === 'lineSpacingMultiple') { if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10) throw problem('多倍行距必须为1至10倍') }
    else if (paginationKeys.has(key)) { if (typeof value !== 'boolean') throw problem('分页属性必须为布尔值') }
    else if (key === 'outlineLevel') { if (!Number.isInteger(value) || value < 1 || value > 10) throw problem('大纲层级必须为 1–9，或 10（正文）') }
    else if (key === 'firstLineIndentChars') {
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 100 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-8) throw problem('字符缩进须为 −100 至 100 字符，精确到 0.01 字符')
    }
    else if (key === 'alignment') { if (!['Left','Centered','Right','Justified','Center','Justify'].includes(value)) throw problem('无效对齐方式') }
    else if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 720 || (key !== 'firstLineIndent' && value < 0)) throw problem('段落数值必须为有效 pt 值')
  }
}
