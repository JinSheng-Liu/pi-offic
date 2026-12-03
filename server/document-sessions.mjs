import { writeFile, appendFile, mkdir } from 'node:fs/promises'
import { Agent } from '@earendil-works/pi-agent-core'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { SessionManager } from '../vendor/pi/packages/coding-agent/src/core/session-manager.ts'
import { loadSkillsFromDir } from '../vendor/pi/packages/coding-agent/src/core/skills.ts'
import { diagnosticFetch } from './model-transport.mjs'
import { attachPiSession } from './pi-session.mjs'
import { createInspectionReader } from './document/inspection-cache.mjs'
import { budgetDocumentContext, inspectModelPayload } from './document/tasks/read-context.mjs'
import { join, resolve } from 'node:path'
import { inspect, problem } from './engine.mjs'
import { applyTaskPrompt, buildDocumentSystemPrompt, promptTemplateContext } from './document-prompts.mjs'
import { buildResumeContext } from './task-coordinator.mjs'

export function createDocumentSessions({root, sessions, initializing, taskChecklists, modelSettings, configuredModel, makeTools}) {
  let skillCatalog
  function getSkills() {
    if (skillCatalog) return skillCatalog
    const discovered = loadSkillsFromDir({dir:resolve('docs/skills'), source:'project'})
    if (discovered.diagnostics.length) throw problem('DOCX 技能文件无法载入', 500)
    skillCatalog = discovered.skills
    return skillCatalog
  }

  // 同一文稿并发打开时共享初始化结果，避免建立重复会话。
  async function getAgent(id) {
    if (sessions.has(id)) return sessions.get(id)
    if (initializing.has(id)) return initializing.get(id)
    const pending = createAgent(id)
    initializing.set(id, pending)
    try { return await pending } finally { initializing.delete(id) }
  }

  async function createAgent(id) {
    const existing = sessions.get(id)
    if (existing) return existing
    const systemPrompt = buildDocumentSystemPrompt()
    const agentDir = join(root, id, 'agent')
    await mkdir(agentDir, { recursive: true })
    const model = configuredModel(modelSettings)
    const readInspection = createInspectionReader(inspect)
    const documentTools = makeTools(id, getSkills, readInspection)
    const sessionManager = SessionManager.continueRecent(agentDir, join(agentDir, 'sessions'))
    const history = sessionManager.buildSessionContext().messages
    const recordTransport = async event => {
      const metrics=taskChecklists.get(id)?.metrics
      if(metrics&&event.phase==='headers'){metrics.modelRequests++;metrics.modelHeadersMs+=event.elapsedMs}
      if(metrics&&['complete','connect-error','stream-error','consumer-closed'].includes(event.phase))metrics.modelStreamMs+=event.elapsedMs
      const folder=join(agentDir,'diagnostics');await mkdir(folder,{recursive:true});await appendFile(join(folder,'transport.jsonl'),JSON.stringify(event)+'\n','utf8')
    }
    const transport = diagnosticFetch(recordTransport)
    const agent = new Agent({ initialState: { model, messages: history, thinkingLevel: 'high' },
      transformContext: budgetDocumentContext,
      finishTurn: turn => {
        const task = taskChecklists.get(id)
        if (task) return task.loop.finish(turn,task)
      },
      streamFn: (m, context, options) => {
        const task = taskChecklists.get(id)
        return streamSimple(m, context, { ...options, apiKey: modelSettings.apiKey, maxTokens: 4096,
          maxRetries:2, maxRetryDelayMs:10000, fetch: task?.fetchModel ? diagnosticFetch(recordTransport, task.fetchModel) : transport, timeoutMs:120000,
          onPayload: async payload => {
            if (task && payload.tools?.length) {
              const snapshot = buildResumeContext({requests:task.requests,commits:task.commits,checklist:task.checklist,
                revision:task.currentRevision,mode:task.intent.mode,template:promptTemplateContext(task.template),selection:task.promptSelection,
                pageNumbers:task.pageRules?.map(({index,expected}) => ({index,...expected}))})
              payload = applyTaskPrompt(payload,{guidance:task.guidance,snapshot})
            }
            const stats=inspectModelPayload(payload)
            if(options?.sessionId===id&&stats.toolCount===0)throw new Error('文档会话工具声明缺失，已停止发送；已保存版本保留，请重新加载会话。')
            try { const folder=join(agentDir,'diagnostics');await mkdir(folder,{recursive:true})
              await writeFile(join(folder,'last-request.json'),JSON.stringify({...stats,time:new Date().toISOString()}),'utf8')
            } catch { /* 诊断日志写入失败时继续发送模型请求。 */ }
            return payload
          } })
      },
      toolExecution: 'sequential', sessionId: id })
    const runtime=await attachPiSession({agent,sessionManager,agentDir,systemPrompt,tools:documentTools,apiKey:modelSettings.apiKey})
    runtime.setThinkingLevel('high')
    runtime.setActiveToolsByName(runtime.getActiveToolNames().filter(name => !['apply_layout_template','apply_full_format'].includes(name)))
    const entry = { agent, runtime, sessionManager, readInspection, getSkills, active: false }
    sessions.set(id, entry)
    return entry
  }

  return getAgent
}
