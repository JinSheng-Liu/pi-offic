import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { buildResumeContext } from '../../task-coordinator.ts'
import { budgetDocumentContext } from '../context-budget.ts'
import type { DocumentTaskState } from '../pi.types.ts'
import { formatSkillDirectoryHint, listDomainSkills } from '../prompt-loader.ts'
import { buildTemplatePromptContext } from '../task-guidance.ts'

const CWD_LINE_PATTERN = /\nCurrent working directory: .*$/u

export interface DocxContextExtensionOptions {
  getTask: () => DocumentTaskState | undefined
  includeSkillDirectory?: boolean
}

function buildTaskSnapshotMessage(task: DocumentTaskState): string {
  return buildResumeContext({
    requests: task.requests,
    commits: task.commits,
    checklist: task.checklist,
    revision: task.currentRevision,
    mode: task.intent.mode,
    template: buildTemplatePromptContext(task.template),
    selection: task.promptSelection,
    pageNumbers: task.pageRules?.map(({ index, expected }) => ({ index, ...expected })),
  })
}

export function createDocxContextExtension(options: DocxContextExtensionOptions): ExtensionFactory {
  const skillHint = options.includeSkillDirectory === false ? '' : formatSkillDirectoryHint(listDomainSkills())

  return (pi: ExtensionAPI) => {
    pi.on('before_agent_start', (event) => {
      const cleanedPrompt = event.systemPrompt.replace(CWD_LINE_PATTERN, '').trimEnd()
      const task = options.getTask()
      const parts = [cleanedPrompt]

      if (skillHint && task?.activeTools?.has('read_context')) {
        parts.push(skillHint)
      }
      if (task?.guidance) {
        parts.push(`[当前任务指引]\n${task.guidance}`)
      }

      return { systemPrompt: parts.join('\n\n') }
    })

    pi.on('context', async (event) => {
      const budgeted = await budgetDocumentContext(event.messages as Array<Record<string, any>>)
      const task = options.getTask()
      if (!task) {
        return { messages: budgeted as any }
      }

      const snapshotText = buildTaskSnapshotMessage(task)
      const snapshotMessage = {
        role: 'user',
        content: snapshotText,
        timestamp: Date.now(),
      }

      const nextMessages = budgeted.slice()
      const lastUserIndex = nextMessages.findLastIndex((message) => message.role === 'user')
      const insertAt = lastUserIndex >= 0 ? lastUserIndex : nextMessages.length
      nextMessages.splice(insertAt, 0, snapshotMessage)

      return { messages: nextMessages as any }
    })
  }
}
