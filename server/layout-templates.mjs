import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicReplace } from './atomic-replace.mjs'
import { problem } from './document/package.mjs'
import { lineSpacingKeys, paginationKeys, validateOperations } from './document/rules.mjs'
import { validateTableAppearance } from './document/tables/native-table-borders.mjs'
import { isFontOnlyTemplateRule, legacyTemplateRuleLabels, structureRuleIds, templateRuleIds } from '../shared/layout-template-ranges.ts'

export const layoutTemplateSchema = 2

function currentTemplate(template) {
  const rules = { ...template.rules }
  const legacyRules = { ...template.legacyRules }
  for (const id of [...Object.keys(legacyTemplateRuleLabels), ...(template.schemaVersion === undefined || template.schemaVersion === 1 ? ['heading4'] : [])]) {
    if (!Object.hasOwn(rules, id)) continue
    legacyRules[id] = rules[id]
    delete rules[id]
  }
  if (template.rules.caption) {
    rules.figureCaption ??= template.rules.caption
    rules.tableCaption ??= template.rules.caption
  }
  return { ...template, schemaVersion: layoutTemplateSchema, rules,
    ...(Object.keys(legacyRules).length ? { legacyRules } : {}) }
}

export function checkTemplateId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) {
    throw problem('模板或任务 ID 无效')
  }
  return id
}

function fields(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !Object.keys(value).length || Object.keys(value).some(key => !keys.includes(key))) {
    throw problem('模板字段无效')
  }
  return value
}

function validateStructureRule(id, rule) {
  switch (id) {
    case 'numbering':
      fields(rule, ['scheme'])
      if (!['decimal', 'chinese'].includes(rule.scheme)) throw problem('标题编号样式无效')
      break
    case 'toc':
      fields(rule, ['levels'])
      if (![1, 2, 3, 4].includes(rule.levels)) throw problem('目录显示级数须为 1–4')
      break
    case 'furniture':
      fields(rule, ['titlePage', 'evenAndOddHeaders', 'headerDistanceTwips', 'footerDistanceTwips'])
      validateOperations([{ scope: 'headerFooter', sectionIndices: [0], ...rule }])
      break
    case 'pageNumbers':
      fields(rule, ['alignment'])
      validateOperations([{ scope: 'footerPageNumber', sectionIndices: [0], ...rule }])
      break
    case 'tableLayout':
      fields(rule, ['fitWidth', 'threeLine', 'appearance'])
      if (['fitWidth','threeLine'].some(key=>rule[key]!==undefined && rule[key]!==true)) throw problem('请明确启用表格操作')
      if (rule.appearance!==undefined) validateTableAppearance(rule.threeLine ? {...rule.appearance,preset:'threeLine'} : rule.appearance)
      break
  }
}

