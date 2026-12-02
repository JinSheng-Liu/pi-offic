import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { unpack, xml, W, canonical } from '../server/document/package.mjs'
import { format } from '../server/document/format.mjs'
import { auditPlan } from '../server/document/tasks/plan-audit.mjs'
import { noteFixture } from './helpers/note-fixture.mjs'
import { auditStructures, noteFormatTargets } from '../server/document/tasks/structural-audit.mjs'

for(const kind of ['footnote','endnote'])test(`${kind} formatting preserves references, separator, other story and text`,async()=>{
  const source=noteFixture()
  const op={scope:'notes',kind,font:{name:'宋体',latinName:'Arial',size:9},paragraph:{alignment:'Left',spaceAfter:0,lineSpacingMultiple:1}}
  const audit=bytes=>auditPlan(bytes,[{label:'注释格式',operations:[op]}])
  assert.equal((await audit(source)).planTargetsVerified,false)
  const {bytes}=await format(source,[op])
  assert.equal((await audit(bytes)).planTargetsVerified,true)
  const before=unpack(source), after=unpack(bytes), path=`word/${kind}s.xml`
  for(const name of Object.keys(before).filter(name=>name!==path))assert.deepEqual(after[name],before[name])
  const original=xml(before[path]), saved=xml(after[path]), [separator,note]=saved.getElementsByTagNameNS(W,kind)
  assert.equal(canonical(separator),canonical(original.getElementsByTagNameNS(W,kind)[0]))
  assert.equal(note.textContent,`${kind} content`)
  const [mark,run]=note.getElementsByTagNameNS(W,'r')
  assert.equal(canonical(mark),canonical(original.getElementsByTagNameNS(W,'r')[1]))
  assert.equal(run.getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val'),'18')
  assert.equal(run.getElementsByTagNameNS(W,'b').length,1)
  assert.equal(note.getElementsByTagNameNS(W,'spacing')[0].getAttributeNS(W,'after'),'0')
  assert.equal((await format(bytes,[op])).hasChanges,false)
})

test('complex note is rejected rather than partially formatted',async()=>{
  await assert.rejects(format(noteFixture({complex:true}),[{scope:'notes',kind:'footnote',font:{size:9}}]),/复杂|不支持/u)
})

test('only the note with the specified internal ID is formatted, even with a complex neighbor',async()=>{
  const source=noteFixture({complex:true,second:true})
  const op={scope:'notes',kind:'footnote',noteId:'7',font:{size:9},paragraph:{spaceAfter:0}}
  const {bytes}=await format(source,[op])
  const before=unpack(source), after=unpack(bytes)
  const nodes=parts=>[...xml(parts['word/footnotes.xml']).getElementsByTagNameNS(W,'footnote')]
  assert.deepEqual(nodes(after).slice(0,2).map(node=>canonical(node)),nodes(before).slice(0,2).map(node=>canonical(node)))
  assert.equal(nodes(after)[2].getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val'),'18')
  for(const path of Object.keys(before).filter(path=>path!=='word/footnotes.xml'))assert.deepEqual(after[path],before[path])
  const audit=operation=>auditPlan(bytes,[{label:'定点脚注',operations:[operation]}])
  assert.equal((await audit(op)).planTargetsVerified,true)
  for(const noteId of ['1','2','-1']){
    assert.equal((await audit({...op,noteId})).planTargetsVerified,false)
    await assert.rejects(format(source,[{...op,noteId}]),/复杂|注释|编号/u)
  }
  assert.equal((await format(bytes,[op])).hasChanges,false)
})

test('a targeted endnote is isolated from the footnote with the same ID',async()=>{
  const source=noteFixture(), op={scope:'notes',kind:'endnote',noteId:'1',font:{size:13}}
  const {bytes}=await format(source,[op])
  const before=unpack(source), after=unpack(bytes)
  for(const path of Object.keys(before).filter(path=>path!=='word/endnotes.xml'))assert.deepEqual(after[path],before[path])
  const audit=operation=>auditPlan(bytes,[{label:'定点尾注',operations:[operation]}])
  assert.equal((await audit(op)).planTargetsVerified,true)
  assert.equal((await audit({...op,kind:'footnote'})).planTargetsVerified,false)
})

test('a note with multiple document references cannot be selected by ID',async()=>{
  const parts=unpack(noteFixture({second:true}))
  parts['word/document.xml']=Buffer.from(Buffer.from(parts['word/document.xml']).toString('utf8')
    .replace('</w:p>','<w:r><w:footnoteReference w:id="7"/></w:r></w:p>'))
  await assert.rejects(format(zipSync(parts),[{scope:'notes',kind:'footnote',noteId:'7',font:{size:9}}]),/唯一的正文引用/u)
})

test('a literal fragment beyond the preview excerpt selects just one note',async()=>{
  const parts=unpack(noteFixture({second:true,complex:true}))
  const path='word/footnotes.xml', fragment='来源：年度报告。'
  const word=Buffer.from(parts[path]).toString('utf8').replace('adjacent note',`${'甲'.repeat(300)}${fragment}`)
  const fixture=text=>zipSync({...parts,[path]:Buffer.from(text)})
  const op={scope:'notes',kind:'footnote',noteText:fragment,font:{size:9}}
  const {bytes}=await format(fixture(word),[op]), saved=unpack(bytes)
  const notes=data=>[...xml(data[path]).getElementsByTagNameNS(W,'footnote')]
  assert.equal(canonical(notes(saved)[1]),canonical(notes(unpack(fixture(word)))[1]))
  assert.equal(notes(saved)[2].getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val'),'18')
  const audit=bytes=>auditPlan(bytes,[{label:'按原文定位',operations:[op]}])
  assert.equal((await audit(bytes)).planTargetsVerified,true)
  const targets=await noteFormatTargets(`脚注包含“${fragment}”正文：字号9磅。`,()=>fixture(word))
  assert.equal(targets.length,1)
  assert.equal((await auditStructures(bytes,targets))[0].passed,true)
  const moved=fixture(Buffer.from(saved[path]).toString('utf8').replace(/(<w:footnote w:id=")(1|7)(")/gu,
    (_,start,id,end)=>`${start}${id==='1'?'7':'1'}${end}`))
  assert.equal((await audit(moved)).planTargetsVerified,true)
  const changed=(await auditStructures(moved,targets))[0]
  assert.equal(changed.passed,false)
  assert.match(changed.reason,/目标|已改变/u)
  const duplicate=fixture(word.replace('footnote content',fragment))
  await assert.rejects(format(duplicate,[op]),/匹配多条/u)
  assert.equal((await audit(fixture(Buffer.from(saved[path]).toString('utf8').replace('footnote content',fragment)))).planTargetsVerified,false)
  await assert.rejects(format(fixture(word),[{...op,noteText:'不存在的原文'}]),/未找到/u)
  await assert.rejects(format(fixture(word),[{...op,noteId:'7'}]),/不能同时/u)
})
