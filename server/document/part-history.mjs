import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { zipSync, gzipSync, gunzipSync } from 'fflate'
import { unpack, digest, problem } from './package.mjs'
import { atomicReplace } from '../atomic-replace.mjs'

// Immutable, content-addressed parts are durable before the metadata pointer moves.
// Working DOCX files are disposable materializations of this manifest.
export async function captureParts(folder, bytes, previous = {}) {
  const directory = join(folder, 'parts')
  await mkdir(directory, { recursive: true })
  const manifest = {}
  for (const [name, content] of Object.entries(unpack(bytes))) {
    const hash = digest(content)
    manifest[name] = hash
    if (previous[name] === hash) continue
    const path = join(directory, `${hash}.gz`)
    const existing = await readFile(path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing) {
      if (digest(gunzipSync(existing)) !== hash) throw problem('文档回溯部件校验失败', 422)
      continue
    }
    const temporary = join(directory, `${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, gzipSync(content), { flag: 'wx', flush: true })
      await atomicReplace(temporary, path)
    } finally {
      await rm(temporary, { force:true }).catch(() => {})
    }
  }
  return manifest
}

export async function materializeParts(folder, manifest) {
  const parts = Object.create(null)
  for (const [name, hash] of Object.entries(manifest)) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw problem('回溯记录中的部件标识无效', 422)
    let bytes
    try { bytes = gunzipSync(await readFile(join(folder, 'parts', `${hash}.gz`))) }
    catch { throw problem('回溯部件已损坏或缺失', 422) }
    if (digest(bytes) !== hash) throw problem('回溯部件已损坏或缺失', 422)
    parts[name] = bytes
  }
  const bytes = Buffer.from(zipSync(parts, { mtime: new Date(2000, 0, 1) }))
  unpack(bytes)
  return bytes
}

export function changedParts(before = {}, after = {}) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(name => before[name] !== after[name])
}
