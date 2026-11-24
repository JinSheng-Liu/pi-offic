export const templateRuleLabels = {
  page: '页面设置',
  body: '正文',
  heading1: '一级标题',
  heading2: '二级标题',
  heading3: '三级标题',
  title: '文档标题',
  subtitle: '文档副标题',
  abstract: '摘要正文',
  tableText: '表格文字',
  figureCaption: '图题',
  tableCaption: '表题',
  references: '参考文献正文',
  numbering: '标题自动编号',
  toc: '更新原生目录',
  furniture: '分节页眉页脚',
  pageNumbers: '已有页码',
  tableLayout: '表格版式',
} as const

export const legacyTemplateRuleLabels = {
  heading4: '四级标题', heading5: '五级标题', heading6: '六级标题',
  heading7: '七级标题', heading8: '八级标题', heading9: '九级标题', caption: '图表题注',
} as const

export const structureRuleIds = ['numbering', 'toc', 'furniture', 'pageNumbers', 'tableLayout'] as const
export type StructureRuleId = typeof structureRuleIds[number]
export type TemplateRuleId = keyof typeof templateRuleLabels
export type TextRuleId = Exclude<TemplateRuleId, 'page' | StructureRuleId>

export const templateRuleIds = Object.keys(templateRuleLabels) as TemplateRuleId[]
export const textRuleIds = templateRuleIds.filter((id): id is TextRuleId =>
  id !== 'page' && !structureRuleIds.some(rule => rule === id))
export const confirmableRoles = ['body', 'heading1', 'heading2', 'heading3', 'title', 'subtitle'] as const
export type ConfirmableRole = typeof confirmableRoles[number]
