import { templateRuleLabels } from '../../../shared/layout-template-ranges.ts'
import { executeNativeToc } from '../structure-operations.mjs'
import { hasNumberingDefinition } from '../directory/native-numbering.mjs'
import { auditNumbering } from '../directory/numbering-audit.mjs'
import { problem } from '../package.mjs'
import { auditPlanInspection } from '../tasks/plan-audit.mjs'
import { inspect } from '../structure.mjs'
import { templateTableIndices } from './layout-template-roles.mjs'

const executionOrder = ['furniture', 'numbering', 'tableLayout', 'pageNumbers', 'toc']
const requiresDecision = reason => ({ state: 'needsDecision', reason })
const noTarget = reason => ({ state: 'notApplicable', reason })
const verified = (total, reason) => ({ state: 'addressed', total, verified: total, reason })

export function templateNumberingLevels(scheme) {
  if (scheme === 'chinese') return [
    { numbering: 'ChineseCounting', formatString: [0, '、'] },
    { numbering: 'ChineseCounting', formatString: ['（', 1, '）'] },
    { numbering: 'Arabic', formatString: [2, '.'] },
  ]
  return [
    { numbering: 'Arabic', formatString: [0] },
    { numbering: 'Arabic', formatString: [0, '.', 1] },
    { numbering: 'Arabic', formatString: [0, '.', 1, '.', 2] },
  ]
}

function furnitureMatches(section, rule) {
  return Object.entries(rule).every(([key, value]) => {
    if (key === 'headerDistanceTwips') return section.margins?.header === value
    if (key === 'footerDistanceTwips') return section.margins?.footer === value
    return section[key] === value
  })
}

