import {writeFile,mkdir} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {readOoxmlDocument} from '../server/document/ooxml-reader.mjs'
import {DocumentStore} from '../server/store.mjs'
import {format,inspect,unpack,digest} from '../server/engine.mjs'
const id=process.argv[2]
assert.ok(id,'用法：node scripts/fix-leading-tab-indent.mjs <document-id>')
const store=new DocumentStore(process.env.PI_DOCX_DATA_DIR || 'data/documents')
const metadata=await store.metadata(id)
const source=await store.bytes(id,metadata.revision)
const body=readOoxmlDocument(source)
const targets=body.paragraphs.flatMap((p,index)=>{
  const beginsWithTab=p.text.startsWith('\t')
  const first=p.firstLineIndent,left=p.leftIndent
  return beginsWithTab&&p.styleId==='Normal'&&/^\t[^\s（(]/u.test(p.text)&&first>0&&left===0?[{index,text:p.text.slice(0,55),first,left}]:[]
})
assert.ok(targets.length)
const output=await format(source,[{scope:'indices',indices:targets.map(t=>t.index),paragraph:{firstLineIndent:0}}])
const before=await inspect(source),after=await inspect(output.bytes)
assert.deepEqual(after.paragraphs.map(p=>p.text),before.paragraphs.map(p=>p.text))
for(const {index} of targets){assert.equal(after.paragraphs[index].paragraph.firstLineIndent,0);assert.equal(after.paragraphs[index].paragraph.leftIndent,0)}
const old=unpack(source),next=unpack(output.bytes)
for(const name of Object.keys(old).filter(name=>name.startsWith('word/media/')&&!name.endsWith('/')))assert.equal(digest(next[name]),digest(old[name]))
const folder='data/validation/indent';await mkdir(folder,{recursive:true})
await writeFile(`${folder}/论文_首行缩进修正版.docx`,output.bytes)
await writeFile(`${folder}/report.json`,JSON.stringify({sourceRevision:metadata.revision,correctedParagraphs:targets,paragraphCount:after.paragraphs.length,textPreserved:true,mediaPreserved:Object.keys(old).filter(name=>name.startsWith('word/media/')&&!name.endsWith('/')).length},null,2))
console.log(JSON.stringify({corrected:targets.length,targets}))
