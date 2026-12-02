import { readdir, stat } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { readTaskResult } from './task-result.mjs'

const day = 24 * 60 * 60 * 1000

export async function removeExpiredSamples({ store, templates, unchanged, now = Date.now() }) {
  const folder = join(store.root, 'template-sources')
  const files = await readdir(folder, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const old = []
  for (const file of files) {
    if (!file.isFile() || !/^[a-f0-9]{64}\.docx$/u.test(file.name)) continue
    const path = join(folder, file.name)
    if ((await stat(path)).mtimeMs <= now - day) old.push({ path, hash: file.name.slice(0, -5) })
  }
  if (!old.length) return 0
  const { documents, unavailable } = await store.list()
  if (unavailable.length) return 0
  const references = new Set((await templates.list()).map(template => template.frontMatterSource))
  for (const document of documents) {
    if (!document.activeTask) continue
    const task = await readTaskResult(store.folder(document.id))
    if (task?.taskId !== document.activeTask.id) return 0
    references.add(task.templateSnapshot?.frontMatterSource)
  }
  if (!unchanged()) return 0
  let removed = 0
  for (const item of old) {
    if (references.has(item.hash)) continue
    rmSync(item.path, { force: true })
    removed++
  }
  return removed
}
