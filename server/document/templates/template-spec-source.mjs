import { layoutTemplateRoles } from './layout-template-roles.mjs'

const roles = {
  body: '正文(?:段落|文字)?',
  heading1: '(?:第?一|1)级标题',
  heading2: '(?:第?二|2)级标题',
  heading3: '(?:第?三|3)级标题',
  heading4: '(?:第?四|4)级标题',
  title: '文档标题|论文题目|文章标题|主标题',
  englishTitle: '英文题目|英文题名|英文标题|Title',
  subtitle: '文档副标题|副标题',
  chineseAbstract: '中文摘要(?:正文|内容)?',
  englishAbstract: '英文摘要(?:正文|内容)?|abstract',
  abstract: '摘要(?:正文|内容)?',
  chineseKeywordLabel: '中文关键词标签',
  englishKeywordLabel: '英文关键词标签',
  chineseKeywords: '中文关键词(?:内容)?',
  englishKeywords: '英文关键词(?:内容)?',
  figureCaption: '图题|图注|插图题注',
  tableCaption: '表题|表注|表格题注',
  tableText: '表格(?:文字|正文|内容)|表内文字',
  references: '参考文献(?:正文|条目)?',
  page: '页面设置|纸张设置|页边距|纸张',
  furniture: '页眉页脚',
  pageNumbers: '页码',
  numbering: '标题(?:自动|多级)?编号',
  toc: '目录',
  tableLayout: '表格版式|表格',
}

const titleRoles = ['heading1', 'heading2', 'heading3']
const generalScope = /^(?:各级|所有|一至三[级級]|一级至三级)标题(?:均|都)?/u
const combinedHeadings = /^([一二三四1-4])(?:级)?\s*[、及和与/]\s*([一二三四1-4])级标题/u
const headingLevels = { 一: 1, 二: 2, 三: 3, 四: 4 }
const directive = /^(?:\s*[:：=、]\s*|\s*(?:均|都)?(?:统一|必须|应当|应|需|须)?\s*(?:采用|设置为|设为|使用|为|用|按)\s*|\s+)/u
const enumerate = /^(?:[（(][一二三四五六七八九十\d]+[）)]|(?:第[一二三四五六七八九十\d]+[章节]|[一二三四五六七八九十]+[、.]|\d+(?:\.\d+)*[.)、．]))\s*/u
const specTitle = /^(?:(?:附件|附录)[A-Z\d一二三四五六七八九十]*\s*[:：、]?\s*)?(?:.{0,30})?(?:排版|撰写|编排|写作|版式|格式)(?:格式)?(?:要求|规范|说明|标准|规定|设置)(?:表|说明)?[:：]?$/u
const example = /^(?:例如|示例|例[:：]|样例|样张|以下为示例|格式示例)/u
const formatCue = /字体|字号|宋体|黑体|仿宋|楷体|等线|雅黑|Times New Roman|Arial|Calibri|Cambria|小?[初一二三四五六七八]号|[一二三四五六七八]号|小[一二三四五六七八]|居中|[左右]对齐|两端对齐|行距|缩进|段[前后]|加粗|字重|斜体|下划线|孤行|分页|同页|页边距|装订线|页[眉脚]|页码|编号|级标题|三线表|纸张|A[345]|宽度|颜色|[0-9]\s*(?:磅|pt)/iu

const stripPrefix = text => text.trim().replace(enumerate, '').trim()

export function matchSpecScope(input) {
  const text = stripPrefix(input.normalize('NFKC'))
  if (/^(?:页[眉脚]\s*(?:距|与)|奇偶页|首页不同)/u.test(text)) {
    return { roles: ['furniture'], rest: text, priority: 1, marked: true }
  }
  const group = generalScope.exec(text)
  if (group) return { roles: titleRoles, rest: text.slice(group[0].length).replace(directive, ''), priority: 0 }
  const combined = combinedHeadings.exec(text)
  if (combined) return {
    roles: [...new Set(combined.slice(1).map(level => 'heading' + (headingLevels[level] ?? level)))],
    rest: text.slice(combined[0].length).replace(directive, ''), priority: 1, marked: true,
  }
  for (const [role, pattern] of Object.entries(roles)) {
    const match = new RegExp('^(?:' + pattern + ')(?!标签|规则|部分|示例)', 'iu').exec(text)
    if (match) {
      const tail = text.slice(match[0].length)
      const rest = tail.replace(directive, '')
      return { roles: [role], rest, priority: 1, marked: rest !== tail, label: match[0] }
    }
  }
}

