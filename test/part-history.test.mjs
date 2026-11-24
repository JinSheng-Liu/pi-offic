import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocumentStore } from '../server/store.mjs'
import { unpack, digest } from '../server/document/package.mjs'
import { paragraphDocument } from './helpers/docx-fixture.mjs'

test('working document keeps every step reversible without per-step DOCX files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'part-history-'))
  try {
    const store = new DocumentStore(root)
    const doc = await store.create('回溯.docx', paragraphDocument(['第一段', '第二段']))
    const task = { id: 'task', summary: '统一格式', startRevision: 1 }
    await store.withTask(task, () => store.apply(doc.id, 1, [{ scope: 'indices', indices: [0], font: { size: 14 } }]))
    const first = unpack(await store.bytes(doc.id, 2))
    await store.withTask(task, () => store.apply(doc.id, 2, [{ scope: 'indices', indices: [1], font: { size: 16 } }]))
    const restarted = new DocumentStore(root)
    const old = unpack(await restarted.bytes(doc.id, 2))
    assert.equal(digest(old['word/document.xml']), digest(first['word/document.xml']))
    await restarted.restore(doc.id, 3, 2)
    const restored = unpack(await restarted.bytes(doc.id))
    assert.equal(digest(restored['word/document.xml']), digest(first['word/document.xml']))
    assert.deepEqual((await readdir(store.folder(doc.id))).filter(name => name.endsWith('.docx')).sort(), ['original.docx', 'working.docx'])
    await writeFile(join(store.folder(doc.id), 'working.docx'), 'interrupted save')
    const recovered = unpack(await restarted.bytes(doc.id))
    assert.equal(digest(recovered['word/document.xml']), digest(first['word/document.xml']))
    const meta = await restarted.metadata(doc.id)
    assert.equal(meta.versions.length, 4)
    assert.equal(meta.versions[1].parts['word/styles.xml'], meta.versions[2].parts['word/styles.xml'])
  } finally { await rm(root, { recursive: true, force: true }) }
})
