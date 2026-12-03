import { toolInputPreview, toolOutputPreview } from './document-tool-preview.mjs'
import { createPublicReplyText } from './public-reply-text.mjs'
import { createDocumentSessions } from './document-sessions.mjs'
import { validateChatRequest, resolveChatTask, resolveChatTemplate } from './chat-request.mjs'
import { createHttpRoutes } from './http-routes.mjs'
import { createAccountClient } from './accounts/client.mjs'
import { createDocumentToolFactory } from './document-tools.mjs'
import { documentToolGroup } from './document-toolset.mjs'
import { taskPrompt } from './document-prompts.mjs'
import { finishBoundTables } from './tabular-task.mjs'
import { scopedTableWidthRequest } from './document/tasks/scoped-table-width.mjs'
import { commitFormatPlan } from './document/tasks/format-plan.mjs'
import { structuralTargets, tableAppearanceTargets, sectionSplitTargets, pictureLayoutTargets, pictureResizeTargets, noteFormatTargets, auditStructures } from './document/tasks/structural-audit.mjs'
import { createChecklist, resumeChecklist, runToTaskBoundary, refreshChecklistEvidence, isDirectoryPageCommand } from './task-checklist.mjs'
import { randomUUID } from 'node:crypto'
import { auditPlanInspection } from './document/tasks/plan-audit.mjs'
import { readFormatChecklist, verifiedFormatProgress } from './document/tasks/format-checklist.mjs'
import { auditFrontMatter } from './document/front-matter/front-matter-audit.mjs'
import { saveTaskResult, readTaskResult, taskResult } from './task-result.mjs'
import { createEvidenceRevalidator, finalizeTask, recoverTaskFinalization } from './task-coordinator.mjs'
import { createDocumentLoopGuard } from './document-agent-loop.mjs'
import { createTaskReads } from './document/tasks/task-reads.mjs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { DocumentStore } from './store.mjs'
import { problem } from './engine.mjs'
import { createTaskResultPages } from './document/tasks/agent-result-pages.mjs'
import { LayoutTemplateStore } from './layout-templates.mjs'
import { retiredTemplateItems, templateChecklist } from './document/templates/layout-template.mjs'
import { currentChecklistItem, currentTaskGuidance, tocPageNumbersId } from './task-lifecycle.mjs'
import { createFullFormatTask, requireFullFormat } from './full-format-task.mjs'
import { digest } from './document/package.mjs'
import { resolveParagraphScope } from './document/tasks/paragraph-scope.mjs'
import { taskIntent, localOperation, localRequirement, verifyLocalRequirement, requestAllows, referenceRequest, ordinaryRequirements, ordinaryProof, pageNumberRequirements, pageNumberProof, requestsSignatureTogether, requestedFooterAlignment } from './document/tasks/task-intent.mjs'
import { documentReadTools, templateTools, fullFormatTools, localTools, ordinaryToolNames } from './document-tool-policy.mjs'
import { requestsSectionPageNumbers, singleDocumentOperation } from './document/tasks/task-intent.mjs'
import { existingTocIdentity } from './document/directory/toc-cache.mjs'
import { requestDirectoryLayout } from './document/directory/task-directory-layout.mjs'
import { acquireWorkspaceLock } from './workspace-lock.mjs'
import { removeExpiredSamples } from './sample-retention.mjs'

const api = '/api'
const accountClient = createAccountClient(process.env.ACCOUNT_SERVICE_URL)
const modelSettings = {
  apiKey: accountClient ? 'studio-managed' : process.env.MODEL_API_KEY?.trim() || '',
  baseUrl: accountClient ? new URL('/v1', process.env.ACCOUNT_SERVICE_URL).href : process.env.MODEL_BASE_URL?.trim() || 'https://api.openai.com/v1',
  model: accountClient ? '内置模型' : process.env.MODEL_ID?.trim() || 'gpt-4o-mini',
}
async function publicModelSettings() {
  const { apiKey, model, baseUrl } = modelSettings
  if (!accountClient) return { configured: Boolean(apiKey), model, baseUrl, managed: false }
  const remote = await accountClient.modelSettings().catch(() => null)
  return { configured: remote?.configured === true, model: remote?.model || model, baseUrl, managed: true }
}
function configuredModel({ model: id, baseUrl }) {
  return {
    id, name: id, api: 'openai-completions', provider: 'openai',
    baseUrl, reasoning: true, compat: { supportsReasoningEffort: true }, input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000, maxTokens: 4096,
  }
}
function publicTaskResult(result) {
  if(!result)return result
  const {layoutCheck,delivery,deliveryRequired,visualSummary,visualReview,visualCycle,pageRefProof,templateSnapshot,
    readAllPages,readAllDestination,layoutVersion,...rest}=result
  rest.guidance = currentTaskGuidance(result)
  if(rest.metrics){const {visual,...metrics}=rest.metrics;rest.metrics=metrics}
  if(rest.templateApplication?.results) rest.templateApplication={...rest.templateApplication,
    results:rest.templateApplication.results.filter(item=>!retiredTemplateItems.has(item.id))}
  if(rest.checklist?.items) rest.checklist={...rest.checklist,
    items:rest.checklist.items.map(currentChecklistItem).filter(item=>item && !retiredTemplateItems.has(item.id.replace(/^template-/u,'')))}
  return rest
}
const extensionByType = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)) }
const sendEvent = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

async function readBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw problem('请求内容超过大小限制', 413)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function readJson(req) {
  const body = await readBody(req, 64 * 1024)
  try { return JSON.parse(body.toString('utf8')) } catch { throw problem('请求 JSON 无效') }
}
const currentRevision = req => Number(req.headers['x-document-revision'])
const privateMetadata = document => {
  const {schema,current,closedTask,activeTask,...meta} = document
  const {baselineHash,...task} = activeTask || {}
  return {...meta, activeTask:activeTask ? task : null, validation:current.validation}
}
const urlFor = (id, suffix = '') => `${api}/documents/${id}${suffix}`

const summary = items => Object.entries(items.reduce((out, item) => { out[item] = (out[item] || 0) + 1; return out }, {})).map(([value, count]) => ({ value, count }))

