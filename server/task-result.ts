import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicReplace } from './atomic-replace.ts'

async function writeResult(folder: string, fileName: string, result: unknown): Promise<void> {
  const temporaryPath = join(folder, `task-${randomUUID()}.tmp`)
  await writeFile(temporaryPath, JSON.stringify(result, null, 2), { encoding: 'utf8', flag: 'wx' })
  await atomicReplace(temporaryPath, join(folder, fileName))
}

async function readResult(folder: string, fileName: string): Promise<any> {
  try {
    return JSON.parse(await readFile(join(folder, fileName), 'utf8'))
  } catch (error: any) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export async function saveTaskResult(folder: string, result: unknown): Promise<void> {
  await writeResult(folder, 'last-task.json', result)
}

export async function readTaskResult(folder: string): Promise<any> {
  return readResult(folder, 'last-task.json')
}

export function taskResult(
  state: string,
  startRevision: number,
  currentRevision: number,
  commits: Array<{ revision: number; summary: string }>,
  error?: string,
  plans: unknown[] = [],
): Record<string, any> {
  const conversationState = state
  const normalizedState = state === 'complete' && commits.length ? 'partial' : state
  const guidance =
    conversationState === 'complete'
      ? '本轮对话已结束；已提交修改不代表整份需求验收通过。请核对执行清单、未完成项目和页面效果。'
      : commits.length
        ? '已提交的修改保留在工作稿。继续前请核对当前稿，仅处理未完成项。'
        : '本轮没有提交修改。继续前仍需核对当前稿。'

  return {
    state: normalizedState,
    conversationState,
    plans,
    startRevision,
    currentRevision,
    committedRevisions: commits.map((commit) => ({ revision: commit.revision, summary: commit.summary })),
    requirementsVerified: false,
    finishedAt: new Date().toISOString(),
    ...(error ? { error } : {}),
    guidance,
  }
}
