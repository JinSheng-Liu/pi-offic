import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {paragraphDocument} from '../test/helpers/docx-fixture.mjs'
import {format,inspect} from '../server/engine.mjs'
const directory=await mkdtemp(join(tmpdir(),'pi-docx-engine-'))
try {
  const source=paragraphDocument(['格式测试标题 DOCX Studio','正文保持原样：中文 English 123。'])
  const original=await format(source,[{scope:'indices',indices:[1],font:{size:11,italic:true}}])
  const before=await inspect(original.bytes)
  const originalPath=join(directory,'engine-original.docx'),resultPath=join(directory,'engine-formatted.docx')
  await writeFile(originalPath,original.bytes)
  const result=await format(original.bytes,[{scope:'indices',indices:[0],font:{bold:true,size:18},paragraph:{alignment:'Centered'}}])
  await writeFile(resultPath,result.bytes)
  const after=await inspect(await readFile(resultPath))
  assert.deepEqual(after.paragraphs.map(p=>p.text),before.paragraphs.map(p=>p.text))
  assert.equal(after.paragraphs[0].font.bold,true)
  assert.equal(after.paragraphs[0].font.size,18)
  assert.equal(after.paragraphs[0].paragraph.alignment,'Centered')
  assert.deepEqual(after.paragraphs[1],before.paragraphs[1])
  assert.deepEqual(await readFile(originalPath),original.bytes)
  console.log(JSON.stringify({status:'passed',engine:'OOXML',paragraphs:after.paragraphs.length,textPreserved:true,targetFormattingVerified:true,untouchedFormattingVerified:true,originalUnchanged:true,limitation:'合成夹具；未验证 Word/WPS 页面视觉效果'},null,2))
} finally {
  await rm(directory,{recursive:true,force:true})
}