export function validateTemplate(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 80 || /[\u0000-\u001f]/u.test(name)) throw problem('模板名称需为 1–80 个字符')
  const rules = structuredClone(fields(input.rules, templateRuleIds))
  for (const [id, rule] of Object.entries(rules)) {
    if (structureRuleIds.includes(id)) {
      validateStructureRule(id, rule)
    } else if (id === 'page') {
      fields(rule, ['page', 'margins', 'columns'])
      if (Object.hasOwn(rule, 'page')) {
        fields(rule.page, ['widthTwips', 'heightTwips', 'orientation'])
        const { widthTwips, heightTwips, orientation } = rule.page
        if (!widthTwips || !heightTwips || !orientation) throw problem('请同时设置纸张宽度、高度和方向')
        if (widthTwips !== heightTwips && (widthTwips > heightTwips) !== (orientation === 'landscape')) {
          throw problem('纸张尺寸与方向不一致')
        }
      }
      if (Object.hasOwn(rule, 'margins')) fields(rule.margins, ['top', 'right', 'bottom', 'left', 'gutter'])
      validateOperations([{ scope: 'sections', sectionIndices: [0], ...rule }])
      if (rule.page && rule.margins) {
        const { left = 0, right = 0, top = 0, bottom = 0, gutter = 0 } = rule.margins
        if (left + right + gutter >= rule.page.widthTwips || top + bottom >= rule.page.heightTwips) {
          throw problem('页边距与装订线之和必须小于纸张尺寸')
        }
      }
    } else {
      fields(rule, ['font', 'paragraph', 'preserveInlineEmphasis'])
      if (isFontOnlyTemplateRule(id) && (rule.paragraph || rule.preserveInlineEmphasis)) throw problem('此范围仅支持字符格式')
      if (Object.hasOwn(rule, 'font')) {
        fields(rule.font, ['name', 'latinName', 'size', 'bold', 'italic', 'color', 'underline'])
        for (const key of ['name', 'latinName']) {
          if (typeof rule.font[key] === 'string') rule.font[key] = rule.font[key].trim()
        }
        if (typeof rule.font.size === 'number' && !Number.isInteger(rule.font.size * 2)) {
          throw problem('字号须以 0.5 磅为单位')
        }
      }
      if (Object.hasOwn(rule, 'paragraph')) {
        fields(rule.paragraph, [
          'alignment', 'leftIndent', 'rightIndent', 'firstLineIndent', 'firstLineIndentChars', 'spaceBefore', 'spaceAfter',
          ...lineSpacingKeys, ...paginationKeys,
        ])
        for (const [key, value] of Object.entries(rule.paragraph)) {
          const units = { lineSpacingMultiple: 240, firstLineIndentChars: 100 }[key] ?? 20
          if (typeof value === 'number' && Math.abs(value * units - Math.round(value * units)) > 1e-8) {
            throw problem('段落数值超出 Word 支持的精度')
          }
        }
      }
      if (Object.hasOwn(rule, 'preserveInlineEmphasis') &&
        (rule.preserveInlineEmphasis !== true || (rule.font?.bold === undefined && rule.font?.italic === undefined))) {
        throw problem('保留段内强调仅用于设置段落加粗或斜体')
      }
      validateOperations([{ scope: 'indices', indices: [0], font: rule.font, paragraph: rule.paragraph }])
    }
  }
  const {frontMatterSource} = input
  if (frontMatterSource !== undefined && (typeof frontMatterSource !== 'string' || !/^[a-f0-9]{64}$/u.test(frontMatterSource))) {
    throw problem('样板版式来源无效，请重新上传',422)
  }
  return {name,rules,...(frontMatterSource && {frontMatterSource})}
}

export class LayoutTemplateStore {
  constructor(root) {
    this.root = root
    this.writing = new Set()
  }

  path(id) { return join(this.root, checkTemplateId(id) + '.json') }

  async read(id) {
    try {
      return currentTemplate(JSON.parse(await readFile(this.path(id), 'utf8')))
    } catch (error) {
      if (error.code === 'ENOENT') throw problem('模板已删除或不存在', 404)
      throw error
    }
  }

  async list() {
    const names = await readdir(this.root).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const templates = await Promise.all(names.filter(name => /^[0-9a-f-]{36}\.json$/.test(name)).map(async name => {
      try { return await this.read(name.slice(0, -5)) }
      catch (error) { if (error.status !== 404) throw error }
    }))
    return templates.filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async save(input, id, version) {
    const data = validateTemplate(input)
    const updating = id !== undefined
    id ??= randomUUID()
    return this.change(id, async () => {
      const previous = updating ? await this.requireVersion(id, version) : null
      const template = {
        ...data, id, schemaVersion: layoutTemplateSchema, version: (version ?? 0) + 1, updatedAt: new Date().toISOString(),
        ...(!data.frontMatterSource && previous?.frontMatterSource && {frontMatterSource:previous.frontMatterSource}),
        ...(previous?.legacyRules ? { legacyRules: previous.legacyRules } : {}),
      }
      await mkdir(this.root, { recursive: true })
      const temporary = join(this.root, randomUUID() + '.tmp')
      try {
        await writeFile(temporary, JSON.stringify(template, null, 2), { encoding: 'utf8', flag: 'wx' })
        await atomicReplace(temporary, this.path(id))
      } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
      }
      return template
    })
  }

  async remove(id, version) {
    return this.change(id, async () => {
      await this.requireVersion(id, version)
      await unlink(this.path(id))
    })
  }

  async requireVersion(id, version) {
    if (!Number.isSafeInteger(version) || version < 1) throw problem('模板版本无效')
    const template = await this.read(id)
    if (template.version !== version) throw problem('模板已更新，请重新选择当前版本', 409)
    return template
  }

  async change(id, operation) {
    checkTemplateId(id)
    if (this.writing.has(id)) throw problem('模板正在保存，请重试', 409)
    this.writing.add(id)
    try { return await operation() }
    finally { this.writing.delete(id) }
  }
}