export function mentionsSpecRole(text, role) {
  return Object.hasOwn(roles, role) && new RegExp('(?:' + roles[role] + ')', 'iu').test(text)
}

const headings = {
  '字体': '字体', '中文字体': '中文字体', '西文字体': '西文字体', '英文字体': '西文字体',
  '字体与字号': '', '字体及字号': '', '字体字号': '', '字体/字号': '', '字号': '字号',
  '字形': '', '字体样式': '', '颜色': '颜色', '对齐': '', '对齐方式': '',
  '行距': '行距', '段前': '段前', '段后': '段后', '段前距': '段前', '段后距': '段后',
  '首行缩进': '首行缩进', '缩进': '首行缩进',
  '格式': '', '排版格式': '', '格式要求': '', '排版要求': '', '设置': '', '规定': '',
}
const scopeHeader = /^(?:排版对象|格式对象|对象|项目|项次|名称|内容|类别|层级|文档组成|组成部分|部分)$/u
const globalCue = /^(?:页边距|纸张|A[345]\s*(?:纸|横向|纵向)|装订线|页眉(?:距|与)|页脚(?:距|与)|奇偶页|首页不同|标题(?:自动|多级)?编号|目录(?:显示|包含|仅|到|设)|页码(?:居中|居左|居右|靠左|靠右)|表格(?:采用|使用|使用三线|自适应|自动调整|设为))/iu
const exceptionStart = /^除.{1,24}外/u
const propertyStart = /^(?:采用|必须|应当|须|加粗|不加粗|不使用|不得|宋体|黑体|楷体|仿宋|字号|字体|首行|缩进|两端对齐|居中|行距|固定|段[前后])/u

// A labelled placeholder is evidence; arbitrary prose followed by parentheses is not.
const typographyAnnotation = /^(?:[\s,、;:]|小?[初一二三四五六七八]号|小[初一二三四五六]|\d+(?:\.\d+)?\s*(?:pt|磅)|Times New Roman|Arial|Calibri|宋体|黑体|仿宋|楷体|微软雅黑|加粗|不加粗|粗体|Bold|斜体|Italic)+$/iu
function annotatedPlaceholder(text) {
  const annotation = /^([^()]+?)\s*[:=]?\s*\(([^()]{1,100})\)\s*[_.。]*$/u.exec(text.normalize('NFKC'))
  if (!annotation || !typographyAnnotation.test(annotation[2]) || !formatCue.test(annotation[2])) return null
  const label = annotation[1].trim()
  const repeated = /^(?:正文\s*){2,}$/u.test(label)
  const scope = matchSpecScope(repeated ? '正文' : label)
  if (!scope?.label || scope.rest) return null
  return { text: annotation[2].replace(/\bBold\b/giu,'加粗').replace(/\bItalic\b/giu,'斜体'), scope, repeated }
}