function createWorkspace(root) {
  const store = new DocumentStore(root)
  const templates = new LayoutTemplateStore(join(root, 'templates'))
  const sessions = new Map()
  const initializing = new Map()
  const activeTasks = new Set()
  let workspaceActivity = 0
  let mutations = 0
  const taskPlans = new Map()
  const planListeners = new Map()
  const taskChecklists = new Map()

  async function documentForReopen(id, result) {
    const document = await store.metadata(id)
    if (activeTasks.has(id) || !['running','paused'].includes(document.activeTask?.state)) return document
    const saved = result ?? await readTaskResult(store.folder(id))
    if (activeTasks.has(id)) return document
    const recovered = await recoverTaskFinalization(store, document, saved)
    if (recovered.activeTask?.state !== 'running' || activeTasks.has(id)) return recovered
    return store.finishTask(id,recovered.activeTask,{conversationState:'paused',currentRevision:recovered.revision}).catch(error=>{
      if (error.status !== 409) throw error
      return store.metadata(id)
    })
  }

  async function chat(req, res, id) {
    if (activeTasks.has(id) || store.locks.has(id)) throw problem('该文档已有任务运行中', 409)
    activeTasks.add(id)
    try { return await runChat(req, res, id) } finally { activeTasks.delete(id) }
  }

  async function runChat(req, res, id) {
    const input = await readJson(req)
    const selection = validateChatRequest(input)
    const previousTask = await readTaskResult(store.folder(id))
    const document = await recoverTaskFinalization(store, await store.metadata(id), previousTask)
    // 确认客户端仍在当前修订上，再读取续做范围或打开 SSE。
    if (!Number.isInteger(input.revision) || input.revision !== document.revision) throw problem('文档版本已变化，请重新加载后重试', 409)
    const {active, continuing, resumed, resumedTableWidth} = await resolveChatTask({
      input, id, document, previousTask, store,
    })
    const template = await resolveChatTemplate(input, resumed, templates)
    const session = await getAgent(id)
    if (session.active) throw problem('该文档已有 AI 任务运行中', 409)
    const abort = new AbortController()
    abort.signal.addEventListener('abort', () => { void session.runtime.abort() }, { once: true })
    const interrupted = 'paused'
    const disconnect = () => abort.abort()
    let finish, stopCommits, unsubscribe, previousTools, modelAccountError
    session.active = true
    try {
      req.on('aborted', disconnect)
      res.on('close', disconnect)
      session.cancel = disconnect
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive' })
      res.flushHeaders()
      const task = {
        id: active?.id || randomUUID(),
        summary: active?.summary || (template ? `模板「${template.template.name}」` : input.message.trim().replace(/\s+/g, ' ').slice(0, 100)),
        startRevision: active?.startRevision ?? input.revision,
        startedAt: active?.startedAt || new Date().toISOString(),
        ...(template ? { template: { name: template.template.name, version: template.template.version } } : {}),
      }
      const requestHistory = continuing ? [...(resumed.requestHistory || []), resumed.request].filter(Boolean) : []
      const commits = active?.steps.map(({revision, summary}) => ({revision, summary})) || []
      const checklist = continuing ? resumeChecklist(resumed.checklist, [...requestHistory, input.message].join('\n')) : createChecklist(input.message)
      const initialAuthorization=resumed?.authorizationText??requestHistory[0]??input.message
      const supplement=continuing?taskIntent(input.message):null
      const resolvesLocal=continuing&&resumed?.paragraphScope===null&&taskIntent(initialAuthorization).mode==='local'&&supplement?.paragraph&&supplement.paragraph.kind!=='unresolved'
      const authorizationText=resolvesLocal?input.message:initialAuthorization
      const intent=taskIntent(authorizationText,{template:!!template,lockedFull:!!resumed?.fullFormat})
      const readOnly=intent.mode==='read'
      const resumeReadOnly=continuing&&!template&&taskIntent(input.message).mode==='read'
      if(readOnly)checklist.requiresPlan=false
      if (template) {
        delete template.question
        delete template.verifiedRevision
        delete template.results
        checklist.items = checklist.items.filter(item=>!retiredTemplateItems.has(item.id.replace(/^template-/u,'')))
        checklist.requiresPlan = true
        templateChecklist(template, checklist, input.revision)
      }
      const scopeRequest=intent.paragraph
      const fullMode=intent.mode==='full'
      if(fullMode)requireFullFormat(checklist)
      const originalRequest=[...requestHistory, input.message].join('\n')
      let baselineBytes
      const startBytes = () => baselineBytes ??= continuing ? store.taskStartBytes(document,task.id) : store.bytes(id,input.revision)
      const paragraphScope = !resolvesLocal&&resumed?.paragraphScope !== undefined ? resumed.paragraphScope : scopeRequest
        ? resolveParagraphScope(resolvesLocal?await store.bytes(id,input.revision):await startBytes(),scopeRequest,continuing&&!resolvesLocal ? undefined : selection) : undefined
      const promptSelection=selection && resolveParagraphScope(await (continuing ? store.bytes(id,input.revision) : startBytes()),{kind:'selection'},selection)
        ? {index:selection.index,text:selection.text} : undefined
      const promptRequest=selection ? input.message.replace(/^\[当前编辑器选区提示：[\s\S]*?按全文执行。\]\r?\n/u,'') : input.message
      const localOp=localOperation(paragraphScope,scopeRequest)
      const localConflict=continuing&&!resolvesLocal&&Boolean(paragraphScope&&scopeRequest&&supplement?.paragraph)&&
        JSON.stringify(supplement.paragraph)!==JSON.stringify(scopeRequest)
      const local=localOp ? {...localRequirement(paragraphScope,localOp),sourceRequestIndex:0} : undefined
      const directLocal = Boolean(!resumeReadOnly && intent.mode === 'local' && !localConflict && local)
      const setHostItem=entry=>{
        const i=checklist.items.findIndex(item=>item.id===entry.id)
        if(i<0) checklist.items.push(entry);else checklist.items[i]=entry
      }
      const verifyLocal=async revision=>{
        const proof=await verifyLocalRequirement(store,id,revision,local,session.readInspection,auditPlanInspection)
        setHostItem({id:local.id,label:local.label,requirement:true,host:true,revision,proof,state:proof.passed?'addressed':'awaitingVerification',
          reason:proof.passed?'当前工作稿的目标属性符合要求。':'当前稿尚未满足限定格式，或无法独立回读。'})
        return proof
      }
      if(intent.mode==='local') {
        checklist.requiresPlan=true
        if(localConflict)setHostItem({id:'local-format',label:'指定范围的格式',host:true,state:'needsDecision',revision:input.revision,
          reason:'补充的局部要求与已锁定任务不同，未修改。',question:'请确认沿用原要求继续，或按新目标另发任务。'})
        else if(local && !directLocal)await verifyLocal(input.revision)
        else if (!directLocal) setHostItem({id:'local-format',label:'指定范围的格式',host:true,state:'needsDecision',revision:input.revision,
          reason:'无法唯一核对局部范围或属性。',question:'请明确唯一段落或重新选择文字，并说明要修改的格式和值。'})
      }
      const referenceSpec=intent.mode==='ordinary'?referenceRequest(authorizationText):null
      let reference=resumed?.reference
      let requirements=['ordinary','read'].includes(intent.mode)?(resumed?.requirements??(requestAllows(authorizationText,/正文|标题|全文|上边距/u)?
        ordinaryRequirements(authorizationText,await session.readInspection(await startBytes())):[])):[]
      let requirementProofs=[]
      const verifyRequirements=async revision=>{
        if(!requirements.length)return []
        if(requirementProofs[0]?.revision===revision)return requirementProofs
        const data=await session.readInspection(await store.bytes(id,revision))
        requirementProofs=requirements.map(requirement=>ordinaryProof(requirement,data,revision,auditPlanInspection))
        for(const [i,proof] of requirementProofs.entries())setHostItem({id:proof.requirementId,label:requirements[i].label,host:true,requirement:true,
          state:proof.passed?'addressed':'awaitingVerification',revision,proof:{...proof,checks:proof.checks.slice(0,40)},reason:proof.passed?'当前稿目标格式符合要求。':'当前稿未通过该要求的独立回读。'})
        return requirementProofs
      }
      await verifyRequirements(input.revision)
      if(referenceSpec&&!continuing) {
        const {documents,unavailable}=await store.list()
        const same=item=>item.name?.normalize('NFC').toLowerCase()===referenceSpec.name.normalize('NFC').toLowerCase()
        const found=documents.filter(same)
        if(found.length===1&&found[0].id!==id&&!unavailable.some(same)) reference={id:found[0].id,revision:found[0].revision,hash:found[0].current.hash,regions:referenceSpec.regions}
      }
      if(referenceSpec&&!reference) setHostItem({id:'reference-source',label:'确定参考稿',host:true,state:'needsDecision',revision:input.revision,
        reason:'无法绑定唯一可用的其他工作稿。',question:'请明确指定一份名称唯一且当前可打开的参考 DOCX。'})
      const singleOperation = singleDocumentOperation(authorizationText)
      const sectionPageRequest=intent.mode==='ordinary'&&requestsSectionPageNumbers(authorizationText)
      const pageRules=sectionPageRequest?(resumed?.pageRules??pageNumberRequirements(authorizationText,await session.readInspection(await startBytes()))):[]
      const footerAlignment = intent.mode === 'ordinary' ? requestedFooterAlignment(authorizationText) : undefined
      const footerSections = footerAlignment
        ? (await session.readInspection(await startBytes())).pageNumbers
          .filter(section => section.footers.some(footer => footer.pageFields.length)).map(section => section.index)
        : []
      const footerOperation = footerSections.length
        ? {scope:'footerPageNumber', sectionIndices:footerSections, alignment:footerAlignment}
        : undefined
      const targets=template || readOnly ? [] : [
        ...(fullMode ? [] : await structuralTargets(startBytes,originalRequest)),
        ...await tableAppearanceTargets(startBytes,originalRequest),
        ...sectionSplitTargets(originalRequest),
        ...pictureLayoutTargets(originalRequest),
        ...await pictureResizeTargets(startBytes,originalRequest),
        ...await noteFormatTargets(originalRequest,startBytes),
        ...(reference?.regions??[]).map(region=>({id:`reference-${region}`,kind:'taskReference',region,label:`核验参考${({cover:'封面',authorization:'授权书',declaration:'声明'})[region]}属性`})),
        ...pageRules.map(rule=>({...rule,kind:'taskPageNumbers'})),
        ...(footerOperation ? [{id:'footer-page-alignment', kind:'taskFooterAlignment', label:'核验页脚页码对齐'}] : []),
      ]
      for(const target of targets){const item=checklist.items.find(item=>item.id===target.id);if(item)item.host=true;else checklist.items.push({id:target.id,label:target.label,host:true,state:'pending'})}
      if(intent.mode==='ordinary'&&!pageRules.length&&!footerOperation&&(sectionPageRequest||requestAllows(authorizationText,/(?:页脚.{0,18}页码|分节页码|正文.{0,16}页码|页码从)/u))) {
        setHostItem({id:'section-page-numbers-unverified',label:'分节或页脚页码',host:true,state:'needsDecision',revision:input.revision,
          reason:'宿主无法唯一确定页码的分节与期望值。',question:'请确认要设置的现有分节、编号格式和起点。'})
      }
      let auditRevision, auditResult, auditedTocRefresh
      let tocRefreshFingerprint = resumed?.tocRefreshFingerprint
      const readAudit = async revision => {
        if (!targets.length) return []
        if (auditRevision !== revision || auditedTocRefresh !== tocRefreshFingerprint) {
          const bytes=await store.bytes(id,revision)
          const result=await auditStructures(bytes,targets.filter(target=>!['taskPageNumbers','taskReference','taskFooterAlignment'].includes(target.kind)))
          const toc = result.find(item=>item.id==='structure-native-toc')
          if (toc && targets.some(target=>target.kind==='toc'&&target.preserveEntries)) {
            let fingerprint
            try { fingerprint=existingTocIdentity(bytes).fingerprint }
            catch(error) { if(error.status!==422)throw error }
            const refreshed = fingerprint && fingerprint===tocRefreshFingerprint
            if (!refreshed) Object.assign(toc,{passed:false,reason:fingerprint?'已有目录，等待执行本次刷新并回读。':'当前稿缺少能安全刷新和回读的目录。'})
          }
          if(reference){
            const meta=await store.metadata(reference.id).catch(error=>{if([404,422].includes(error.status))return null;throw error})
            const compatible=meta?.revision===reference.revision&&meta.current.hash===reference.hash
            const audit=compatible?auditFrontMatter(bytes,await store.bytes(reference.id,reference.revision)):null
            for(const region of reference.regions){
              const match=audit?.regions.find(item=>item.region===region)
              const passed=match?.status==='reference-properties-matched'
              result.push({id:`reference-${region}`,passed,revision,hash:digest(bytes),needsDecision:!compatible||['unresolved','reference-unresolved','content-mismatch'].includes(match?.status),reason:passed?'当前稿的目标区域参考属性匹配。':match?.reason??(compatible?'当前稿的参考属性仍不匹配。':'参考稿已变化或不可用，请重新确认。')})
            }
          }
          if(pageRules.length){
            const data=await session.readInspection(bytes)
            result.push(...pageRules.map(rule=>{const proof=pageNumberProof(rule,data,revision);return {...proof,reason:proof.passed?'分节页码格式与起点已回读。':proof.needsDecision?'请明确各区域所在的分节。':'分节页码尚未达到要求。'}}))
          }
          if (footerOperation) {
            const data = await session.readInspection(bytes)
            const passed = auditPlanInspection(data, [{label:'页脚页码对齐',operations:[footerOperation]}]).planTargetsVerified
            result.push({id:'footer-page-alignment',passed,revision,hash:digest(bytes),
              reason:passed ? '现有页脚页码对齐已回读。' : '现有页脚页码对齐尚未达到要求。'})
          }
          auditRevision = revision
          auditedTocRefresh = tocRefreshFingerprint
          auditResult = result
        }
        return auditResult
      }
      const evidence = (resumed?.checklist?.items || []).flatMap(item => item.evidence?.revision === input.revision ? [item.evidence] : [])
      const revalidator = createEvidenceRevalidator({store,id,readInspection:session.readInspection})
      const metrics={modelRequests:0,modelHeadersMs:0,modelStreamMs:0,toolCalls:0,repeatedReads:0,effectiveReads:0,repeatedFailures:0,substantiveCommits:0,firstCommitMs:null}
      const began=performance.now()
      let full
      const loop = createDocumentLoopGuard()
      const storedTask = () => ({
        ...(resolvesLocal||resumed?.authorizationText?{authorizationText}:{}),
        taskId: task.id, request: input.message, requestHistory, taskStartRevision: task.startRevision,
        ...(paragraphScope !== undefined && {paragraphScope}),
        ...(requirements.length>0&&{requirements}),
        ...(reference&&{reference}),
        ...(pageRules.length&&{pageRules}),
        ...(tocRefreshFingerprint&&{tocRefreshFingerprint}),
        ...(directTable ? {scopedTableWidth:tableOrdinal} : resumedTableWidth!==undefined ? {scopedTableWidth:resumedTableWidth} : {}),
        ...(full ? {fullFormat:full.state} : {}),
        ...(!readOnly && checklist.requiresPlan || full || directTable || commits.length
          ? {metrics:{...metrics,agentTurns:loop.turns,totalMs:Math.round(performance.now()-began)}} : {}),
        ...(template ? {
          templateSnapshot: template, templateStartRevision: task.startRevision, templateStartedAt: task.startedAt,
          templateRequest: resumed?.templateRequest || input.message,
        } : {}),
      })
      const persistChecklist=async()=>{
        await saveTaskResult(store.folder(id),{...taskResult('running',task.startRevision,(await store.metadata(id)).revision,commits,undefined,taskPlans.get(id)||[]),...storedTask(),checklist})
        if(!res.destroyed)sendEvent(res,'checklist',checklist)
      }
      const allowAbstractSplit=authorizationText.split(/\r?\n/u).some(line=>line.trim()==='允许将同段摘要的标题和正文拆成两个段落。')||input.message.split(/\r?\n/u).some(line=>line.trim()==='允许将同段摘要的标题和正文拆成两个段落。')
      if(fullMode)full=createFullFormatTask({store,id,task,checklist,signal:abort.signal,persist:persistChecklist,
        progress:progress=>planListeners.get(id)?.(progress),saved:resumed?.fullFormat,allowAbstractSplit,
        keepSignaturesTogether:requestsSignatureTogether(authorizationText)})
      let activeTemplateToolId
      const taskContext={checklist,evidence,targets,readAudit,persist:persistChecklist,full,metrics,paragraphScope,intent,local,verifyLocal,verifyRequirements,authorizationText,reference,resumeReadOnly,promptSelection,
        async recordTocRefresh(revision) {
          const bytes=await store.bytes(id,revision)
          try { tocRefreshFingerprint=existingTocIdentity(bytes).fingerprint }
          catch(error) { if(error.status!==422)throw error }
        },
        templatePhase:message=>{
          if (!res.destroyed && activeTemplateToolId) sendEvent(res,'tool',{
            id:activeTemplateToolId, name:documentToolGroup('apply_layout_template'), label:'应用模板规则', state:'running', summary:message,
          })
        },
        template,
        get requirements(){return requirements},
        set requirements(value){requirements=value},
        readFormatChecklist:revision=>readFormatChecklist(checklist,taskPlans.get(id)||[],revision,revalidator),
        readSavedPlans:revision=>revalidator.plans(taskPlans.get(id)||[],revision),
        verifiedProgress:revision=>verifiedFormatProgress(taskPlans.get(id)||[],revision),
        failedCalls:new Map(),
        reads:createTaskReads(),currentHash:document.current.hash,pageRules,footerOperation,
        pages:createTaskResultPages(),requests:[...requestHistory,promptRequest],readOnly,loop,commits,startRevision:task.startRevision,currentRevision:input.revision}
      async function finishDirectoryLayout() {
        const item = checklist.items.find(entry => entry.id === tocPageNumbersId)
        if (!item || !input.directoryLayout || readOnly || resumeReadOnly || template?.preserveToc) return
        const {revision, bytes} = await store.readSnapshot(id)
        const markBlocked = reason => Object.assign(item,{state:'blocked',revision,reason})
        if (intent.restrictions.some(clause => /目录/u.test(clause))) {
          markBlocked('本次同时要求保留目录和重算页码，目录保持原样。')
          return
        }
        let before
        try { before = existingTocIdentity(bytes) }
        catch (error) {
          if (error.status !== 422) throw error
          markBlocked('当前稿缺少可定位的目录页码字段。')
          return
        }
        if (!before.bound) {
          markBlocked('当前目录需要先绑定原生页码字段。')
          return
        }
        const pending = requestDirectoryLayout({revision, signal:abort.signal,
          announce: payload => sendEvent(res, 'directory_layout', {id,...payload,anchors:before.anchors})})
        taskContext.directoryLayout = pending
        try {
          const pages = await pending.read()
          abort.signal.throwIfAborted()
          if (!pages) { markBlocked('编辑器未返回完整的目录页码。'); return }
          const saved = await store.saveTocPages(id,revision,pages,{task,signal:abort.signal})
          const current = saved.revision
          if (current !== revision && before.fingerprint === tocRefreshFingerprint) await taskContext.recordTocRefresh(current)
          if (template?.verifiedRevision === revision) {
            template.verifiedRevision = current
            templateChecklist(template,checklist,current)
          }
          Object.assign(item,{state:'addressed',revision:current,reason:`已按编辑器分页回读 ${pages.length} 项目录页码。`,
            proof:{requirementId:item.id,revision:current,hash:saved.current.hash,passed:true,checked:pages.length}})
        } catch (error) {
          if (error.status !== 422) throw error
          markBlocked(error.message)
        } finally {
          delete taskContext.directoryLayout
        }
      }
      const tableOrdinal = resumeReadOnly ? undefined : continuing ? resumedTableWidth
        : !selection && intent.mode==='ordinary' ? scopedTableWidthRequest(authorizationText) : undefined
      const scopedTables = tableOrdinal===undefined ? undefined : (await session.readInspection(await startBytes())).tables
      const tableWidthItem = 'scoped-table-width'
      const directTemplate = Boolean(template?.template.sample && (template.scope || template.fixedScope))
      // 只有页码需求时，程序可以直接用当前目录，不需要模型规划。
      const directDirectory = !continuing && !template && !readOnly && input.directoryLayout === true &&
        isDirectoryPageCommand(input.message) &&
        checklist.items.some(item => item.id === tocPageNumbersId)
      const directTable = tableOrdinal!==undefined && (resumedTableWidth!==undefined || scopedTables.every(table=>table.topLevel))
      if (directTable && !checklist.items.some(item=>item.id===tableWidthItem)) {
        checklist.items.push({id:tableWidthItem,label:`第 ${tableOrdinal} 张表格适配版心`,state:'pending'})
      }
      if (directLocal) setHostItem({id:local.id,label:local.label,host:true,requirement:true,state:'pending'})
      taskContext.fetchModel = accountClient?.modelFetch(req, error => { modelAccountError = error })
      taskChecklists.set(id,taskContext)
      previousTools=session.runtime.getActiveToolNames()
      const names=readOnly||resumeReadOnly||localConflict ? [...documentReadTools,...(requirements.length||resumed?.plans?.length?['verify_formatting']:[])] : template ? templateTools : full ? fullFormatTools : intent.mode==='local' ? localTools : ordinaryToolNames(authorizationText,reference)
      taskContext.allowedTools=new Set(names)
      taskContext.guidance=taskPrompt({mode:intent.mode,sample:template?.template.sample,allowAbstractSplit,
        readOnly:readOnly||resumeReadOnly||localConflict,single:singleOperation})
      session.runtime.setActiveToolsByName(session.toolset.names())
      taskPlans.set(id, resumed?.plans ? structuredClone(resumed.plans) : [])
      planListeners.set(id,progress=>{if(!res.destroyed)sendEvent(res,'plan',progress)})
      finish=async(state,error)=>{
        const result = await finalizeTask({ store, id, task, state, error, commits, plans:taskPlans.get(id)||[],
          checklist, template, storedTask:storedTask(), readAudit, revalidator })
        if(!res.destroyed)sendEvent(res,'task_result',publicTaskResult(result))
        return result
      }
      stopCommits = store.onCommit(commit => {
        if(commit.id===id && metrics.firstCommitMs===null)metrics.firstCommitMs=Math.round(performance.now()-began)
        if(commit.id===id)commits.push({id:commit.id,revision:commit.revision,summary:commit.summary})
        if(commit.id === id) {
          taskContext.currentRevision=commit.revision
          taskContext.currentHash=commit.hash
          metrics.substantiveCommits++
          if(!res.destroyed)sendEvent(res, 'document', commit)
        }
      })
      const toolLabels = { apply_layout_template: '应用模板规则', apply_native_numbering: '设置原生自动编号', set_section_page_numbers: '设置分节页码', update_native_toc: '生成或更新原生目录', audit_numbering: '检查编号', inspect_document: '读取文档', apply_formatting: '修改文档格式' }
      Object.assign(toolLabels,{verify_formatting:'回读指定格式',update_task_checklist:'补充待办或问题',read_task_report:'读取核验报告',read_task_request:'读取任务要求'})
      const calledOperations = new Map()
      const publicText = createPublicReplyText()
      const sendText = delta => { if (delta) sendEvent(res, 'text', { delta }) }
      // 只发布推理事件的生命周期。模型对用户公开的文字走独立的 text 事件。
      const onEvent = async event => {
        const entryName = event.toolName && documentToolGroup(event.toolName)
        if (event.type === 'tool_execution_start' && event.args?.request) {
          const {operation, input} = event.args.request
          if (typeof operation === 'string' && taskContext.allowedTools.has(operation)) {
            calledOperations.set(event.toolCallId, operation)
            event = {...event, toolName: operation, args: input}
          }
        } else if (event.type === 'tool_execution_end') {
          const operation = calledOperations.get(event.toolCallId)
          calledOperations.delete(event.toolCallId)
          if (operation) event = {...event, toolName:operation}
        }
        if(event.type==='tool_execution_start') {
          metrics.toolCalls++
          if (event.toolName === 'apply_layout_template') activeTemplateToolId = event.toolCallId
        }
        if (event.type === 'message_end' && event.message.role === 'assistant' && event.message.stopReason === 'toolUse') {
          sendEvent(res, 'reply_checkpoint', {})
        }
        if(event.type==='compaction_start')sendEvent(res,'status',{state:'compacting',message:'正在使用 Pi 压缩会话上下文，已保存的文档不受影响'})
        if(event.type==='compaction_end')sendEvent(res,'status',{state:'running',message:'上下文整理结束，继续处理'})
        if (event.type === 'message_update') {
          const msgEvent = event.assistantMessageEvent
          if (msgEvent.type === 'thinking_start' || msgEvent.type === 'thinking_end') {
            sendEvent(res, 'reasoning_status', {
              index: msgEvent.contentIndex,
              state: msgEvent.type === 'thinking_start' ? 'running' : 'complete',
            })
          }
          if (msgEvent.type === 'text_delta') sendText(publicText.push(msgEvent.delta))
          else if (msgEvent.type === 'text_end') sendText(publicText.finish())
        }
        if (event.type === 'tool_execution_start') {
          let label = Object.hasOwn(toolLabels, event.toolName) ? toolLabels[event.toolName] : '处理文档'
          if (event.toolName === 'inspect_document') {
            const args = event.args || {}
            const view = args.view ?? (args.indices || args.query || args.offset !== undefined || args.limit !== undefined || args.detail || args.tableIndex !== undefined ? 'paragraphs' : 'summary')
            const subjects = {summary:'文档概况',paragraphs:'文档段落',sections:'分节和页面设置',tables:'表格结构',
              tableRows:'表格行',tableCells:'单元格格式',cells:'单元格内容',floatingObjects:'浮动对象',
              pageNumbers:'页码设置',captions:'图表题注',figures:'插图信息',captionTables:'表格位置',notes:'脚注和尾注'}
            label = Object.hasOwn(subjects, view) ? '读取' + subjects[view] : label
            if (Array.isArray(args.indices)) label = '核对 ' + new Set(args.indices).size + ' 处指定段落'
            else if (args.query) label = '按关键词定位段落'
          }
          if (event.toolName === 'read_task_request' && event.args?.index === undefined) label = '核对任务清单'
          sendEvent(res, 'tool', { id: event.toolCallId, state: 'running', name: entryName, label,
            input: toolInputPreview(event.args) })
        }
        if(event.type==='tool_execution_end'&&event.isError&&event.toolName!=='update_task_checklist'){
          const details=event.result?.content?.filter(part=>part.type==='text').map(part=>part.text).join(' ').slice(0,2000)||'工具执行失败'
          evidence.push({toolCallId:event.toolCallId,toolName:event.toolName,isError:true,revision:(await store.metadata(id)).revision,reason:details})
        }
        if (event.type === 'tool_execution_end') {
          const result = event.result?.details
          let summary
          if (!event.isError && event.toolName === 'inspect_document') {
            if (result?.identicalReadAvailableAt) summary = '复用当前修订的读取结果'
            else if (result?.view !== 'summary' && Number.isSafeInteger(result?.pagination?.returned)) {
              summary = '返回 ' + result.pagination.returned + ' 项'
            }
            if (Number.isSafeInteger(result?.revision)) {
              summary = [summary, '修订 ' + result.revision].filter(Boolean).join(' · ')
            }
          }
          if (!event.isError && result?.writeOutcome === 'saved' && Number.isSafeInteger(result.revision)) {
            summary = '已保存修订 ' + result.revision
          } else if (!event.isError && event.toolName === 'verify_formatting' && Array.isArray(result?.proofSummary)) {
            summary = result.proofSummary.filter(item => item.passed === true).length + ' / ' + result.proofSummary.length + ' 项通过'
          }
          if (event.toolName === 'apply_layout_template') {
            activeTemplateToolId = undefined
            if (Array.isArray(result?.results)) {
              const applicable = result.results.filter(rule => rule.state !== 'notApplicable')
              summary = `已核对 ${applicable.filter(rule => rule.state === 'addressed').length}/${applicable.length} 项规则`
            } else if (event.isError) summary = '应用模板失败'
          }
          sendEvent(res, 'tool', { id: event.toolCallId, state: event.isError ? 'error' : 'complete',
            name: entryName, label: toolLabels[event.toolName] || event.toolName, summary, output: toolOutputPreview(event) })
        }
      }
      unsubscribe = session.runtime.subscribe(onEvent)
      if (continuing && !template) await refreshChecklistEvidence(checklist,input.revision,revalidator.item)
      await store.beginTask(id, input.revision, task, continuing)
      if (continuing && !template) await taskContext.readFormatChecklist(input.revision)
      await persistChecklist()
      sendEvent(res, 'status', { state: 'running' })
      if (task.template) session.sessionManager.appendCustomEntry('document-request-template', { request:promptRequest, template:task.template })
      const lockedResume=Boolean(continuing && !resumeReadOnly && full?.state.manifest)
      const saveDirectReply = reply => {
        const usage={input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}
        session.sessionManager.appendMessage({role:'assistant',content:[{type:'text',text:reply}],api:'openai-completions',provider:'openai',model:session.agent.state.model.id,usage,stopReason:'stop',timestamp:Date.now()})
        session.runtime.refreshContext()
        if (!res.destroyed) sendEvent(res,'text',{delta:reply})
      }
      await store.withTask({...task, publishPreview: preview => {
        if (!res.destroyed) sendEvent(res, 'candidate_preview', preview)
      }},async()=>{
        if (directDirectory) {
          session.sessionManager.appendMessage({role:'user',content:promptRequest,timestamp:Date.now()})
          await finishDirectoryLayout()
          const item = checklist.items.find(entry => entry.id === tocPageNumbersId)
          const passed = item?.proof?.passed === true
          checklist.stopReason = passed ? 'scope-addressed' : 'blocked'
          saveDirectReply(item.reason)
          return
        }
        if (directTemplate) {
          session.sessionManager.appendMessage({role:'user',content:promptRequest,timestamp:Date.now()})
          const toolCallId = randomUUID(), toolName = 'apply_layout_template', args = {revision:input.revision}
          await onEvent({type:'tool_execution_start',toolCallId,toolName,args})
          let applied
          try {
            const result = await session.toolset.execute('apply_formatting', toolCallId, {operation:toolName, input:args}, abort.signal)
            applied = result.details
            if (applied?.detailsOmitted) applied = {revision: (await store.metadata(id)).revision}
          } catch (error) {
            await onEvent({type:'tool_execution_end',toolCallId,toolName,isError:true,
              result:{content:[{type:'text',text:error.message}]}})
            throw error
          }
          await onEvent({type:'tool_execution_end',toolCallId,toolName,result:{details:applied}})
          await finishDirectoryLayout()
          const pending = checklist.items.some(item => !['addressed','notApplicable'].includes(item.state))
          checklist.stopReason = pending ? 'blocked' : 'scope-addressed'
          saveDirectReply(pending ? (applied.revision > input.revision ? '已保存可确认的修改。请查看未完成项。' : '请查看未完成项。')
            : applied.revision > input.revision ? '已按样板排版并保存。' : '当前文档已符合本次样板规则。')
          return
        }
        if (directTable || directLocal) {
          const table = directTable && scopedTables.every(candidate=>candidate.topLevel) ? scopedTables[tableOrdinal-1] : undefined
          abort.signal.throwIfAborted()
          const item = checklist.items.find(entry=>entry.id===(directLocal ? local.id : tableWidthItem))
          let reply
          session.sessionManager.appendMessage({role:'user',content:promptRequest,timestamp:Date.now()})
          if (!table && !directLocal) {
            Object.assign(item,{state:'needsDecision',revision:input.revision,reason:`当前稿无法定位第 ${tableOrdinal} 张可独立调整的正文表格。`,question:'请确认表号后发起新的排版请求。'})
            checklist.stopReason='needs-decision'
            reply=`${item.reason}${item.question}`
          } else {
            const operation = directLocal ? localOp : {scope:'fitTableWidth',tableIndex:table.index}
            const steps=[{label:item.label,itemId:item.id,operations:[operation]}]
            const textRange = directLocal && operation.scope === 'text'
            const plans=taskPlans.get(id)
            const plan=await commitFormatPlan(store,id,input.revision,steps,abort.signal,async (progress,operations)=>{
              plans[0]={...structuredClone(progress),operations}
              planListeners.get(id)?.({planIndex:0,...progress})
              await persistChecklist()
            },{audit:!textRange})
            abort.signal.throwIfAborted()
            let proof
            if (textRange && plan.state === 'executed') {
              proof = await verifyLocal(plan.currentRevision)
              plan.audit = {planTargetsVerified:proof.passed,checks:proof.checks}
              taskPlans.get(id)[0].audit = plan.audit
            } else if (directLocal) {
              const audit = plan.audit
              const passed = audit?.planTargetsVerified === true
              proof = {requirementId:local.id,revision:plan.currentRevision,hash:taskContext.currentHash,
                passed,checks:audit?.checks?.slice(0,40) ?? []}
              Object.assign(item,{state:passed?'addressed':'awaitingVerification',revision:plan.currentRevision,proof,
                reason:passed?'已核对指定格式。':plan.steps[0].reason || '指定格式未通过核对。'})
            } else {
              await taskContext.readFormatChecklist(plan.currentRevision)
              proof = item.proof
            }
            const passed=proof?.passed && plan.audit?.planTargetsVerified
            checklist.stopReason=passed ? 'scope-addressed' : 'blocked'
            if (!passed && plan.steps[0].reason) item.reason=plan.steps[0].reason
            reply=passed
              ? plan.currentRevision === input.revision ? `当前文档已符合要求。` : `${item.label}，已保存。`
              : `${item.label}未通过核验。${item.reason}`
          }
          saveDirectReply(reply)
          return
        }
        if(lockedResume) await full.execute({revision:input.revision},{resume:true})
        await runToTaskBoundary({request:promptRequest,checklist,
        revision:async()=>(await store.metadata(id)).revision,revalidate:revalidator.item,hasCommits:()=>commits.length>0,signal:abort.signal,persist:persistChecklist,
        stopReason:()=>loop.reason,
        prompt:async message=>{
          if(!lockedResume) {
            if (accountClient) {
              const model = await accountClient.requireUser(req)
              if (session.agent.state.model.id !== model) {
                await session.runtime.setModel(configuredModel({ ...modelSettings, model }))
              }
            }
            if (!modelSettings.apiKey) throw problem('请先配置模型 API 密钥。', 503)
            await session.runtime.prompt(message,{expandPromptTemplates:false})
          }
          abort.signal.throwIfAborted()
          const last=session.agent.state.messages.at(-1)
          if(!lockedResume && last?.role==='assistant'&&['error','aborted'].includes(last.stopReason))throw problem(last.errorMessage||'模型处理未完成',502)
          const tableFailures = await finishBoundTables({store,id,task:taskContext,readInspection:session.readInspection,signal:abort.signal})
          await finishDirectoryLayout()
          await full?.recheck()
          const revision = (await store.metadata(id)).revision
          if(local&&!localConflict)await verifyLocal(revision)
          await verifyRequirements(revision)
          await taskContext.readFormatChecklist(revision)
          const checks = await readAudit(targets.length ? revision : undefined)
          for(const check of checks){
            const item=checklist.items.find(item=>item.id===check.id)
            item.proof={requirementId:check.id,revision,hash:taskContext.currentHash,passed:check.passed,...(check.checks&&{checks:check.checks})}
            if(check.passed){item.state='addressed';item.reason=check.reason;item.revision=revision;delete item.question}
            else if(check.needsDecision){item.state='needsDecision';item.reason=check.reason;item.question=check.reason;item.revision=revision}
            else {item.state='awaitingVerification';item.reason=tableFailures.get(check.id)??check.reason;item.revision=revision;delete item.question}
          }
        }})
      })
      if (abort.signal.aborted) {
        await finish(interrupted)
        if (!res.destroyed) sendEvent(res, 'done', {state:interrupted})
        return
      }
      const last = session.agent.state.messages.at(-1)
      if (!directDirectory && !directTemplate && !directTable && !directLocal && !lockedResume && last?.role === 'assistant' && ['error', 'aborted'].includes(last.stopReason)) throw problem(last.errorMessage === 'Connection error.' ? '模型服务连接中断，本次对话未完成。请稍后重试；已提交的文档版本会保留。' : last.errorMessage || '模型处理未完成', 502)
      abort.signal.throwIfAborted()
      session.cancel = null // The task has reached its finalization boundary.
      const outcome=await finish('complete')
      if (!res.destroyed) sendEvent(res, 'done', { state: outcome.state })
    } catch (cause) {
      const error = modelAccountError ?? cause
      if (!res.headersSent) throw error
      const message=/timed? ?out|timeout/i.test(error.message||'')?'模型服务响应超时，本轮任务未完成；已保存修改保留。':error.message||'AI 任务失败'
      let settled = false
      if (finish) {
        try {
          await finish(abort.signal.aborted ? interrupted : 'failed', abort.signal.aborted ? undefined : message)
          settled = true
        } catch {
          if (!res.destroyed) sendEvent(res, 'status', { state: 'result-save-failed' })
        }
      }
      if (!res.destroyed) {
        if (abort.signal.aborted && settled) sendEvent(res, 'done', {state:interrupted})
        else sendEvent(res, 'error', { message, status: error.status })
      }
    } finally {
      unsubscribe?.()
      stopCommits?.()
      planListeners.delete(id)
      taskPlans.delete(id)
      taskChecklists.delete(id)
      if (previousTools) session.runtime.setActiveToolsByName(previousTools)
      req.off('aborted', disconnect)
      res.off('close', disconnect)
      session.cancel = null
      session.active = false
      if (res.headersSent && !res.destroyed) res.end()
      if (abort.signal.aborted) session.agent.abort()
    }
  }

  const makeTools = createDocumentToolFactory({
    store,
    taskChecklists,
    summary,
    taskPlans,
    planListeners
  })

  const getAgent = createDocumentSessions({root, sessions, initializing, taskChecklists, modelSettings, configuredModel, makeTools})

  const createMiddleware = createHttpRoutes({
    json,
    api,
    extensionByType,
    templates,
    readJson,
    readBody,
    store,
    modelSettings,
    configuredModel,
    publicModelSettings,
    accountClient,
    activeTasks,
    initializing,
    sessions,
    privateMetadata,
    documentForReopen,
    taskPlans,
    taskChecklists,
    planListeners,
    publicTaskResult,
    getAgent,
    currentRevision,
    chat,
    sendEvent,
    startMutation: () => {
      workspaceActivity++
      mutations++
      return () => { mutations-- }
    }
  })
  async function cleanSamples() {
    if (mutations || activeTasks.size || initializing.size) return
    const version = workspaceActivity
    await removeExpiredSamples({ store, templates,
      unchanged: () => version === workspaceActivity && !mutations && !activeTasks.size && !initializing.size })
  }

  return { createMiddleware, cleanSamples, stopCleaning: () => { workspaceActivity++ } }
}

