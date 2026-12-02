import {cp,mkdir,readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {once} from 'node:events'
const id=process.argv[2],root=resolve('output/recovery-live-'+Date.now())
if(!/^[a-f0-9-]{36}$/.test(id || ''))throw new Error('请提供脱敏工作区的文档 ID；此诊断会请求已配置的模型服务')
const source=resolve(process.env.PI_DOCX_DATA_DIR || 'data/documents',id)
await mkdir(root,{recursive:true});await cp(source,root+'/'+id,{recursive:true})
process.env.PI_DOCX_DATA_DIR=root
const {startServer}=await import('../server/api.mjs')
const server=startServer({port:0});await once(server,'listening')
const base='http://127.0.0.1:'+server.address().port
try{
 const meta=await(await fetch(base+'/api/documents/'+id)).json()
 if(!meta.activeTask)throw Error('该文档没有可继续的任务')
 const before=await fetch(base+'/api/documents/'+id+'/file?revision='+meta.revision)
 if(!before.ok)throw Error('无法读取续跑前的稿件')
 await writeFile(root+'/before.docx',Buffer.from(await before.arrayBuffer()))
 await writeFile('output/recovery-live-location.json',JSON.stringify({root,id,base,startRevision:meta.revision}))
 const response=await fetch(base+'/api/documents/'+id+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({revision:meta.revision,resumeTaskId:meta.activeTask.id,message:'请继续处理剩余要求，重新核对当前稿，不重复已提交操作。'})})
 if(!response.ok)throw Error('无法继续任务：'+response.status)
 let transcript='',pending='';const decoder=new TextDecoder()
 for await(const chunk of response.body){const text=decoder.decode(chunk,{stream:true});transcript+=text;pending+=text;const frames=pending.split('\n\n');pending=frames.pop();for(const frame of frames){const type=frame.match(/^event: (.+)$/m)?.[1];if(['tool','document','error','done'].includes(type))console.log(frame.slice(0,700))}await writeFile(root+'/events.txt',transcript)}
 const final=await(await fetch(base+'/api/documents/'+id)).json()
 const bytes=await(await fetch(base+'/api/documents/'+id+'/file')).arrayBuffer();await writeFile(root+'/result.docx',Buffer.from(bytes))
 await writeFile(root+'/result.json',JSON.stringify({revision:final.revision,task:JSON.parse(await readFile(root+'/'+id+'/last-task.json','utf8'))},null,2))
 console.log('LIVE_FINISHED revision='+final.revision)
}finally{server.closeAllConnections();server.close()}
