import assert from 'node:assert/strict'
import test from 'node:test'
import {createFullFormatTask} from '../server/full-format-task.mjs'
import {floatingPictureFixture} from './helpers/floating-picture-fixture.mjs'
import {digest} from '../server/document/package.mjs'
import {fullFormatPackageHash} from '../server/document/tasks/full-format.mjs'

const bytes=floatingPictureFixture()
const hash=digest(bytes)
const manifest={schema:2,startRevision:1,startHash:'frozen',groups:[],uncertain:[],unresolved:[]}

function recovery(change={}) {
  const proof={revision:2,hash,packageHash:fullFormatPackageHash(bytes),coveragePassed:true,
    preservation:{passed:true},groups:[],structures:[],...change}
  const meta={revision:2,current:{hash,validation:{fullFormatReceipt:{startHash:'frozen',verification:proof}}}}
  const saved={manifest:structuredClone(manifest)}
  const task=createFullFormatTask({store:{metadata:async()=>meta,bytes:async()=>bytes},id:'test',
    task:{id:'task',startRevision:1},checklist:{items:[]},saved,persist:async()=>{}})
  return {task,saved}
}

test('full-format recovery requires exact saved hash when the receipt contains one',async()=>{
  const current=recovery()
  await current.task.recheck()
  assert.equal(current.saved.verification.hash,hash)
  for(const wrong of ['0'.repeat(64),'',null]) {
    const stale=recovery({hash:wrong})
    await assert.rejects(stale.task.recheck(),{status:409})
    assert.equal(stale.saved.verification,undefined)
  }
})

test('legacy receipt without file hash still requires matching package hash',async()=>{
  const legacy=recovery({hash:undefined})
  await legacy.task.recheck()
  assert.equal(legacy.saved.verification.coveragePassed,true)
  await assert.rejects(recovery({hash:undefined,packageHash:'foreign'}).task.recheck(),{status:409})
})
