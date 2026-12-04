import type { ServerResponse } from 'node:http'
import {
  SKILL_DISPLAY_NAMES,
  buildToolDetailItems,
  extractToolErrorText,
  toolInputPreview,
  toolOutputPreview,
} from '../pi/tool-preview.ts'
import { createPublicReplyText } from '../public-reply-text.ts'
import { sendSseEvent } from './http-utils.ts'

export type ActivityCategory = 'read' | 'plan' | 'write' | 'verify'

const TOOL_LABELS: Record<string, string> = {
  read_document: '读取文档与诊断',
  read_context: '查阅上下文与规范',
  format_content: '调整正文与样式格式',
  format_structure: '调整文档结构与版式',
  apply_template: '套用模板与全文校排',
  manage_checklist: '制定排版清单',
  verify_document: '回读核验当前文稿',
}

const VIEW_SUBJECTS: Record<string, string> = {
  summary: '文档概况',
  paragraphs: '文档段落',
  sections: '分节与页面设置',
  tables: '表格结构',
  tableRows: '表格行属性',
  tableCells: '单元格格式',
  cells: '单元格内容',
  floatingObjects: '浮动图片与对象',
  pageNumbers: '页码设置',
  captions: '图表题注',
  figures: '插图信息',
  captionTables: '表格位置',
  notes: '脚注与尾注',
}

const VIEW_UNITS: Record<string, string> = {
  paragraphs: '段',
  sections: '节',
  tables: '张表',
  tableRows: '行',
  tableCells: '个单元格',
  cells: '个单元格',
  floatingObjects: '个对象',
  captions: '条题注',
  figures: '张图',
  notes: '条注释',
}

function resolveToolCategory(toolName: string): ActivityCategory {
  if (toolName === 'manage_checklist') return 'plan'
  if (toolName === 'verify_document') return 'verify'
  if (toolName === 'format_content' || toolName === 'format_structure' || toolName === 'apply_template') {
    return 'write'
  }
  return 'read'
}

function resolveFormatContentLabel(args: Record<string, any>): string {
  if (Array.isArray(args.batches) && args.batches.length) {
    return '按清单批量排版'
  }
  const ops = Array.isArray(args.operations) ? (args.operations as Array<Record<string, any>>) : []
  if (!ops.length) return TOOL_LABELS.format_content

  const scopes = new Set(ops.map((op) => String(op?.scope || '')))
  if ([...scopes].every((s) => s === 'sections' || s === 'splitSection')) return '调整页面与分节设置'
  if ([...scopes].every((s) => ['tableAppearance', 'fitTableWidth', 'tableRows', 'tableCells', 'tableText'].includes(s))) {
    return '规范表格样式与列宽'
  }
  if ([...scopes].every((s) => s === 'notes')) return '调整脚注与尾注格式'
  if ([...scopes].every((s) => s === 'floatingObjects' || s === 'inlinePictures')) return '调整图片与浮动对象'
  if ([...scopes].every((s) => s === 'headings')) return '规范各级标题样式'
  if ([...scopes].every((s) => s === 'body')) return '统一正文段落格式'
  if ([...scopes].every((s) => s === 'indices' || s === 'text')) return '调整指定段落格式'
  return TOOL_LABELS.format_content
}

function resolveStartLabel(toolName: string, args: Record<string, any> = {}): string {
  if (toolName === 'read_document') {
    if (args.action === 'analyze') return '检查格式一致性'
    if (args.action === 'audit_numbering') return '检查自动编号'
    if (args.action === 'audit_reference') return '对比参考稿前置页'
    if (Array.isArray(args.indices)) return `核对 ${new Set(args.indices).size} 处指定段落`
    if (args.query) return '按关键词定位段落'
    const view =
      args.view ??
      (args.offset !== undefined || args.limit !== undefined || args.detail || args.tableIndex !== undefined
        ? 'paragraphs'
        : 'summary')
    return VIEW_SUBJECTS[view] ? `读取${VIEW_SUBJECTS[view]}` : TOOL_LABELS.read_document
  }

  if (toolName === 'read_context') {
    if (args.action === 'skill') {
      if (typeof args.skill === 'string' && args.skill.trim()) {
        const display = SKILL_DISPLAY_NAMES[args.skill] || args.skill
        return `查阅「${display}」`
      }
      return '查看可用排版规范'
    }
    if (args.action === 'report') return '续读核验报告'
    return args.index === undefined ? '查看当前排版清单' : '回看原始需求'
  }

  if (toolName === 'format_content') {
    return resolveFormatContentLabel(args)
  }

  if (toolName === 'format_structure') {
    const actionLabels: Record<string, string> = {
      header_footer: '设置页眉与页脚',
      page_numbers: '配置分节页码',
      update_toc: '生成或更新目录',
      normalize_toc: '规范目录样式',
      add_captions: '添加图表题注',
      normalize_captions: '规范已有题注',
      native_numbering: '设置原生自动编号',
      convert_tabular: '将分列文字转为表格',
      restore_reference: '按参考稿还原前置页',
    }
    return actionLabels[args.action] || TOOL_LABELS.format_structure
  }

  if (toolName === 'apply_template') {
    return args.mode === 'full' ? '执行全文校排' : '套用排版模板'
  }

  return TOOL_LABELS[toolName] || '处理文档'
}

