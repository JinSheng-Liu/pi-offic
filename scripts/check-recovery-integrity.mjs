import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {readOoxmlDocument} from '../server/document/ooxml-reader.mjs'
import {DocumentStore} from '../server/store.mjs'
import {unpack,digest} from '../server/document/package.mjs'
const location=process.argv[2] || 'output/recovery-live-location.json'
const l=JSON.parse(await readFile(location,'utf8'))
const startRevision=l.startRevision
if(!Number.isInteger(startRevision) || startRevision<1)throw new Error('诊断记录缺少续跑起点')
const store=new DocumentStore(l.root)
const meta=await store.metadata(l.id)
const base=await readFile(join(l.root,'before.docx'))
const latest=await store.bytes(l.id,meta.revision)
const a=unpack(base),b=unpack(latest),media=Object.keys(a).filter(k=>k.startsWith('word/media/'))
const result=JSON.parse(await readFile(join(l.root,'result.json'),'utf8'))
const commits=result.task.committedRevisions.filter(step=>step.revision>startRevision)
const report={startRevision,revision:meta.revision,textPreserved:readOoxmlDocument(base).text===readOoxmlDocument(latest).text,mediaCount:media.length,mediaPreserved:media.every(k=>b[k]&&digest(a[k])===digest(b[k])),committedSteps:commits.length}
await writeFile(l.root+'/integrity-report.json',JSON.stringify(report,null,2));console.log(report)
