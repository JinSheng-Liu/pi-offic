import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { removeExpiredSamples } from '../server/sample-retention.mjs'
import { acquireWorkspaceLock } from '../server/workspace-lock.mjs'

test('the workspace lock rejects a second owner and is reusable after close', async () => {
  const root = await mkdtemp(join(tmpdir(),'studio-lock-'))
  try {
    const release = acquireWorkspaceLock(root)
    try { assert.throws(() => acquireWorkspaceLock(root), /另一实例/u) }
    finally { release() }
    acquireWorkspaceLock(root)()
  } finally { await rm(root, { recursive:true,force:true }) }
})

test('the native workspace lock survives until its owner process is terminated', { timeout: 10000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'studio-lock-process-'))
  const moduleUrl = new URL('../server/workspace-lock.mjs', import.meta.url).href
  const program = [
    'const { acquireWorkspaceLock } = await import(process.argv[1])',
    'acquireWorkspaceLock(process.argv[2])',
    "console.log('locked')",
    'setInterval(() => {}, 1000)',
  ].join(';')
  const owner = spawn(process.execPath, ['--input-type=module', '-e', program, moduleUrl, root], { windowsHide: true })
  const exited = once(owner, 'exit')
  try {
    const ready = once(owner.stdout, 'data').then(([message]) => assert.equal(message.toString().trim(), 'locked'))
    await Promise.race([ready, exited.then(() => { throw new Error('锁持有进程提前退出') })])
    assert.throws(() => acquireWorkspaceLock(root), /另一实例/u)
    owner.kill('SIGKILL')
    await exited
    acquireWorkspaceLock(root)()
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL')
    await exited
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('sample cleanup preserves the library, resumable tasks and recent uploads', async () => {
  const root = await mkdtemp(join(tmpdir(),'studio-samples-'))
  try {
    const folder = join(root,'template-sources')
    const taskFolder = join(root,'doc')
    await mkdir(folder)
    await mkdir(taskFolder)
    const [recent, library, paused, unused] = ['a','b','c','d'].map(letter=>letter.repeat(64))
    for (const hash of [recent, library, paused, unused]) {
      const file = join(folder,hash+'.docx')
      await writeFile(file,'fixture')
      if (hash !== recent) await utimes(file, new Date(0), new Date(0))
    }
    await writeFile(join(taskFolder,'last-task.json'),JSON.stringify({taskId:'pause',templateSnapshot:{frontMatterSource:paused}}))
    const store = {root,folder:()=>taskFolder,list:async()=>({documents:[{id:'doc',activeTask:{id:'pause'}}],unavailable:[]})}
    const templates = {list:async()=>[{frontMatterSource:library}]}
    assert.equal(await removeExpiredSamples({store,templates,unchanged:()=>false}),0)
    assert.equal(await removeExpiredSamples({store,templates,unchanged:()=>true}),1)
    assert.equal(await removeExpiredSamples({store,templates,unchanged:()=>true}),0)
  } finally { await rm(root,{recursive:true,force:true}) }
})