function compactInlineError(text: string | undefined): string | undefined {
  if (!text) return undefined
  const firstLine = text.split(/\r?\n/u)[0]?.trim() || ''
  if (!firstLine) return undefined
  return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine
}

function resolveEndSummary(
  toolName: string,
  args: Record<string, any>,
  isError: boolean,
  event: Record<string, any>,
): string | undefined {
  if (isError) {
    return compactInlineError(extractToolErrorText(event)) || (toolName === 'apply_template' ? '应用模板失败' : '执行未通过')
  }

  const details = event.result?.details as Record<string, any> | undefined

  if (toolName === 'read_document') {
    if (details?.identicalReadAvailableAt) return '复用已读结果'
    if (args.action === 'analyze' && Number.isSafeInteger(details?.count)) {
      return `已检查 ${details.count} 段`
    }
    const view = String(details?.view || args.view || 'summary')
    if (view === 'summary' && details?.totals && typeof details.totals === 'object') {
      const parts: string[] = []
      if (Number.isSafeInteger(details.totals.paragraphs)) parts.push(`共 ${details.totals.paragraphs} 段`)
      if (Number.isSafeInteger(details.totals.sections)) parts.push(`${details.totals.sections} 节`)
      if (Number.isSafeInteger(details.totals.tables) && details.totals.tables > 0) parts.push(`${details.totals.tables} 张表`)
      return parts.join(' · ') || undefined
    }
    if (Number.isSafeInteger(details?.pagination?.returned)) {
      const unit = VIEW_UNITS[view] || '项'
      return `已读 ${details.pagination.returned} ${unit}`
    }
    if (Number.isSafeInteger(details?.revision)) return `第 ${details.revision} 版`
    return undefined
  }

  if (toolName === 'read_context') {
    if (args.action === 'skill') {
      return args.reference ? `已加载 ${args.reference}` : '已加载规范'
    }
    if (Array.isArray(details?.items)) return `共 ${details.items.length} 项`
    return undefined
  }

  if (toolName === 'manage_checklist') {
    const count = Array.isArray(details?.items)
      ? details.items.length
      : Array.isArray(args.items)
        ? args.items.length
        : 0
    return count > 0 ? `共 ${count} 项任务` : undefined
  }

  if (toolName === 'format_content' || toolName === 'format_structure') {
    if (details?.writeOutcome === 'already-satisfied') return '已符合要求，无需改动'
    if (details?.writeOutcome === 'unchanged') return '无实质改动'
    if (Array.isArray(details?.steps) && details.steps.length) {
      return `已完成 ${details.steps.length} 个批次`
    }
    if (Number.isSafeInteger(details?.affected) && details.affected > 0) {
      return `已更新 ${details.affected} 处`
    }
    if (details?.writeOutcome === 'saved' && Number.isSafeInteger(details.revision)) {
      return `已保存第 ${details.revision} 版`
    }
    return undefined
  }

  if (toolName === 'verify_document' && Array.isArray(details?.proofSummary)) {
    const total = details.proofSummary.length
    const passed = details.proofSummary.filter((item: any) => item.passed === true).length
    if (total > 0 && passed === total) return `全部 ${total} 项通过`
    return `${passed} / ${total} 项通过`
  }

  if (toolName === 'apply_template' && Array.isArray(details?.results)) {
    const applicable = details.results.filter((rule: any) => rule.state !== 'notApplicable')
    const addressed = applicable.filter((rule: any) => rule.state === 'addressed').length
    return `已核对 ${addressed}/${applicable.length} 项规则`
  }

  if (details && details.writeOutcome === 'saved' && Number.isSafeInteger(details.revision)) {
    return `已保存第 ${details.revision} 版`
  }
  return undefined
}

