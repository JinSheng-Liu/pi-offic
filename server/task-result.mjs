import {readFile,writeFile} from 'node:fs/promises'
import {atomicReplace} from './atomic-replace.mjs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

async function writeResult(folder, file, result) {
  const temporary=join(folder,`task-${randomUUID()}.tmp`)
  await writeFile(temporary,JSON.stringify(result,null,2),{encoding:'utf8',flag:'wx'})
  await atomicReplace(temporary,join(folder,file))
}

export async function saveTaskResult(folder, result) {
  await writeResult(folder, 'last-task.json', result)
}

export async function readTaskResult(folder) {
  return readResult(folder,'last-task.json')
}
async function readResult(folder, file) {
  try{return JSON.parse(await readFile(join(folder,file),'utf8'))}
  catch(error){if(error.code==='ENOENT')return null;throw error}
}
export function taskResult(state,startRevision,currentRevision,commits,error,plans=[]) {
  const conversationState=state
  if (state === 'complete' && commits.length) state = 'partial'
  return {state,conversationState,plans,startRevision,currentRevision,committedRevisions:commits.map(c=>({revision:c.revision,summary:c.summary})),
    requirementsVerified:false,finishedAt:new Date().toISOString(),...(error?{error}:{}),
    guidance:conversationState==='complete'?'本轮对话已结束；已提交修改不代表整份需求验收通过。请核对执行清单、未完成项目和页面效果。':
      commits.length?'已提交的修改保留在工作稿。继续前请核对当前稿，仅处理未完成项。':'本轮没有提交修改。继续前仍需核对当前稿。' }
}
