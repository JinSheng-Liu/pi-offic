import type { ConfirmableRole, TemplateRuleId, TextRuleId } from '../shared/layout-template-ranges.ts'

export { confirmableRoles, isKeywordRule, isFontOnlyTemplateRule, structureRuleIds, templateRuleIds, templateRuleLabels, textRuleIds } from '../shared/layout-template-ranges.ts'
export type { StructureRuleId, TemplateRuleId, TextRuleId } from '../shared/layout-template-ranges.ts'

export type TemplateRole = ConfirmableRole | 'skip'
export type TemplateDecision = { index: number; role: TemplateRole }
export type TemplatePageDecision = 'apply' | 'skip'

export type TextTemplateRule = {
  preserveInlineEmphasis?: true
  font?: {
    name?: string
    latinName?: string
    size?: number
    bold?: boolean
    italic?: boolean
    color?: string
    underline?: 'None' | 'Single' | 'Double' | 'Dotted' | 'Dash' | 'Wave'
  }
  paragraph?: {
    alignment?: 'Left' | 'Centered' | 'Right' | 'Justified'
    firstLineIndent?: number
    firstLineIndentChars?: number
    leftIndent?: number
    rightIndent?: number
    spaceBefore?: number
    spaceAfter?: number
    lineSpacing?: number
    lineSpacingMultiple?: number
    lineSpacingAtLeast?: number
    keepNext?: boolean
    keepLines?: boolean
    widowControl?: boolean
    pageBreakBefore?: boolean
  }
}

export type PageTemplateRule = {
  page?: { widthTwips: number; heightTwips: number; orientation: 'portrait' | 'landscape' }
  margins?: Partial<Record<'top' | 'right' | 'bottom' | 'left' | 'gutter', number>>
  columns?: { count?: number; spacingTwips?: number; separator?: boolean }
}

export type TableAppearance = {
  preset?: 'threeLine'
  borders?: Partial<Record<'top' | 'left' | 'bottom' | 'right' | 'insideH' | 'insideV', {
    style?: 'single' | 'double' | 'dashed' | 'dotted' | 'nil'; widthPt?: number; color?: string
  }>>
  headerFill?: string | null
  headerRows?: number
  includeMergedHeaderCells?: boolean
}

export type TemplateStructureRules = {
  numbering?: { scheme: 'decimal' | 'chinese' }
  toc?: { levels: 1 | 2 | 3 | 4 }
  furniture?: {
    titlePage?: boolean
    evenAndOddHeaders?: boolean
    headerDistanceTwips?: number
    footerDistanceTwips?: number
  }
  pageNumbers?: { alignment: 'Left' | 'Centered' | 'Right' }
  tableLayout?: { fitWidth?: true; threeLine?: true; appearance?: TableAppearance }
}

export type TemplateDraft = {
  name: string
  frontMatterSource?: string
  rules: { page?: PageTemplateRule } & TemplateStructureRules & Partial<Record<TextRuleId, TextTemplateRule>>
}

export type SampleTemplate = TemplateDraft & {
  omitted: number
  unresolvedRequirements?: string[]
  requirementDetails?: Record<string, string>
  unusableLinkedDirectory?: true
}

export type TemplateExtraction = TemplateDraft & Partial<Pick<LayoutTemplate, 'id' | 'version' | 'updatedAt'>> & {
  issues?: { target: string; state: 'mixed' | 'unavailable' | 'source'; reason: string }[]
  source?: { documentId: string; revision: number }
}

export type LayoutTemplate = TemplateDraft & {
  id: string
  version: number
  updatedAt: string
  legacyRules?: Record<string, TextTemplateRule>
}

export type TemplateLabel = Pick<LayoutTemplate, 'name' | 'version'> & { sample?: boolean }

export type TemplateTaskResult = {
  taskId: string
  state: string
  currentRevision?: number
  templateApplication: TemplateLabel & {
    rulesVerified: boolean
    omitted?: number
    unresolvedRequirements?: string[]
    requirementDetails?: Record<string, string>
    question?: string
    pageConflict?: { canApply: boolean; reason: string }
    questions: { index: number; text: string }[]
    results: {
      id: TemplateRuleId
      label: string
      total: number
      verified: number
      state: 'addressed' | 'pending' | 'awaitingVerification' | 'notApplicable' | 'needsDecision'
      reason: string
    }[]
  }
}
