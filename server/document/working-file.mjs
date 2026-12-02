import { readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicReplace } from '../atomic-replace.mjs'
import { digest, problem } from './package.mjs'

export const workingFile = 'working.docx'
export const workingSchema = 'single-working-document'
const candidateFile = '.working-next'
const journalFile = '.working-commit.json'
const metadataCandidate = '.metadata-next'
const hashPattern = /^[a-f0-9]{64}$/

export async function atomicWrite(folder, file, bytes) {
  const temporary = join(folder, `${file}.tmp`)
  try {
    await writeFile(temporary, bytes, { flag: 'wx', flush: true })
    await atomicReplace(temporary, join(folder, file))
  } finally { await rm(temporary, { force: true }).catch(() => {}) }
}

export async function readWorkingFile(folder, hash) {
  const bytes = await readFile(join(folder, workingFile)).catch(error => {
    if (error.code === 'ENOENT') throw problem('当前工作稿缺失', 422)
    throw error
  })
  if (digest(bytes) !== hash) throw problem('当前工作稿与提交记录不一致', 422)
  return bytes
}

async function clearCommit(folder) {
  await rm(join(folder, candidateFile), { force: true })
  await rm(join(folder, metadataCandidate), { force: true })
  await rm(join(folder, journalFile), { force: true })
}

// A short-lived journal binds the DOCX replacement to its metadata. It never contains old DOCX bytes.
export async function recoverWorkingCommit(folder, meta) {
  // This runs under the per-document file lock, before any new write.
  for (const file of [journalFile, 'metadata.json']) await rm(join(folder, `${file}.tmp`), { force: true })
  const pending = await readFile(join(folder, journalFile), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (pending === null) {
    await rm(join(folder, candidateFile), { force: true })
    await rm(join(folder, metadataCandidate), { force: true })
    return meta
  }
  let record
  try { record = JSON.parse(pending) } catch { throw problem('工作稿提交记录损坏', 422) }
  const next = record?.next
  if (!hashPattern.test(record?.before) || !hashPattern.test(next?.current?.hash) || record.before === next.current.hash ||
    next.schema !== workingSchema || next.id !== meta.id || !next.current.validation ||
    !((record.before === meta.current.hash && next.revision === meta.revision + 1) ||
      (next.current.hash === meta.current.hash && next.revision === meta.revision))) {
    throw problem('工作稿提交记录无效', 422)
  }
  if (meta.current.hash === record.before) {
    const bytes = await readFile(join(folder, workingFile)).catch(error => {
      if (error.code === 'ENOENT') throw problem('当前工作稿缺失，无法恢复提交', 422)
      throw error
    })
    const actual = digest(bytes)
    if (actual === next.current.hash) {
      const serialized = JSON.stringify(next, null, 2)
      const staged = await readFile(join(folder, metadataCandidate), 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (staged === serialized) await atomicReplace(join(folder, metadataCandidate), join(folder, 'metadata.json'))
      else await atomicWrite(folder, 'metadata.json', serialized)
      meta = next
    } else if (actual !== record.before) throw problem('无法确认工作稿提交状态', 422)
  } else await readWorkingFile(folder, next.current.hash)
  await clearCommit(folder)
  return meta
}

export async function publishWorkingFile(folder, previous, next, bytes) {
  if (previous.current.hash === next.current.hash) throw Error('不能重复提交相同工作稿')
  try {
    await writeFile(join(folder, candidateFile), bytes, { flag: 'wx', flush: true })
    await writeFile(join(folder, metadataCandidate), JSON.stringify(next, null, 2), { flag: 'wx', flush: true })
    await atomicWrite(folder, journalFile, JSON.stringify({ before: previous.current.hash, next }))
    await atomicReplace(join(folder, candidateFile), join(folder, workingFile))
    await atomicReplace(join(folder, metadataCandidate), join(folder, 'metadata.json'))
    await clearCommit(folder)
  } catch (error) {
    const recovered = await recoverWorkingCommit(folder, previous).catch(() => null)
    if (recovered?.revision !== next.revision) throw error
  }
}