export function collectTemplateSpecification(inspected) {
  const entries = []
  const excludedParagraphs = new Set()
  const excludedTables = new Set()
  const paragraphs = inspected?.paragraphs ?? []
  const paragraphMap = new Map(paragraphs.map(p => [p.index, p]))
  const tables = new Map()
  for (const cell of inspected?.cells ?? []) {
    const indices = cell.paragraphIndices ?? []
    if (!Number.isInteger(cell.tableIndex) || !indices.length) continue
    if (!tables.has(cell.tableIndex)) tables.set(cell.tableIndex, new Map())
    const rows = tables.get(cell.tableIndex)
    if (!rows.has(cell.rowIndex)) rows.set(cell.rowIndex, new Map())
    const text = indices.map(index => paragraphMap.get(index)?.text?.trim()).filter(Boolean).join('；')
    rows.get(cell.rowIndex).set(cell.cellIndex, { text, indices })
  }

  function add(text, location, scope) {
    entries.push({ id: entries.length + 1, text, location, scope })
  }

  for (const [tableIndex, rows] of tables) {
    let headerIndex, objectColumn, formatColumns
    for (const [rowIndex, row] of [...rows].slice(0, 3)) {
      const columns = [...row].map(([column, cell]) => [column, cell.text.normalize('NFKC').replace(/\s+/gu, '')])
      objectColumn = columns.find(([, label]) => scopeHeader.test(label))?.[0]
      formatColumns = columns.flatMap(([column, label]) => {
        const withUnit = label.match(/^(.+)\((磅|pt|倍|个字符|字符|厘米|毫米|cm|mm)\)$/iu)
        const key = withUnit?.[1] ?? label
        return Object.hasOwn(headings, key) ? [{ column, prefix: headings[key], unit: withUnit?.[2] }] : []
      })
      if (objectColumn !== undefined && formatColumns.length) { headerIndex = rowIndex; break }
    }
    if (headerIndex === undefined) continue
    let looksLikeSpec = false
    for (const [rowIndex, row] of rows) {
      if (rowIndex <= headerIndex) continue
      const name = row.get(objectColumn)?.text
      const scope = name && matchSpecScope(name)
      const chunks = formatColumns.flatMap(({ column, prefix, unit }) => {
        const value = row.get(column)?.text
        const suffix = unit && /^(?:固定|最小|最小值)?\s*\d+(?:\.\d+)?$/u.test(value?.normalize('NFKC') ?? '') ? unit : ''
        return value ? [prefix + value + suffix] : []
      })
      if (!name || !chunks.length || (!scope && !chunks.some(chunk => formatCue.test(chunk)))) continue
      looksLikeSpec = true
      add(chunks.join('；'), '表 ' + (tableIndex + 1) + ' 第 ' + (rowIndex + 1) + ' 行（' + name + '）',
        scope && !scope.rest ? scope : { roles: [], priority: 1 })
    }
    if (!looksLikeSpec) continue
    excludedTables.add(tableIndex)
    for (const row of rows.values()) for (const cell of row.values()) {
      for (const index of cell.indices) excludedParagraphs.add(index)
    }
  }

  let section, subsection
  let sampleRoles
  for (const p of paragraphs) {
    if (p.tableNestingLevel) continue
    let text = stripPrefix(p.text ?? '')
    if (!text) continue
    const location = '第 ' + (p.index + 1) + ' 段'
    const inlineHeading = text.match(/^([^:：]{1,60})[:：]\s*(\S.*)$/su)
    const isSpecification = text.length < 60 && specTitle.test(text)
    const startsSpecification = inlineHeading && specTitle.test(inlineHeading[1].trim())
    if (isSpecification || startsSpecification) {
      section = { level: p.heading || 0 }
      subsection = undefined
      excludedParagraphs.add(p.index)
      if (!startsSpecification) continue
      text = inlineHeading[2]
    }
    if (section && !startsSpecification && p.heading && (!section.level || p.heading <= section.level)) {
      section = undefined
      subsection = undefined
    }
    const annotation = annotatedPlaceholder(text)
    if (annotation) {
      const { scope, repeated } = annotation
      if (scope.roles[0] === 'body') {
        sampleRoles ??= layoutTemplateRoles(inspected, true)
        const role = sampleRoles.get(p.index)
        if (['chineseAbstract','englishAbstract','references'].includes(role)) scope.roles = [role]
        else if (repeated && role !== 'body') scope.roles = []
      }
      // Repeated placeholders are also exemplars of properties not in the annotation.
      if (!repeated || !scope.roles.length) excludedParagraphs.add(p.index)
      add(annotation.text, location, scope)
      continue
    }
    const scope = matchSpecScope(text)
    if (section && scope && !scope.rest) {
      subsection = scope
      excludedParagraphs.add(p.index)
      continue
    }
    if (p.heading) subsection = undefined
    if (example.test(text) || scope && !scope.rest) continue
    const scoped = scope && formatCue.test(scope.rest) && (scope.marked || scope.priority === 0 || propertyStart.test(scope.rest))
    if (!formatCue.test(text) || !(globalCue.test(text) || exceptionStart.test(text) || scoped || section)) continue
    if (!section && /^[「“"'‘]/u.test(text)) continue
    excludedParagraphs.add(p.index)
    add(text, location, subsection)
    if (section && scoped) subsection = scope
  }
  return { entries, excludedParagraphs, excludedTables }
}
