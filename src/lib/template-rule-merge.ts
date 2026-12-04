import { textRuleIds, type TemplateDraft } from '../layoutTemplates.ts'

type Rules = TemplateDraft['rules']
const spacingKeys = ['lineSpacing', 'lineSpacingMultiple', 'lineSpacingAtLeast'] as const

export function mergeExtractedRules(current: Rules, extracted: Rules): Rules {
  const merged: Rules = { ...current, ...extracted }
  if (extracted.page) {
    const { page, margins, columns } = extracted.page
    merged.page = { ...current.page, ...(page ? { page } : {}),
      ...(margins ? { margins: { ...current.page?.margins, ...margins } } : {}),
      ...(columns ? { columns: { ...current.page?.columns, ...columns } } : {}) }
  }
  if (extracted.furniture) merged.furniture = { ...current.furniture, ...extracted.furniture }
  if (extracted.tableLayout) {
    const tables = { ...current.tableLayout, ...extracted.tableLayout }
    const patch = extracted.tableLayout.appearance
    if (patch) tables.appearance = { ...current.tableLayout?.appearance, ...patch }
    if (extracted.tableLayout.threeLine && tables.appearance) {
      const { borders: _borders, preset: _preset, ...remaining } = tables.appearance
      if (remaining.headerFill !== undefined) tables.appearance = remaining
      else delete tables.appearance
    } else if (patch?.borders || patch?.preset) {
      delete tables.threeLine
      if (patch.borders && tables.appearance) delete tables.appearance.preset
      if (patch.preset && tables.appearance) delete tables.appearance.borders
    }
    merged.tableLayout = tables
  }
  for (const role of textRuleIds) {
    const patch = extracted[role]
    if (!patch) continue
    const base = current[role]
    const paragraph = { ...base?.paragraph }
    if (spacingKeys.some(key => patch.paragraph?.[key] !== undefined)) {
      for (const key of spacingKeys) delete paragraph[key]
    }
    if (patch.paragraph?.firstLineIndentChars !== undefined) delete paragraph.firstLineIndent
    if (patch.paragraph?.firstLineIndent !== undefined) delete paragraph.firstLineIndentChars
    Object.assign(paragraph, patch.paragraph)
    const font = { ...base?.font, ...patch.font }
    // 采样得到的主字体若未单独指定西文字体，则中英文字体槽位均使用该字体。
    if (patch.font?.name !== undefined && patch.font.latinName === undefined) delete font.latinName
    const preserveInlineEmphasis = patch.preserveInlineEmphasis ?? base?.preserveInlineEmphasis
    merged[role] = {
      ...(Object.keys(font).length ? {font} : {}),
      ...(Object.keys(paragraph).length ? {paragraph} : {}),
      ...(preserveInlineEmphasis && (font.bold !== undefined || font.italic !== undefined) ? {preserveInlineEmphasis} : {}),
    }
  }
  return merged
}
