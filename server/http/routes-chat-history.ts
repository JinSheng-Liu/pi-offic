import { parseUserMessage } from '../../shared/chat-user-message.ts'
import { retiredTemplateItems, templateTaskSummary } from '../document/templates/layout-template.ts'
import type { DocumentSessionEntry } from '../pi/pi.types.ts'
import { publicReplyText } from '../public-reply-text.ts'
import { currentChecklistItem, currentTaskGuidance, isClosedTaskItem } from '../task-lifecycle.ts'
import { readTaskResult } from '../task-result.ts'

export async function buildChatHistoryResponse(options: {
  id: string
  store: any
  activeTasks: Set<string>
  getSession: (id: string) => Promise<DocumentSessionEntry>
  documentForReopen: (id: string, task?: any) => Promise<Record<string, any>>
}) {
  const { id, store, activeTasks, getSession, documentForReopen } = options
  const entry = await getSession(id)
  const priorUserTexts: string[] = []
  const requestTemplates = new Map<string, any>()
  let pendingTemplate: Record<string, any> | undefined

  for (const branchEntry of entry.sessionManager.getBranch() as Array<Record<string, any>>) {
    if (branchEntry.type === 'custom' && branchEntry.customType === 'document-request-template') {
      pendingTemplate = branchEntry.data
    }
    if (branchEntry.type === 'message' && branchEntry.message.role === 'user') {
      const message = branchEntry.message
      const key =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part: any) => part.type === 'text')
              .map((part: any) => part.text)
              .join('')
      if (pendingTemplate && pendingTemplate.request === key) {
        requestTemplates.set(JSON.stringify([message.timestamp, key]), pendingTemplate.template)
      }
      pendingTemplate = undefined
    }
  }

  let internalVisual = false
  const rawMessages = (entry.sessionManager.buildSessionContext().messages as Array<Record<string, any>>)
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({
      role: message.role as string,
      timestamp: message.timestamp,
      toolTurn: message.role === 'assistant' && message.stopReason === 'toolUse',
      text:
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part: any) => part.type === 'text')
              .map((part: any) => part.text)
              .join(''),
    }))

  const grouped: Array<Record<string, any>> = []
  for (const message of rawMessages) {
    if (message.role === 'user') {
      internalVisual = /^\[宿主(?:视觉收尾|版面复核)：/u.test(message.text)
    }
    if (internalVisual) continue
    if (message.role === 'assistant') {
      message.text = publicReplyText(message.text)
    }
    const last = grouped.at(-1)
    if (message.role === 'user' && /^\[宿主任务检查：/u.test(message.text)) {
      while (grouped.at(-1)?.role === 'assistant' && !grouped.at(-1)!.updates?.length) {
        grouped.pop()
      }
      if (grouped.at(-1)?.role === 'assistant') grouped.at(-1)!.text = ''
    } else if (message.toolTurn && message.text.trim()) {
      const reply = last?.role === 'assistant' && !last.text ? last : { role: 'assistant', text: '', updates: [] }
      if (reply !== last) grouped.push(reply)
      reply.updates.push(message.text.trim())
    } else if (message.text) {
      if (message.role === 'assistant' && last?.role === 'assistant' && !last.text) {
        last.text = message.text
      } else {
        grouped.push(message)
      }
    }
  }

  const messages = grouped
    .map(({ timestamp, toolTurn: _toolTurn, ...message }) => {
      if (message.role !== 'user') return message
      const { text, template: legacyTemplate } = parseUserMessage(message.text, priorUserTexts)
      const template = requestTemplates.get(JSON.stringify([timestamp, message.text])) ?? legacyTemplate
      if (text) priorUserTexts.push(text)
      return template ? { ...message, text, template } : { ...message, text }
    })
    .filter((message) => message.text || message.updates?.length)

  const task = await readTaskResult(store.folder(id))
  const document = await documentForReopen(id, task)
  const { activeTask, closedTask, revision } = document

  const templateTask =
    task?.templateSnapshot &&
    (task.taskId === activeTask?.id ||
      (task.templateSnapshot.template.sample && task.state === 'complete' && task.currentRevision === revision))
      ? task
      : null

  const templateResult = templateTask?.templateSnapshot
    ? {
        taskId: templateTask.taskId,
        state: templateTask.state,
        currentRevision: templateTask.currentRevision,
        templateApplication: templateTask.templateApplication
          ? {
              ...templateTask.templateApplication,
              results:
                templateTask.templateApplication.results?.filter((item: any) => !retiredTemplateItems.has(item.id)) ??
                [],
            }
          : { ...templateTaskSummary(templateTask.templateSnapshot), rulesVerified: false },
      }
    : null

  const matchesTask = task && (task.taskId === activeTask?.id || task.taskId === closedTask?.id)
  let lastAssistant = messages.at(-1)
  if (matchesTask && lastAssistant?.role === 'user' && task.request?.trim().endsWith(lastAssistant.text)) {
    lastAssistant = { role: 'assistant', text: '' }
    messages.push(lastAssistant)
  }

  if (matchesTask && lastAssistant?.role === 'assistant' && task.checklist?.items.length) {
    lastAssistant.steps = task.checklist.items
      .map(currentChecklistItem)
      .filter((item: any) => item && !retiredTemplateItems.has(item.id.replace(/^template-/u, '')))
      .map((item: any) => ({
        id: `requirement-${item.id}`,
        category: 'checklist',
        state: item.state,
        label: item.label,
        detail: [...new Set([item.reason, item.question].filter(Boolean))].join('；'),
      }))
  }

  if (matchesTask && lastAssistant?.role === 'assistant') {
    lastAssistant.savedChanges = Boolean(
      (task.taskId === activeTask?.id ? activeTask.steps : task.committedRevisions)?.length,
    )
    if (activeTask && task.taskId === activeTask.id) {
      lastAssistant.status = activeTasks.has(id)
        ? '任务仍在运行'
        : activeTask.state === 'paused' || activeTask.state === 'running'
          ? '已暂停'
          : activeTask.state === 'failed'
            ? '未完成'
            : '部分完成'
      if (activeTask.state === 'failed') {
        lastAssistant.taskNote = task.error
      } else if (
        activeTask.state === 'partial' &&
        !templateTask &&
        !lastAssistant.taskNote &&
        !lastAssistant.steps?.some((item: any) => !isClosedTaskItem(item))
      ) {
        lastAssistant.taskNote = currentTaskGuidance(task)
      }
    } else if (closedTask?.id === task.taskId && closedTask.state === 'finished') {
      lastAssistant.status = task.templateApplication?.rulesVerified
        ? '模板已应用'
        : task.committedRevisions?.length
          ? '校排已完成'
          : '对话结束'
    }
  }

  return { messages, templateResult }
}
