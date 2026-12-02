import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises'
import {budgetDocumentContext} from '../server/document/tasks/read-context.mjs'
const folder=process.argv[2]
if(!folder)throw new Error('用法：node scripts/check-context-budget.mjs <sessions-directory>')
const files=await readdir(folder),messages=[]
for(const f of files)for(const line of (await readFile(folder+'/'+f,'utf8')).trim().split('\n')){const x=JSON.parse(line);if(x.message)messages.push(x.message)}
const projected=await budgetDocumentContext(messages)
const report={beforeBytes:Buffer.byteLength(JSON.stringify(messages)),afterBytes:Buffer.byteLength(JSON.stringify(projected)),messages:messages.length,omittedReads:projected.filter(m=>m.content?.some?.(c=>c.text?.includes('omittedForContextBudget'))).length}
await mkdir('output',{recursive:true})
await writeFile('output/context-budget-real-report.json',JSON.stringify(report,null,2));console.log(report)