export async function applyTemplateStructure({ store, id, revision, application, signal, persist, headingTargets, styleUnfinished }) {
  const read = () => store.bytes(id, revision)
  const apply = async operations => {
    revision = (await store.apply(id, revision, operations, signal)).document.revision
  }
  const auditedOperation = (data, operation) =>
    auditPlanInspection(data, [{ label: operation.scope, operations: [operation] }]).planTargetsVerified
  const stylePending = styleUnfinished || application.results.some(result => !executionOrder.includes(result.id)
    && ['pending', 'awaitingVerification'].includes(result.state))

  async function execute(key, rule) {
    const bytes = await read()
    const data = await inspect(bytes)
    if (key === 'furniture') {
      const sectionIndices = data.sections.map(section => section.index)
      if (!sectionIndices.length) return noTarget('未发现可设置的分节。')
      if (!data.sections.every(section => furnitureMatches(section, rule))) {
        await apply([{ scope: 'headerFooter', sectionIndices, ...rule }])
      }
      const final = await inspect(await read())
      if (!final.sections.every(section => furnitureMatches(section, rule))) throw problem('分节设置回读失败', 422)
      return verified(sectionIndices.length, '页眉页脚距离及分节选项已回读核验。')
    }
    if (key === 'tableLayout') {
      const eligible = templateTableIndices(data)
      const widths = data.tables.filter(table => eligible.has(table.index) && table.availableWidthTwips > 0)
      const appearance=rule.threeLine ? {...rule.appearance,preset:'threeLine'} : rule.appearance
      const selected=data.tables.filter(table=>eligible.has(table.index) && table.topLevel && table.rows>0)
      const operations = [
        ...(rule.fitWidth ? widths.map(table => ({ scope: 'fitTableWidth', tableIndex: table.index })) : []),
        ...(appearance ? selected.map(table => ({ scope: 'tableAppearance', tableIndex: table.index, appearance })) : []),
      ]
      const tableCount = new Set(operations.map(operation => operation.tableIndex)).size
      if (!tableCount) return noTarget('未找到符合条件的正文表格。')
      const failures = new Map()
      let current = data
      const widthsToFit = operations.filter(operation => operation.scope === 'fitTableWidth' && !auditedOperation(data, operation))
      if (widthsToFit.length > 1) {
        try {
          const result = await store.workflow.execute(id, revision, {kind:'template-table-widths',operations:widthsToFit}, signal)
          revision = result.document.revision
          current = await inspect(await read())
        } catch (error) {
          signal?.throwIfAborted()
          if (error.status !== 422) throw error
          // 复杂表格使批次无法写入时，保留现有逐表诊断与部分成功的行为。
        }
      }
      for (const operation of operations) {
        signal?.throwIfAborted()
        try {
          if (auditedOperation(current, operation)) continue
          await apply([operation])
          current = await inspect(await read())
          if (!auditedOperation(current, operation)) throw problem('表格设置回读失败', 422)
        } catch (error) {
          signal?.throwIfAborted()
          if (error.status !== 422) throw error
          const { tableIndex } = operation
          if (!failures.has(tableIndex)) failures.set(tableIndex, [])
          failures.get(tableIndex).push(error.message)
        }
      }
      if (failures.size) {
        const confirmed = tableCount - failures.size
        const affected = [...failures].map(([index, reasons]) => `第 ${index + 1} 张表格（${reasons.join('、')}）`).join('，')
        return { ...requiresDecision(`${confirmed}/${tableCount} 张表格已回读符合。${affected}。`), total: tableCount, verified: confirmed }
      }
      return verified(tableCount, '表格版式已按启用的项目回读核验。')
    }
    if (key === 'pageNumbers') {
      const sectionIndices = data.pageNumbers.filter(section => section.footers.some(footer => footer.pageFields.length))
        .map(section => section.index)
      if (!sectionIndices.length) return noTarget('未找到已有 PAGE 页码域。')
      const operation = { scope: 'footerPageNumber', sectionIndices, ...rule }
      if (!auditedOperation(data, operation)) await apply([operation])
      if (!auditedOperation(await inspect(await read()), operation)) throw problem('页码格式回读失败', 422)
      return verified(sectionIndices.length, '已有 PAGE 页码格式已回读核验。')
    }
    if (key === 'numbering') {
      if (stylePending || application.questions.length) return requiresDecision('先完成待确认的标题和文字样式，再应用多级编号。')
      const headings = headingTargets(data)
      if (!headings.length) return noTarget('未找到适用的一级至三级标题。')
      if (auditNumbering({ paragraphs: headings }).headings.numberedCount) {
        return requiresDecision('标题已有手工序号。请先确认并用普通校排完成原生编号转换。')
      }
      const levels = templateNumberingLevels(rule.scheme)
      const items = headings.map(p => ({ index: p.index, level: p.heading - 1 }))
      const listId = Number(headings[0].numbering?.id)
      const matches = (input, targets) => listId > 0
        && targets.every(p => Number(p.numbering?.id) === listId && Number(p.numbering?.level ?? 0) === p.heading - 1)
        && hasNumberingDefinition(input, listId, levels)
      if (!matches(bytes, headings)) {
        await apply([{ scope: 'nativeNumbering', groups: [{ levels, items }] }])
        // The existing native numbering operation verifies list definition and every paragraph binding before committing.
      }
      return verified(items.length, '标题列表和对应层级已回读核验。')
    }
    if (application.tocRevision === revision) return verified(1, '当前稿的目录结构已核验，实际页码未核验。')
    if (stylePending || application.questions.length
      || application.results.some(result => result.id !== 'toc' && !['addressed', 'notApplicable'].includes(result.state))) {
      return requiresDecision('等待其他格式或结构规则完成，再刷新目录。')
    }
    const result = await executeNativeToc(store, id, { revision, mode: 'refresh', levels: rule.levels,
      sampleSourceHash: application.frontMatterSource }, signal)
    revision = result.revision
    application.tocRevision = revision
    application.tocPageFields = result.directory.pageFields === result.directory.resolvedLinks ? result.directory.pageFields : 0
    return verified(1, result.nativeToc ? `已核验第 ${rule.levels} 级以内的目录结构和链接，实际页码未核验。`
      : `已核验现有目录条目及对应页码域${result.directory.removedEntries?'，已移除超出指定级数的条目':''}，实际页码未核验。`)
  }

  for (const key of executionOrder) {
    const report = application.results.find(result => result.id === key)
    if (report?.state !== 'pending') continue
    signal?.throwIfAborted()
    try {
      Object.assign(report, await store.withStep(templateRuleLabels[key], () => execute(key, application.template.rules[key])))
    } catch (error) {
      signal?.throwIfAborted()
      if (![408, 409, 422].includes(error.status)) throw error
      Object.assign(report, requiresDecision(error.message))
    }
    await persist()
  }
  return revision
}
