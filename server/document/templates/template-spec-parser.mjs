import { matchSpecScope } from './template-spec-source.mjs'

const sizes = { 初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18, 三号: 16, 小三: 15,
  四号: 14, 小四: 12, 五号: 10.5, 小五: 9, 六号: 7.5, 小六: 6.5, 七号: 5.5, 八号: 5 }
const sizeNames = /小[初一二三四五六]|[初一二三四五六七八]号/u
export const fontSizeLiteral = new RegExp(String.raw`(?:\d{1,3}(?:\.5)?\s*(?:磅|pt)|${sizeNames.source})`, 'iu')

export function parseFontSizeLiteral(text) {
  return sizes[text] ?? Number(text.replace(/\s*(?:磅|pt)$/iu,''))
}
const chineseFonts = /方正小标宋简体|仿宋[_ -]?GB2312|楷体[_ -]?GB2312|思源宋体|思源黑体|华文中宋|华文宋体|华文仿宋|华文楷体|微软雅黑|新宋体|宋体|黑体|仿宋|楷体|等线|苹方|微软正黑体/iu
const latinFonts = /Times New Roman|Arial|Calibri|Georgia|Cambria|Helvetica|Verdana|Consolas|Courier New|Aptos/iu
const units = { 磅: 1, pt: 1, 厘米: 72 / 2.54, cm: 72 / 2.54, 毫米: 72 / 25.4, mm: 72 / 25.4, 英寸: 72, in: 72 }
const distance = '(\\d+(?:\\.\\d+)?)\\s*(厘米|毫米|英寸|磅|cm|mm|pt|in)'
const lengthPattern = prefix => new RegExp(prefix + distance, 'iu')
const twips = ([, value, unit]) => Math.round(Number(value) * units[unit.toLowerCase()] * 20)
const toPoints = match => twips(match) / 20
const assign = '[\\s:]*(?:使用|采用|设为|为)?\\s*'
const levels = { 一: 1, 二: 2, 三: 3, 四: 4 }
const alignments = { 两端对齐: 'Justified', 居中: 'Centered', 左对齐: 'Left', 居左: 'Left', 靠左: 'Left', 右对齐: 'Right', 居右: 'Right', 靠右: 'Right' }
const paperSizes = { A3: [16838, 23811], A4: [11906, 16838], A5: [8391, 11906] }
const margins = { 上: 'top', 下: 'bottom', 左: 'left', 右: 'right' }
const excluded = /禁止|不得|避免|例如|示例|可选|任选|随意/u
const unsupportedCondition = /^(?:若|如果|当|仅当|假如|视情况)|(?:情况下|符合.+时)|(?:之一|二选一|任选|或者|或采用|或使用)|或\s*(?:宋体|黑体|仿宋|楷体|小[一二三四五六]|\d)|(?:\d|小[一二三四五六])\s*[-~～至到]\s*(?:\d|小[一二三四五六])/u

