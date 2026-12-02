import assert from 'node:assert/strict'
import test from 'node:test'
import {createEvidenceRevalidator} from '../server/task-coordinator.mjs'
import {auditPlanInspection} from '../server/document/tasks/plan-audit.mjs'
import {digest} from '../server/document/package.mjs'

const bytes=Buffer.from('saved candidate')
const data={paragraphs:[{index:0,text:'',font:{}},{index:1,text:'题注',font:{size:12}}]}
const operations=[{label:'字号',operations:[{scope:'indices',indices:[1],font:{size:12}}]}]
const plan=()=>({currentRevision:1,steps:[{state:'committed'}],operations:[{label:'字号',operations:[{scope:'indices',indices:[0],font:{size:12}}]}],
  repairBinding:{revision:2,hash:digest(bytes),operations:structuredClone(operations),targetHash:auditPlanInspection(data,operations).targetHash}})
const reader=(steps=[],readBytes=async()=>bytes)=>createEvidenceRevalidator({id:'test',store:{metadata:async()=>({activeTask:{steps}}),bytes:readBytes},readInspection:async()=>data})

test('bound repair operations revalidate without rewriting historical operations',async()=>{
  const value=plan(),original=structuredClone(value)
  const [result]=await reader().plans([value],2)
  assert.equal(result.audit.planTargetsVerified,true)
  assert.deepEqual(value,original)
  assert.deepEqual(result.operations,original.operations)
  assert.equal(result.currentRevision,1)
})

test('repair evidence rejects wrong hashes, targets and structural changes',async()=>{
  for(const change of [p=>p.repairBinding.hash='0'.repeat(64),p=>p.repairBinding.targetHash='wrong',p=>delete p.repairBinding.targetHash,p=>p.repairBinding.operations={}]) {
    const value=plan();change(value)
    assert.equal((await reader().plans([value],2))[0].audit.planTargetsVerified,false)
  }
  assert.equal((await reader([{revision:3,indicesPreserved:false}]).plans([plan()],3))[0].audit.planTargetsVerified,false)
  assert.equal((await reader([{revision:3,indicesPreserved:true}]).plans([plan()],3))[0].audit.planTargetsVerified,false)
  assert.equal((await reader([{revision:3,indicesPreserved:true}],async(_id,revision)=>revision===2?Buffer.from('foreign'):bytes).plans([plan()],3))[0].audit.planTargetsVerified,false)
})