export function createChatEventHandler(options: {
  res: ServerResponse
  store: any
  documentId: string
  metrics: Record<string, any>
  evidence: Array<Record<string, any>>
  onActiveToolChange: (kind: 'template' | 'format', toolCallId: string | undefined) => void
}) {
  const { res, store, documentId, metrics, evidence, onActiveToolChange } = options
  const publicText = createPublicReplyText()
  // 缓存进行中工具的起始标签与入参，结束时保留上下文语义并生成可读详情
  const activeCalls = new Map<string, { label: string; args: Record<string, any>; category: ActivityCategory }>()
  const sendText = (delta: string) => {
    if (delta) sendSseEvent(res, 'text', { delta })
  }

  return async function handleSessionEvent(event: Record<string, any>): Promise<void> {
    if (event.type === 'message_end' && event.message?.role === 'assistant' && event.message.stopReason === 'toolUse') {
      sendSseEvent(res, 'reply_checkpoint', {})
      return
    }
    if (event.type === 'compaction_start') {
      sendSseEvent(res, 'status', { state: 'compacting', message: '正在整理会话上下文，已保存的文档不受影响' })
      return
    }
    if (event.type === 'compaction_end') {
      sendSseEvent(res, 'status', { state: 'running', message: '上下文整理结束，继续处理' })
      return
    }
    if (event.type === 'message_update') {
      const msgEvent = event.assistantMessageEvent
      if (msgEvent?.type === 'thinking_start' || msgEvent?.type === 'thinking_end') {
        sendSseEvent(res, 'reasoning_status', {
          index: msgEvent.contentIndex,
          state: msgEvent.type === 'thinking_start' ? 'running' : 'complete',
        })
      }
      if (msgEvent?.type === 'text_delta') sendText(publicText.push(msgEvent.delta))
      else if (msgEvent?.type === 'text_end') sendText(publicText.finish())
      return
    }
    if (event.type === 'tool_execution_start') {
      metrics.toolCalls++
      if (event.toolName === 'apply_template') onActiveToolChange('template', event.toolCallId)
      if (event.toolName === 'format_content') onActiveToolChange('format', event.toolCallId)
      const args = (event.args && typeof event.args === 'object' ? event.args : {}) as Record<string, any>
      const label = resolveStartLabel(event.toolName, args)
      const category = resolveToolCategory(event.toolName)
      if (event.toolCallId) {
        activeCalls.set(event.toolCallId, { label, args, category })
      }
      sendSseEvent(res, 'tool', {
        id: event.toolCallId,
        state: 'running',
        name: event.toolName,
        category,
        label,
        input: toolInputPreview(event.args),
      })
      return
    }
    if (event.type === 'tool_execution_end') {
      if (event.toolName === 'apply_template') onActiveToolChange('template', undefined)
      if (event.toolName === 'format_content') onActiveToolChange('format', undefined)

      const started = event.toolCallId ? activeCalls.get(event.toolCallId) : undefined
      if (event.toolCallId) activeCalls.delete(event.toolCallId)

      if (event.isError && event.toolName !== 'manage_checklist') {
        const reason = extractToolErrorText(event) || '工具执行失败'
        evidence.push({
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          isError: true,
          revision: (await store.metadata(documentId)).revision,
          reason: reason.slice(0, 2000),
        })
      }

      const args = started?.args ?? {}
      const category = started?.category ?? resolveToolCategory(event.toolName)
      const label = started?.label || TOOL_LABELS[event.toolName] || event.toolName

      sendSseEvent(res, 'tool', {
        id: event.toolCallId,
        state: event.isError ? 'error' : 'complete',
        name: event.toolName,
        category,
        label,
        summary: resolveEndSummary(event.toolName, args, Boolean(event.isError), event),
        details: buildToolDetailItems(event.toolName, args, event),
        output: toolOutputPreview(event),
      })
    }
  }
}