function textProperties(text, emit) {
  if (excluded.test(text)) return
  if (/(?:不使用|不用|不采用|不是)\s*(?!(?:粗体|斜体))/u.test(text)) return
  const chinese = text.match(chineseFonts)
  const latin = text.match(latinFonts)
  const positive = match => match && !/(?:不使用|不用|不是|不采用)\s*$/u.test(text.slice(0, match.index))
  if (positive(chinese)) emit('font.name', chinese[0].replace(/[_ -]?GB2312$/iu, '_GB2312'))
  const latinLabel = /(?:西文|英文|数字)(?:字体)?[^;，,]{0,8}$/u
  if (positive(latin)) emit(chinese || latinLabel.test(text.slice(0, latin.index)) ? 'font.latinName' : 'font.name', latin[0])
  const quotedFont = text.match(/字体\s*(?:为|采用|使用|:)?\s*["“「]([^"”」]{1,60})["”」]/u)
  if (quotedFont && !chinese && !latin) emit('font.name', quotedFont[1])

  const namedSize = text.match(sizeNames)
  const explicitSize = text.match(/字号\s*(?:为|设为|:)?\s*(\d+(?:\.\d+)?)\s*(?:磅|pt)?$/iu)
  const bareSize = text.match(/^\s*(\d+(?:\.\d+)?)\s*(?:磅|pt)$/iu)
  const fontSize = positive(chinese || latin) && !/行距|缩进|段[前后]/u.test(text) &&
    (text.match(/(\d+(?:\.\d+)?)\s*(?:磅|pt)(?=\s*(?:Times New Roman|Arial|Calibri|宋体|黑体|仿宋|楷体))/iu) || text.match(/(\d+(?:\.\d+)?)\s*(?:磅|pt)$/iu))
  const size = namedSize ? sizes[namedSize[0]] : Number((explicitSize || bareSize || fontSize)?.[1])
  if (Number.isFinite(size)) emit('font.size', size)

  const alignment = text.match(/两端对齐|居中|左对齐|右对齐|居左|居右|靠左|靠右/u)?.[0]
  if (alignment) emit('paragraph.alignment', alignments[alignment])
  const flags = {
    'font.bold': /不加粗|取消加粗|不使用粗体|常规字重|正常字重|非粗体|加粗|粗体/u,
    'font.italic': /不倾斜|取消斜体|不使用斜体|非斜体|斜体/u,
    'paragraph.keepNext': /取消与下段同页|与下段同页/u,
    'paragraph.keepLines': /允许段中分页|段中不分页|段内不分页/u,
    'paragraph.widowControl': /取消孤行控制|禁用孤行控制|孤行控制/u,
    'paragraph.pageBreakBefore': /取消段前分页|不另起一页|段前分页|另起一页/u,
  }
  for (const [key, pattern] of Object.entries(flags)) {
    const match = text.match(pattern)
    if (match) emit(key, !/^(?:不|取消|禁用|常规|正常|非|允许)/u.test(match[0]))
  }
  const underline = text.match(/(不加|取消|双|单|波浪)?下划线/u)
  if (underline) emit('font.underline', ({ 不加: 'None', 取消: 'None', 双: 'Double', 波浪: 'Wave' })[underline[1]] ?? 'Single')
  const color = text.match(/(?:颜色|字色)\s*(?:为|设为|:)?\s*(#[0-9a-f]{6}|黑色|红色|蓝色|白色)/iu)?.[1]
  if (color) emit('font.color', ({ 黑色: '#000000', 红色: '#FF0000', 蓝色: '#0000FF', 白色: '#FFFFFF' })[color] ?? color.toUpperCase())

  const exact = text.match(lengthPattern('(?:固定(?:值|行距)?|行距(?:\\s*[:=]|\\s*为)?)\\s*'))
  const atLeast = text.match(lengthPattern('(?:最小(?:值|行距)?|不低于|不小于|至少)\\s*'))
  const multiple = text.match(/(\d+(?:\.\d+)?)\s*倍|([单双两])\s*倍/u)
  if (atLeast && /行距|^最小/u.test(text)) emit('paragraph.lineSpacingAtLeast', toPoints(atLeast))
  else if (multiple && /行距|^(?:单|双|两|\d)/u.test(text)) {
    emit('paragraph.lineSpacingMultiple', multiple[1] ? Math.round(Number(multiple[1]) * 240) / 240 : multiple[2] === '单' ? 1 : 2)
  } else if (exact) emit('paragraph.lineSpacing', toPoints(exact))

  for (const [property, label] of [['spaceBefore', '段前'], ['spaceAfter', '段后'], ['leftIndent', '左缩进'], ['rightIndent', '右缩进']]) {
    const match = text.match(lengthPattern(label + '(?:间距|距)?' + assign))
    if (match) emit('paragraph.' + property, toPoints(match))
  }
  const chars = text.match(/(?:首行缩进|悬挂缩进)\s*(?:为|:)?\s*(\d+(?:\.\d+)?|[一二两三四])\s*(?:个)?(?:汉字|字符|字)/u)
  const indent = text.match(lengthPattern('(?:首行缩进|悬挂缩进)' + assign))
  if (chars) emit('paragraph.firstLineIndentChars', (levels[chars[1]] ?? (chars[1] === '两' ? 2 : Number(chars[1]))) * (chars[0].startsWith('悬挂') ? -1 : 1))
  else if (indent) emit('paragraph.firstLineIndent', toPoints(indent) * (indent[0].startsWith('悬挂') ? -1 : 1))
  else if (/首行(?:不缩进|缩进\s*(?:为|:)?\s*0(?:$|\D))|取消首行缩进|无首行缩进|顶格/u.test(text)) emit('paragraph.firstLineIndent', 0)
}

function structureProperties(text, scope, emit) {
  if (excluded.test(text)) return
  const role = scope?.roles[0]
  if (!role || role === 'page') {
    const paper = text.match(/\bA[345]\b/iu)?.[0].toUpperCase()
    const direction = text.match(/横向|纵向/u)?.[0]
    if (paper) emit('page', 'paperSize', paperSizes[paper])
    if (direction) emit('page', 'paperDirection', direction === '横向' ? 'landscape' : 'portrait')
    const edgeRule = new RegExp('([上下左右](?:边距)?(?:[、/\\s及和与]*[上下左右](?:边距)?)*)' + '(?:均|各)?' + assign + distance, 'giu')
    for (const [whole, labels, amount, unit] of text.matchAll(edgeRule)) {
      for (const side of labels.match(/[上下左右]/gu) || []) emit('page', 'margins.' + margins[side], twips([whole, amount, unit]))
    }
    const allMargins = text.match(lengthPattern('(?:页边距|四边)\\s*(?:均|各|统一|一律)?' + assign))
    if (allMargins) for (const side of Object.values(margins)) emit('page', 'margins.' + side, twips(allMargins))
    const gutter = text.match(lengthPattern('装订线' + assign))
    if (gutter) emit('page', 'margins.gutter', twips(gutter))
  }
  if (!role || role === 'furniture') {
    for (const [key, label] of [['headerDistanceTwips', '页眉'], ['footerDistanceTwips', '页脚']]) {
      const match = text.match(lengthPattern(label + '\\s*(?:距|距离|与)\\s*(?:页面)?(?:上|下)?(?:边缘|边界|边距)?' + assign))
      if (match) emit('furniture', key, twips(match))
    }
    if (/首页不同/u.test(text)) emit('furniture', 'titlePage', !/取消首页不同|关闭首页不同/u.test(text))
    if (/奇偶页(?:页眉页脚)?不同/u.test(text)) emit('furniture', 'evenAndOddHeaders', !/取消奇偶页|关闭奇偶页/u.test(text))
  }
  if (!role || role === 'toc') {
    const depth = text.match(/(?:显示|包含|到|至|保留|列出)\s*(?:前|第)?\s*([一二三四1-4])\s*级|^([一二三四1-4])\s*级(?:标题|目录)?$/u)
    const level = depth?.[1] ?? depth?.[2]
    if (level && (role === 'toc' || text.includes('目录'))) emit('toc', 'levels', levels[level] ?? Number(level))
  }
  if ((!role || role === 'numbering') && (role === 'numbering' || /标题.*编号/u.test(text))
    && !/罗马|字母|附录字首|自定义|第.{1,4}[章节]/u.test(text)) {
    if (/1\s*\.\s*1|阿拉伯(?:数字)?(?:多级|分级)|十进制/u.test(text)) emit('numbering', 'scheme', 'decimal')
    if (/中文(?:数字)?(?:多级|分级)?|汉字编号|一[、,，]\s*[（(]一[）)]/u.test(text)) emit('numbering', 'scheme', 'chinese')
  }
  if (!role || role === 'pageNumbers') {
    const alignment = text.match(/居中|居左|居右|左对齐|右对齐|靠左|靠右/u)?.[0]
    if (alignment && (role === 'pageNumbers' || text.includes('页码'))) emit('pageNumbers', 'alignment', alignments[alignment])
  }
  if (!role || role === 'tableLayout') {
    if (/三线表/u.test(text) && !/(?:不使用|不用|不采用|取消)\s*三线表/u.test(text)) emit('tableLayout', 'threeLine', true)
    if (/表格.{0,12}(?:铺满|适应|自适应|通栏)|适应(?:窗口|版心)|撑满版心/u.test(text)) emit('tableLayout', 'fitWidth', true)
  }
}

const structural = new Set(['page', 'furniture', 'toc', 'numbering', 'pageNumbers', 'tableLayout'])

export function parseSpecificationEntry(entry) {
  const text = entry.text.normalize('NFKC').replace(/[\u000b\u000c\u000e]/gu, '\n').replace(/[^\S\r\n]+/gu, ' ').trim()
  const records = []
  let scope = entry.scope
  let skipped = false
  for (const sentence of text.split(/[;。！？\r\n]+/u)) {
    if (unsupportedCondition.test(sentence.trim())) { skipped = true; continue }
    const exception = sentence.match(/^\s*除\s*(.{1,32}?)\s*(?:以外|之外|外)[,、\s]*/u)
    const except = matchSpecScope(exception?.[1] ?? '')?.roles ?? []
    let clauseStart = records.length
    for (let clause of sentence.slice(exception?.[0].length ?? 0).split(/\s*,\s*/u)) {
      clause = clause.trim().replace(/^(?:但|其中|另外)\s*/u, '')
      if (!clause) continue
      const next = matchSpecScope(clause)
      if (next) {
        scope = next
        clause = next.label === '页边距' ? next.label + ' ' + next.rest : next.rest
      }
      if (/^(?:除外|例外)$/u.test(clause) && next) {
        const retained = records.slice(clauseStart).filter(rule => rule.priority !== 0 || !next.roles.includes(rule.role))
        records.splice(clauseStart, records.length - clauseStart, ...retained)
        continue
      }
      if (!clause) continue
      if (unsupportedCondition.test(clause)) { skipped = true; continue }
      const before = records.length
      const record = (role, field, value) => records.push({ role, field, value, priority: scope?.priority ?? 1, entry })
      if (scope?.roles?.length && !structural.has(scope.roles[0])) {
        textProperties(clause, (field, value) => {
          for (const role of scope.roles) if (scope.priority > 0 || !except.includes(role)) record(role, field, value)
        })
      } else if (!/^(?:不要|不使用|不设置|不采用|不用)/u.test(clause)) {
        structureProperties(clause, scope, record)
      }
      if (before === records.length && clause.length > 1) skipped = true
      if (next?.priority === 0) clauseStart = before
    }
  }
  return { records, unresolved: skipped || !records.length }
}
