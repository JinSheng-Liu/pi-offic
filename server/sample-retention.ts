import { rmSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readTaskResult } from './task-result.ts'

const ONE_DAY_MS = 24 * 60 * 60 * 1000

export interface RemoveExpiredSamplesOptions {
  store: {
    root: string
    list(): Promise<{ documents: Array<Record<string, any>>; unavailable: unknown[] }>
    folder(id: string): string
  }
  templates: {
    list(): Promise<Array<Record<string, any>>>
  }
  unchanged: () => boolean
  now?: number
}

export async function removeExpiredSamples({
  store,
  templates,
  unchanged,
  now = Date.now(),
}: RemoveExpiredSamplesOptions): Promise<number> {
  const folder = join(store.root, 'template-sources')
  const files = await readdir(folder, { withFileTypes: true }).catch((error: any) => {
    if (error.code === 'ENOENT') return []
    throw error
  })

  const expired: Array<{ path: string; hash: string }> = []
  for (const file of files) {
    if (!file.isFile() || !/^[a-f0-9]{64}\.docx$/u.test(file.name)) continue
    const filePath = join(folder, file.name)
    if ((await stat(filePath)).mtimeMs <= now - ONE_DAY_MS) {
      expired.push({ path: filePath, hash: file.name.slice(0, -5) })
    }
  }
  if (!expired.length) return 0

  const { documents, unavailable } = await store.list()
  if (unavailable.length) return 0

  const references = new Set<string | undefined>(
    (await templates.list()).map((template) => template.frontMatterSource),
  )
  for (const document of documents) {
    if (!document.activeTask) continue
    const task = await readTaskResult(store.folder(document.id))
    if (task?.taskId !== document.activeTask.id) return 0
    references.add(task.templateSnapshot?.frontMatterSource)
  }

  if (!unchanged()) return 0

  let removed = 0
  for (const item of expired) {
    if (references.has(item.hash)) continue
    rmSync(item.path, { force: true })
    removed++
  }
  return removed
}
