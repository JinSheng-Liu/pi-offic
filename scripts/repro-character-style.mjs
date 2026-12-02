import {readFile,readdir,writeFile,mkdir} from 'node:fs/promises'
import {format} from '../server/engine.mjs'
const [root, source] = process.argv.slice(2)
if(!root || !source)throw new Error('用法：node scripts/repro-character-style.mjs <document-directory> <input.docx>')
const files=await readdir(root+'/agent/sessions')
let steps
for(const file of files)for(const line of (await readFile(root+'/agent/sessions/'+file,'utf8')).trim().split('\n'))for(const c of JSON.parse(line).message?.content||[])if(c.name==='execute_format_plan')steps=c.arguments.steps
for(const step of steps)for(const op of step.operations)if(op.scope==='text'){op.scope='characterStyle';op.styleName='公文·段内一级标题'}
let bytes=await readFile(source)
for(const [index,step] of steps.entries()){const result=await format(bytes,step.operations);bytes=result.bytes;console.log(JSON.stringify({step:index+1,affected:result.affected,status:result.validation.status}))}
await mkdir('output/character-style-task-replay',{recursive:true})
await writeFile('output/character-style-task-replay/公文排版回归.docx',bytes)