const localRoot = resolve(process.env.DOCX_DATA_DIR || 'data/documents')
const appData = process.platform === 'win32'
  ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
const accountsRoot = join(process.env.DOCX_DATA_DIR ? localRoot : join(appData, '文序'), 'accounts')
export const workspaceStorageRoots = [...new Set([resolve('data/documents'), localRoot, accountsRoot])]
const localWorkspace = createWorkspace(localRoot)
const accountWorkspaces = new Map()
const workspaceHeader = 'x-studio-workspace'

function verifyWorkspace(req, userId) {
  if (req.headers[workspaceHeader] !== userId) throw problem('当前工作台的账号已变更，请重新登录。', 401)
}

export function createApiMiddleware(options = {}) {
  const local = localWorkspace.createMiddleware(options)
  const handlers = new WeakMap()
  return async (req, res, next) => {
    try {
      const { origin, host } = req.headers
      if (origin && origin !== `http://${host}` && origin !== `https://${host}`) throw problem('不允许跨站访问本地文档服务', 403)
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/iu.test(host ?? '')) throw problem('无效的本地服务地址', 403)
      const { pathname } = new URL(req.url, 'http://127.0.0.1')
      if (pathname.startsWith('/api/')) res.setHeader('cross-origin-resource-policy', 'same-origin')
      if (req.method === 'GET' && pathname === '/api/account/config') {
        return json(res, 200, { enabled: Boolean(accountClient), adminUrl: accountClient?.adminUrl })
      }
      if (accountClient && pathname.startsWith('/api/account/')) {
        if (req.method === 'POST' && (pathname === '/api/account/feedback' ||
          (pathname === '/api/account/logout' && req.headers[workspaceHeader]))) {
          verifyWorkspace(req, (await accountClient.authenticate(req)).user.id)
        }
        return await accountClient.proxy(req, res)
      }
      if (accountClient && /^\/api\/(?:documents|templates)(?:\/|$)/u.test(pathname)) {
        const { user } = await accountClient.authenticate(req)
        verifyWorkspace(req, user.id)
        let workspace = accountWorkspaces.get(user.id)
        if (!workspace) {
          workspace = createWorkspace(join(accountsRoot, user.id, 'documents'))
          accountWorkspaces.set(user.id, workspace)
        }
        let handler = handlers.get(workspace)
        if (!handler) {
          handler = workspace.createMiddleware(options)
          handlers.set(workspace, handler)
        }
        return await handler(req, res, next)
      }
      return await local(req, res, next)
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(res, error.status || 500, { error: error.message || '内部错误' })
      else if (!res.destroyed) res.end()
    }
  }
}

export function lockDocumentWorkspace() {
  const release = acquireWorkspaceLock(accountClient ? accountsRoot : localRoot)
  const workspaces = () => accountClient ? accountWorkspaces.values() : [localWorkspace]
  let cleaning = false
  const interval = setInterval(async () => {
    if (cleaning) return
    cleaning = true
    try {
      for (const workspace of workspaces()) await workspace.cleanSamples()
    } catch (error) {
      console.warn('样板清理暂未完成', error.code || error.name)
    } finally {
      cleaning = false
    }
  }, 60 * 60 * 1000)
  interval.unref()
  return () => {
    clearInterval(interval)
    for (const workspace of workspaces()) workspace.stopCleaning()
    release()
  }
}

export function startServer({ port = Number(process.env.PORT || 5173), staticRoot = resolve('dist') } = {}) {
  const release = lockDocumentWorkspace()
  const server = createServer(createApiMiddleware({ staticRoot }))
  server.once('close', release)
  const onListenError = () => {
    server.off('close', release)
    release()
  }
  server.once('error', onListenError)
  server.once('listening', () => server.off('error', onListenError))
  try {
    server.listen(port, '127.0.0.1')
  } catch (error) {
    onListenError()
    throw error
  }
  return server
}
