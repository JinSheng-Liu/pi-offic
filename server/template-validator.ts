import {
  isFontOnlyTemplateRule,
  legacyTemplateRuleLabels,
  structureRuleIds,
  templateRuleIds,
} from '../shared/layout-template-ranges.ts'
import { problem } from './document/package.ts'
import { lineSpacingKeys, paginationKeys, validateOperations } from './document/rules.ts'
import { validateTableAppearance } from './document/tables/native-table-borders.ts'

export const layoutTemplateSchema = 2

export function normalizeTemplateRecord(template: Record<string, any>): Record<string, any> {
  const rules = { ...template.rules }
  const legacyRules = { ...template.legacyRules }
  const legacyIds = [
    ...Object.keys(legacyTemplateRuleLabels),
    ...(template.schemaVersion === undefined || template.schemaVersion === 1 ? ['heading4'] : []),
  ]

  for (const id of legacyIds) {
    if (!Object.hasOwn(rules, id)) continue
    legacyRules[id] = rules[id]
    delete rules[id]
  }
  if (template.rules.caption) {
    rules.figureCaption ??= template.rules.caption
    rules.tableCaption ??= template.rules.caption
  }

  return {
    ...template,
    schemaVersion: layoutTemplateSchema,
    rules,
    ...(Object.keys(legacyRules).length ? { legacyRules } : {}),
  }
}

export function checkTemplateId(id: unknown): string {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id)) {
    throw problem('模板或任务 ID 无效')
  }
  return id
}

function assertAllowedFields(value: unknown, allowedKeys: readonly string[]): Record<string, any> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.keys(value).length ||
    Object.keys(value).some((key) => !allowedKeys.includes(key))
  ) {
    throw problem('模板字段无效')
  }
  return value as Record<string, any>
}

function validateStructureRule(id: string, rule: Record<string, any>): void {
  switch (id) {
    case 'numbering':
      assertAllowedFields(rule, ['scheme'])
      if (!['decimal', 'chinese'].includes(rule.scheme)) throw problem('标题编号样式无效')
      break
    case 'toc':
      assertAllowedFields(rule, ['levels'])
      if (![1, 2, 3, 4].includes(rule.levels)) throw problem('目录显示级数须为 1–4')
      break
    case 'furniture':
      assertAllowedFields(rule, ['titlePage', 'evenAndOddHeaders', 'headerDistanceTwips', 'footerDistanceTwips'])
      validateOperations([{ scope: 'headerFooter', sectionIndices: [0], ...rule }])
      break
    case 'pageNumbers':
      assertAllowedFields(rule, ['alignment'])
      validateOperations([{ scope: 'footerPageNumber', sectionIndices: [0], ...rule }])
      break
    case 'tableLayout':
      assertAllowedFields(rule, ['fitWidth', 'threeLine', 'appearance'])
      if (['fitWidth', 'threeLine'].some((key) => rule[key] !== undefined && rule[key] !== true)) {
        throw problem('请明确启用表格操作')
      }
      if (rule.appearance !== undefined) {
        validateTableAppearance(rule.threeLine ? { ...rule.appearance, preset: 'threeLine' } : rule.appearance)
      }
      break
  }
}

export function validateTemplate(input: Record<string, any>): Record<string, any> {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 80 || /[\u0000-\u001f]/u.test(name)) {
    throw problem('模板名称需为 1–80 个字符')
  }

  const rules = structuredClone(assertAllowedFields(input.rules, templateRuleIds))
  for (const [id, rule] of Object.entries<Record<string, any>>(rules)) {
    if (structureRuleIds.includes(id as any)) {
      validateStructureRule(id, rule)
    } else if (id === 'page') {
      assertAllowedFields(rule, ['page', 'margins', 'columns'])
      if (Object.hasOwn(rule, 'page')) {
        assertAllowedFields(rule.page, ['widthTwips', 'heightTwips', 'orientation'])
        const { widthTwips, heightTwips, orientation } = rule.page
        if (!widthTwips || !heightTwips || !orientation) throw problem('请同时设置纸张宽度、高度和方向')
        if (widthTwips !== heightTwips && (widthTwips > heightTwips) !== (orientation === 'landscape')) {
          throw problem('纸张尺寸与方向不一致')
        }
      }
      if (Object.hasOwn(rule, 'margins')) {
        assertAllowedFields(rule.margins, ['top', 'right', 'bottom', 'left', 'gutter'])
      }
      validateOperations([{ scope: 'sections', sectionIndices: [0], ...rule }])
      if (rule.page && rule.margins) {
        const { left = 0, right = 0, top = 0, bottom = 0, gutter = 0 } = rule.margins
        if (left + right + gutter >= rule.page.widthTwips || top + bottom >= rule.page.heightTwips) {
          throw problem('页边距与装订线之和必须小于纸张尺寸')
        }
      }
    } else {
      assertAllowedFields(rule, ['font', 'paragraph', 'preserveInlineEmphasis'])
      if (isFontOnlyTemplateRule(id) && (rule.paragraph || rule.preserveInlineEmphasis)) {
        throw problem('此范围仅支持字符格式')
      }
      if (Object.hasOwn(rule, 'font')) {
        assertAllowedFields(rule.font, ['name', 'latinName', 'size', 'bold', 'italic', 'color', 'underline'])
        for (const key of ['name', 'latinName']) {
          if (typeof rule.font[key] === 'string') rule.font[key] = rule.font[key].trim()
        }
        if (typeof rule.font.size === 'number' && !Number.isInteger(rule.font.size * 2)) {
          throw problem('字号须以 0.5 磅为单位')
        }
      }
      if (Object.hasOwn(rule, 'paragraph')) {
        assertAllowedFields(rule.paragraph, [
          'alignment',
          'leftIndent',
          'rightIndent',
          'firstLineIndent',
          'firstLineIndentChars',
          'spaceBefore',
          'spaceAfter',
          ...lineSpacingKeys,
          ...paginationKeys,
        ])
        const precisionUnits: Record<string, number> = { lineSpacingMultiple: 240, firstLineIndentChars: 100 }
        for (const [key, value] of Object.entries(rule.paragraph)) {
          const units = precisionUnits[key] ?? 20
          if (typeof value === 'number' && Math.abs(value * units - Math.round(value * units)) > 1e-8) {
            throw problem('段落数值超出 Word 支持的精度')
          }
        }
      }
      if (
        Object.hasOwn(rule, 'preserveInlineEmphasis') &&
        (rule.preserveInlineEmphasis !== true || (rule.font?.bold === undefined && rule.font?.italic === undefined))
      ) {
        throw problem('保留段内强调仅用于设置段落加粗或斜体')
      }
      validateOperations([{ scope: 'indices', indices: [0], font: rule.font, paragraph: rule.paragraph }])
    }
  }

  const { frontMatterSource } = input
  if (
    frontMatterSource !== undefined &&
    (typeof frontMatterSource !== 'string' || !/^[a-f0-9]{64}$/u.test(frontMatterSource))
  ) {
    throw problem('样板版式来源无效，请重新上传', 422)
  }

  return { name, rules, ...(frontMatterSource ? { frontMatterSource } : {}) }
}
