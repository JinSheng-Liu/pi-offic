import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DocumentStore } from '../server/store.ts'
import { digest } from '../server/document/package.ts'
import { paragraphDocument } from './helpers/docx-fixture.ts'

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'single-draft-'))
  try {
    const store = new DocumentStore(root)
    const doc = await store.create('任务.docx', paragraphDocument(['正文']))
    await run(store, doc, root, store.folder(doc.id))
  } finally { await rm(root, { recursive:true, force:true }) }
}
const task = {id:'task-a', summary:'排版'}
const apply = (store, id, revision, size) => store.withTask(task, () => store.apply(id,revision,[{scope:'indices',indices:[0],font:{size}}]))
const settledFiles = ['metadata.json','working.docx']

test('a paused task resumes against its one temporary baseline; finishing releases it', () => fixture(async (store,{id},root,folder) => {
  const original = await store.bytes(id,1)
  await store.beginTask(id,1,task)
  assert.deepEqual((await readdir(folder)).sort(),settledFiles)
  await apply(store,id,1,14)
  const firstDownload = await store.bytes(id,2)
  await store.finishTask(id,task,{conversationState:'paused'})
  const restarted = new DocumentStore(root)
  assert.deepEqual(await restarted.taskStartBytes(await restarted.metadata(id),task.id),original)
  await restarted.beginTask(id,2,task,true)
  await apply(restarted,id,2,16)
  await restarted.finishTask(id,task,{conversationState:'complete',state:'complete',currentRevision:3})
  assert.equal((await restarted.metadata(id)).activeTask,null)
  await assert.rejects(()=>restarted.bytes(id,2),{status:409})
  assert.notDeepEqual(await restarted.bytes(id,3),firstDownload)
  assert.deepEqual((await readdir(folder)).sort(),settledFiles)
}))

test('manual save after pause keeps the new current file and invalidates the old task', () => fixture(async (store,{id},root,folder) => {
  await store.beginTask(id,1,task)
  await assert.rejects(()=>store.save(id,1,paragraphDocument(['不能抢占'])),{status:409})
  await apply(store,id,1,14)
  await store.finishTask(id,task,{conversationState:'failed'})
  const newDraft = Buffer.from(paragraphDocument(['后来手编']))
  const reopened = new DocumentStore(root)
  assert.equal((await reopened.save(id,2,newDraft)).activeTask,null)
  await assert.rejects(()=>reopened.beginTask(id,3,task,true),{status:409})
  assert.deepEqual(await reopened.bytes(id,3),newDraft)
  assert.deepEqual((await readdir(folder)).sort(),settledFiles)
}))

test('failed staging leaves the last committed bytes and metadata untouched', () => fixture(async (store,{id},root,folder) => {
  const before = await store.bytes(id,1)
  await mkdir(join(folder,'.working-commit.json')) // Force the journal publication to fail before document replacement.
  await assert.rejects(()=>store.save(id,1,paragraphDocument(['不该提交'])))
  assert.deepEqual(await readFile(join(folder,'working.docx')),before)
  await rm(join(folder,'.working-commit.json'),{recursive:true})
  const reopened = new DocumentStore(root)
  assert.deepEqual(await reopened.bytes(id,1),before)
  assert.deepEqual((await readdir(folder)).sort(),settledFiles)
}))

for (const phase of ['before-replace','after-replace','after-metadata','unknown']) {
  test(`restart reconciles working commit: ${phase}`, () => fixture(async (store,meta,root,folder) => {
    const oldBytes = await store.bytes(meta.id,1)
    const newBytes = Buffer.from(paragraphDocument(['下一份已验证候选稿']))
    const next = {...meta, revision:2, current:{...meta.current,hash:digest(newBytes)}}
    await writeFile(join(folder,'.working-next'),newBytes)
    await writeFile(join(folder,'.metadata-next'),JSON.stringify(next,null,2))
    await writeFile(join(folder,'.working-commit.json'),JSON.stringify({before:meta.current.hash,next}))
    if (phase !== 'before-replace') await rename(join(folder,'.working-next'),join(folder,'working.docx'))
    if (phase === 'unknown') await writeFile(join(folder,'working.docx'),'unknown bytes')
    if (phase === 'after-metadata') await rename(join(folder,'.metadata-next'),join(folder,'metadata.json'))
    const reopened = new DocumentStore(root)
    if (phase === 'unknown') {
      await assert.rejects(()=>reopened.bytes(meta.id),{status:422})
      assert.equal(await readFile(join(folder,'working.docx'),'utf8'),'unknown bytes')
      return
    }
    const expected = phase === 'before-replace' ? 1 : 2
    const snapshots = await Promise.all(Array.from({length:4},()=>reopened.readSnapshot(meta.id,expected)))
    for (const snapshot of snapshots) assert.deepEqual(snapshot.bytes,expected===1 ? oldBytes : newBytes)
    assert.deepEqual((await readdir(folder)).sort(),settledFiles)
  }))
}

test('missing or damaged working file is rejected, never silently rebuilt from a task baseline', () => fixture(async (store,{id},root,folder) => {
  await store.beginTask(id,1,task)
  await apply(store,id,1,14)
  await rm(join(folder,'working.docx'))
  await assert.rejects(()=>store.bytes(id),{status:422})
  assert.ok((await readdir(folder)).includes('.task-baseline'))
}))

test('restart clears orphan staging files without exposing a candidate as the current draft', () => fixture(async (store,{id},root,folder) => {
  const before = await store.bytes(id,1)
  for (const name of ['.working-next','.metadata-next','.working-commit.json.tmp','.task-baseline.tmp','metadata.json.tmp']) {
    await writeFile(join(folder,name),'interrupted staging')
  }
  assert.deepEqual(await new DocumentStore(root).bytes(id,1),before)
  assert.deepEqual((await readdir(folder)).sort(),settledFiles)
}))

test('discarding an unstarted task preserves the draft and cannot close a different task', () => fixture(async (store, {id}, _root, folder) => {
  const original = await store.bytes(id, 1)
  await store.beginTask(id, 1, task)
  assert.equal((await store.discardUnstartedTask(id, 1, 'another-task')).activeTask.id, task.id)
  assert.equal((await store.discardUnstartedTask(id, 1, task.id, () => true)).activeTask.id, task.id)
  const checkpoint = join(folder, 'last-task.json')
  await writeFile(checkpoint, JSON.stringify({ taskId: task.id }))
  assert.equal((await store.discardUnstartedTask(id, 1, task.id)).activeTask.id, task.id)
  await rm(checkpoint)
  assert.equal((await store.discardUnstartedTask(id, 1, task.id)).activeTask, null)
  assert.deepEqual(await store.bytes(id, 1), original)
  await store.beginTask(id, 1, { id: 'next-task' })
}))
