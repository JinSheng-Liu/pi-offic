import {AgentSession} from '../vendor/pi/packages/coding-agent/src/core/agent-session.ts'
import {SettingsManager} from '../vendor/pi/packages/coding-agent/src/core/settings-manager.ts'
import {DefaultResourceLoader} from '../vendor/pi/packages/coding-agent/src/core/resource-loader.ts'
import {ModelRuntime} from '../vendor/pi/packages/coding-agent/src/core/model-runtime.ts'
import {AuthStorage} from '../vendor/pi/packages/coding-agent/src/core/auth-storage.ts'
import {convertToLlm} from '../vendor/pi/packages/coding-agent/src/core/messages.ts'
import {createCodemodeExtension} from '../vendor/pi/packages/coding-agent/src/extensions/codemode/index.ts'
import {parseCodemodeSource} from '@earendil-works/pi-codemode/source'

const limitDocumentScripts = pi => {
  pi.on('tool_call', event => {
    if (event.toolName !== 'codemode') return
    const source = event.input.code
    if (typeof source !== 'string' || source.length > 32_000) return {block:true, reason:'校排脚本超出长度限制'}
    try {
      const {code, options} = parseCodemodeSource(source)
      const deadline = Math.min(options.timeoutMs ?? 30_000, 30_000)
      const output = Math.min(options.maxOutputTokens ?? 2000, 2000)
      event.input.code = `// @options: ${JSON.stringify({timeout_ms:deadline,max_output_tokens:output})}\n${code}`
    } catch (error) {
      return {block:true, reason:error.message}
    }
  })
}

export async function attachPiSession({agent,sessionManager,agentDir,systemPrompt,tools,apiKey,compaction}){
  const settingsManager=SettingsManager.inMemory({compaction:{enabled:true,...compaction}})
  const resourceLoader=new DefaultResourceLoader({cwd:agentDir,agentDir,settingsManager,
    extensionFactories:[createCodemodeExtension({mode:'on',models:false}),limitDocumentScripts],
    noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,
    systemPromptOverride:()=>systemPrompt,agentsFilesOverride:()=>({agentsFiles:[]})})
  await resourceLoader.reload()
  const modelRuntime=await ModelRuntime.create({credentials:AuthStorage.inMemory({openai:{type:'api_key',key:apiKey}}),modelsPath:null,refreshOnCreate:false})
  agent.convertToLlm=convertToLlm
  const session = new AgentSession({agent,sessionManager,settingsManager,cwd:agentDir,resourceLoader,modelRuntime,
    baseToolsOverride:Object.fromEntries(tools.map(tool=>[tool.name,tool])),initialActiveToolNames:[...tools.map(tool=>tool.name),'codemode'],allowedToolNames:[...tools.map(tool=>tool.name),'codemode']})
  await session.bindExtensions({})
  session.setActiveToolsByName([...tools.map(tool=>tool.name),'codemode'])
  return session
}
