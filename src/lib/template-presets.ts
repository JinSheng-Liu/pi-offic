import type { LayoutTemplate, TemplateDraft, TemplateRuleId, TextRuleId, TextTemplateRule } from '../layoutTemplates'
import { templateRuleLabels } from '../layoutTemplates'

export const ZH_FONT_OPTIONS = [
  '宋体',
  '黑体',
  '仿宋',
  '仿宋_GB2312',
  '楷体',
  '微软雅黑',
  '方正小标宋简体',
  '华文中宋',
] as const

export const LATIN_FONT_OPTIONS = [
  'Times New Roman',
  'Arial',
  'Calibri',
  'Georgia',
  'Cambria',
] as const

export const ZH_FONT_SIZES = [
  { label: '初号', pt: 42 },
  { label: '小初', pt: 36 },
  { label: '一号', pt: 26 },
  { label: '小一', pt: 24 },
  { label: '二号', pt: 22 },
  { label: '小二', pt: 18 },
  { label: '三号', pt: 16 },
  { label: '小三', pt: 15 },
  { label: '四号', pt: 14 },
  { label: '小四', pt: 12 },
  { label: '五号', pt: 10.5 },
  { label: '小五', pt: 9 },
  { label: '六号', pt: 7.5 },
  { label: '小六', pt: 6.5 },
  { label: '七号', pt: 5.5 },
  { label: '八号', pt: 5 },
] as const

const PT_TO_ZH = new Map<number, string>(ZH_FONT_SIZES.map((item) => [item.pt, item.label]))

export function formatShortSize(pt?: number): string {
  if (pt === undefined) return ''
  return PT_TO_ZH.get(pt) || `${pt}pt`
}

export function describeTextRule(rule?: TextTemplateRule): string {
  if (!rule) return '保持原样'
  const parts: string[] = []
  if (rule.font?.name) parts.push(rule.font.name)
  if (rule.font?.size !== undefined) parts.push(formatShortSize(rule.font.size))
  if (rule.font?.bold === true) parts.push('加粗')
  if (rule.paragraph?.alignment === 'Centered') parts.push('居中')
  else if (rule.paragraph?.alignment === 'Right') parts.push('右对齐')
  else if (rule.paragraph?.alignment === 'Justified') parts.push('两端')
  if (rule.paragraph?.lineSpacingMultiple !== undefined) {
    parts.push(`${rule.paragraph.lineSpacingMultiple}倍行距`)
  } else if (rule.paragraph?.lineSpacing !== undefined) {
    parts.push(`固定${rule.paragraph.lineSpacing}磅`)
  } else if (rule.paragraph?.lineSpacingAtLeast !== undefined) {
    parts.push(`最小${rule.paragraph.lineSpacingAtLeast}磅`)
  }
  if (rule.paragraph?.firstLineIndentChars !== undefined) {
    parts.push('缩进' + rule.paragraph.firstLineIndentChars + '字')
  } else if (rule.paragraph?.firstLineIndent) {
    parts.push('缩进' + rule.paragraph.firstLineIndent + 'pt')
  }
  return parts.length ? parts.join(' · ') : '已配置'
}

export function summarizeTemplateHuman(template: Pick<LayoutTemplate, 'rules'>): string {
  const rules = template.rules || {}
  const parts: string[] = []
  if (rules.body) {
    const bodyDesc = describeTextRule(rules.body)
    if (bodyDesc !== '保持原样') parts.push(`正文 ${bodyDesc}`)
  }
  if (rules.heading1) {
    const h1Parts: string[] = []
    if (rules.heading1.font?.name) h1Parts.push(rules.heading1.font.name)
    if (rules.heading1.font?.size !== undefined) h1Parts.push(formatShortSize(rules.heading1.font.size))
    if (h1Parts.length) parts.push(`一标 ${h1Parts.join('')}`)
  }
  if (rules.page?.margins) {
    const { top, left } = rules.page.margins
    if (top === 2098 && left === 1587) parts.push('公文边距')
    else parts.push('含页面设置')
  }
  if (rules.tableLayout?.threeLine) parts.push('三线表')
  if (rules.numbering) parts.push(rules.numbering.scheme === 'chinese' ? '中文编号' : '数字编号')
  if (parts.length) return parts.join(' · ')

  const keys = Object.keys(rules) as TemplateRuleId[]
  return keys.map((k) => templateRuleLabels[k]).join(' · ') || '未配置规则'
}

export function resolveFontFamilyCss(name?: string, latinName?: string): string {
  const zhMap: Record<string, string> = {
    宋体: "'SimSun', 'Songti SC', 'STSong', 'Noto Serif SC', serif",
    黑体: "'SimHei', 'Heiti SC', 'PingFang SC', 'Microsoft YaHei', sans-serif",
    仿宋: "'FangSong', 'STFangsong', 'FangSong_GB2312', serif",
    仿宋_GB2312: "'FangSong_GB2312', 'FangSong', 'STFangsong', serif",
    楷体: "'KaiTi', 'Kaiti SC', 'STKaiti', serif",
    微软雅黑: "'Microsoft YaHei', 'PingFang SC', sans-serif",
    方正小标宋简体: "'FZXiaoBiaoSong-B05S', 'Songti SC', 'SimSun', serif",
    华文中宋: "'STZhongsong', 'Songti SC', 'SimSun', serif",
  }
  const primary = name ? zhMap[name] || `'${name}', serif` : ''
  const latin = latinName ? `'${latinName}', ` : ''
  if (primary) return `${latin}${primary}`
  if (latin) return `${latin}var(--font-serif-display)`
  return "'SimSun', 'Songti SC', Georgia, serif"
}

