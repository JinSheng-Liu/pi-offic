import { textRuleIds } from '../layoutTemplates'
import type { PageTemplateRule, TemplateDraft, TemplateStructureRules, TextRuleId, TextTemplateRule } from '../layoutTemplates'

const twips = (mm: number) => Math.round((mm * 1440) / 25.4)
export const millimeters = (value?: number) =>
  value === undefined ? '' : Number(((value * 25.4) / 1440).toFixed(1))
// 保留未编辑的原始 twip 值，避免显示成毫米时的舍入改动纸张或页边距。
const editedTwips = (value: number, original?: number) =>
  original !== undefined && millimeters(original) === value ? original : twips(value)

export function blankMargins() {
  return { top: '' as number | '', right: '' as number | '', bottom: '' as number | '', left: '' as number | '', gutter: '' as number | '' }
}

export function makeGroups(rules?: TemplateDraft['rules']): Record<TextRuleId, TextTemplateRule> {
  return Object.fromEntries(
    textRuleIds.map((key) => [
      key,
      {
        font: { ...rules?.[key]?.font },
        paragraph: { ...rules?.[key]?.paragraph },
        ...(rules?.[key]?.preserveInlineEmphasis ? { preserveInlineEmphasis: true } : {}),
      },
    ]),
  ) as Record<TextRuleId, TextTemplateRule>
}

export function buildTemplateRules({width, height, margins, groups, structure, originalPageRule}: {
  width: number | ''
  height: number | ''
  margins: ReturnType<typeof blankMargins>
  groups: ReturnType<typeof makeGroups>
  structure: TemplateStructureRules
  originalPageRule?: PageTemplateRule
}): TemplateDraft['rules'] {
  const rules: TemplateDraft['rules'] = {}
  const page: PageTemplateRule = {}
  if (typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0) {
    const original = originalPageRule?.page
    const widthTwips = editedTwips(width, original?.widthTwips)
    const heightTwips = editedTwips(height, original?.heightTwips)
    page.page = {
      widthTwips,
      heightTwips,
      orientation: widthTwips === heightTwips ? original?.orientation ?? 'portrait'
        : widthTwips > heightTwips ? 'landscape' : 'portrait',
    }
  }
  for (const key of ['top', 'right', 'bottom', 'left', 'gutter'] as const) {
    const val = margins[key]
    if (typeof val === 'number' && !Number.isNaN(val)) {
      (page.margins ??= {})[key] = editedTwips(val, originalPageRule?.margins?.[key])
    }
  }
  if (originalPageRule?.columns) page.columns = { ...originalPageRule.columns }
  if (page.page || page.margins || page.columns) rules.page = page

  for (const key of textRuleIds) {
    const { font, paragraph, preserveInlineEmphasis } = groups[key]
    const cleanFont = Object.fromEntries(
      Object.entries(font || {}).filter(([, value]) => value !== '' && value !== undefined),
    )
    const cleanParagraph = Object.fromEntries(
      Object.entries(paragraph || {}).filter(([, value]) => value !== undefined),
    )
    if (Object.keys(cleanFont).length || Object.keys(cleanParagraph).length) {
      rules[key] = {
        ...(Object.keys(cleanFont).length ? { font: cleanFont } : {}),
        ...(Object.keys(cleanParagraph).length ? { paragraph: cleanParagraph } : {}),
        ...(preserveInlineEmphasis && (font?.bold !== undefined || font?.italic !== undefined)
          ? { preserveInlineEmphasis: true } : {}),
      }
    }
  }

  if (structure.numbering) rules.numbering = { ...structure.numbering }
  if (structure.toc) rules.toc = { ...structure.toc }
  if (structure.pageNumbers) rules.pageNumbers = { ...structure.pageNumbers }
  if (structure.tableLayout && Object.keys(structure.tableLayout).length) {
    rules.tableLayout = { ...structure.tableLayout }
  }
  if (structure.furniture) {
    const cleanFurniture = Object.fromEntries(
      Object.entries(structure.furniture).filter(([, v]) => v !== undefined),
    )
    if (Object.keys(cleanFurniture).length) rules.furniture = cleanFurniture
  }
  return rules
}