export const CORE_TEXT_ROLES: TextRuleId[] = ['title', 'body', 'heading1', 'heading2', 'heading3']
export const EXTRA_TEXT_ROLES: TextRuleId[] = [
  'englishTitle',
  'subtitle',
  'heading4',
  'abstract',
  'chineseAbstract',
  'englishAbstract',
  'chineseKeywordLabel',
  'chineseKeywords',
  'englishKeywordLabel',
  'englishKeywords',
  'figureCaption',
  'tableCaption',
  'tableText',
  'references',
]

export type TemplateStarterPreset = {
  id: string
  label: string
  badge: string
  draft: TemplateDraft
}

const mm = (v: number) => Math.round((v * 1440) / 25.4)

export const TEMPLATE_STARTER_PRESETS: TemplateStarterPreset[] = [
  {
    id: 'thesis',
    label: '本科毕业论文',
    badge: '宋体小四 · 黑体标题 · 三线表',
    draft: {
      name: '本科毕业论文标准',
      rules: {
        page: {
          page: { widthTwips: mm(210), heightTwips: mm(297), orientation: 'portrait' },
          margins: { top: mm(25.4), bottom: mm(25.4), left: mm(31.7), right: mm(31.7) },
        },
        body: {
          font: { name: '宋体', latinName: 'Times New Roman', size: 12, bold: false },
          paragraph: { alignment: 'Justified', firstLineIndent: 24, lineSpacingMultiple: 1.5, spaceBefore: 0, spaceAfter: 0 },
        },
        heading1: {
          font: { name: '黑体', latinName: 'Times New Roman', size: 16, bold: true },
          paragraph: { alignment: 'Centered', firstLineIndent: 0, spaceBefore: 12, spaceAfter: 6, keepNext: true },
        },
        heading2: {
          font: { name: '黑体', latinName: 'Times New Roman', size: 14, bold: true },
          paragraph: { alignment: 'Left', firstLineIndent: 0, spaceBefore: 10, spaceAfter: 4, keepNext: true },
        },
        heading3: {
          font: { name: '黑体', latinName: 'Times New Roman', size: 12, bold: true },
          paragraph: { alignment: 'Left', firstLineIndent: 0, spaceBefore: 6, spaceAfter: 2, keepNext: true },
        },
        tableText: {
          font: { name: '宋体', latinName: 'Times New Roman', size: 10.5 },
          paragraph: { alignment: 'Centered', firstLineIndent: 0, lineSpacingMultiple: 1.15 },
        },
        tableLayout: { fitWidth: true, threeLine: true },
        pageNumbers: { alignment: 'Centered' },
      },
    },
  },
  {
    id: 'official',
    label: '党政机关公文',
    badge: '仿宋三号 · 固定28磅 · 国标边距',
    draft: {
      name: '党政机关公文规范',
      rules: {
        page: {
          page: { widthTwips: mm(210), heightTwips: mm(297), orientation: 'portrait' },
          margins: { top: mm(37), bottom: mm(35), left: mm(28), right: mm(26) },
        },
        title: {
          font: { name: '方正小标宋简体', size: 22, bold: false },
          paragraph: { alignment: 'Centered', firstLineIndent: 0, lineSpacing: 32, spaceAfter: 12 },
        },
        body: {
          font: { name: '仿宋_GB2312', latinName: 'Times New Roman', size: 16, bold: false },
          paragraph: { alignment: 'Justified', firstLineIndent: 32, lineSpacing: 28, spaceBefore: 0, spaceAfter: 0 },
        },
        heading1: {
          font: { name: '黑体', size: 16, bold: false },
          paragraph: { alignment: 'Left', firstLineIndent: 32, lineSpacing: 28, keepNext: true },
        },
        heading2: {
          font: { name: '楷体', size: 16, bold: true },
          paragraph: { alignment: 'Left', firstLineIndent: 32, lineSpacing: 28, keepNext: true },
        },
        heading3: {
          font: { name: '仿宋_GB2312', size: 16, bold: true },
          paragraph: { alignment: 'Left', firstLineIndent: 32, lineSpacing: 28, keepNext: true },
        },
        pageNumbers: { alignment: 'Right' },
      },
    },
  },
  {
    id: 'report',
    label: '商务研究报告',
    badge: '微软雅黑 · 清爽层级 · 1.5倍行距',
    draft: {
      name: '商务研究报告模板',
      rules: {
        page: {
          page: { widthTwips: mm(210), heightTwips: mm(297), orientation: 'portrait' },
          margins: { top: mm(25), bottom: mm(25), left: mm(25), right: mm(25) },
        },
        body: {
          font: { name: '微软雅黑', latinName: 'Calibri', size: 10.5, bold: false },
          paragraph: { alignment: 'Justified', firstLineIndent: 0, lineSpacingMultiple: 1.5, spaceAfter: 6 },
        },
        heading1: {
          font: { name: '微软雅黑', latinName: 'Calibri', size: 16, bold: true, color: '#1F3A5F' },
          paragraph: { alignment: 'Left', firstLineIndent: 0, spaceBefore: 16, spaceAfter: 8, keepNext: true },
        },
        heading2: {
          font: { name: '微软雅黑', latinName: 'Calibri', size: 13, bold: true, color: '#2C4A70' },
          paragraph: { alignment: 'Left', firstLineIndent: 0, spaceBefore: 12, spaceAfter: 4, keepNext: true },
        },
        heading3: {
          font: { name: '微软雅黑', latinName: 'Calibri', size: 11, bold: true },
          paragraph: { alignment: 'Left', firstLineIndent: 0, spaceBefore: 8, spaceAfter: 2, keepNext: true },
        },
        tableLayout: { fitWidth: true },
      },
    },
  },
]
