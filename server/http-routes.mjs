import { publicReplyText } from './public-reply-text.mjs'
import { currentChecklistItem, currentTaskGuidance, isClosedTaskItem } from './task-lifecycle.mjs'
import { readTaskResult } from './task-result.mjs'
import { readFile } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { inspect, problem } from './engine.mjs'
import { checkTemplateId } from './layout-templates.mjs'
import { retiredTemplateItems, templateTaskSummary } from './document/templates/layout-template.mjs'
import { extractTemplateFromInspection } from './document/templates/template-extract.mjs'
import { readTemplateSpecification } from './document/templates/template-specification.mjs'
import { supplementTemplateSpecification } from './document/templates/template-spec-model.mjs'
import { runDocumentJob } from './document/document-jobs.mjs'
import { parseUserMessage } from '../shared/chat-user-message.ts'
import { sampleFrontMatterRegions } from './document/front-matter/sample-front-matter.mjs'

export function createHttpRoutes({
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
  startMutation,
}) {


  function createApiMiddleware({ staticRoot } = {}) {
    return async (req, res, next = () => { res.writeHead(404); res.end() }) => {
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname
      if (!pathname.startsWith(api)) {
        if (staticRoot && req.method === 'GET' && !pathname.startsWith('/@') && !pathname.includes('..')) {
          const relative = pathname === '/' ? 'index.html' : pathname.slice(1)
          const file = resolve(staticRoot, relative)
          if (file.startsWith(`${resolve(staticRoot)}${sep}`) || file === join(resolve(staticRoot), 'index.html')) {
            try { const data = await readFile(file); res.writeHead(200, { 'content-type': extensionByType[extname(file)] || 'application/octet-stream' }); res.end(data); return }
            catch { if (extname(pathname) === '') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(await readFile(join(staticRoot, 'index.html'))); return } }
          }
        }
        return next()
      }
      const finishMutation = ['POST', 'PUT', 'DELETE'].includes(req.method) ? startMutation() : undefined
      try {
        const url = new URL(req.url, 'http://127.0.0.1')
        const pathname = url.pathname
        if (pathname === `${api}/templates`) {
          if (req.method === 'GET') return json(res, 200, { templates: await templates.list() })
          if (req.method === 'POST') return json(res, 201, await templates.save(await readJson(req)))
          throw problem('模板请求方法不支持', 405)
        }
        if ([`${api}/templates/extract`, `${api}/templates/extract-draft`, `${api}/templates/extract-local-sample`].includes(pathname)) {
          if (req.method !== 'POST') throw problem('模板提取仅支持 POST 请求', 405)
          const localSample = pathname.endsWith('/extract-local-sample')
          const contentType = String(req.headers['content-type'] || '')
          if (localSample && !contentType.startsWith('application/vnd.openxmlformats-officedocument.wordprocessingml.document')) throw problem('请上传 DOCX 排版样板',415)
          let bytes, name, source
          if (contentType.startsWith('application/vnd.openxmlformats-officedocument.wordprocessingml.document')) {
            bytes = await readBody(req, 20 * 1024 * 1024)
            if (!bytes.length) throw problem('上传的样板 DOCX 文件为空')
            name = url.searchParams.get('name') || ''
          } else {
            const body = await readJson(req)
            const documentId = checkTemplateId(body?.documentId)
            const meta = await store.metadata(documentId)
            if (body.revision !== undefined && body.revision !== meta.revision) {
              throw problem('当前文档版本已变化，请重新加载后再提取', 409)
            }
            bytes = await store.bytes(documentId, meta.revision)
            name = meta.name
            source = { documentId, revision: meta.revision }
          }
          const inspected = await inspect(bytes)
          const specification = readTemplateSpecification(inspected)
          const settings = { ...modelSettings }
          if (!localSample && specification.pending.length) {
            if (accountClient) {
              const model = await accountClient.requireUser(req).catch(() => undefined)
              if (model) settings.model = model
              else settings.apiKey = ''
              settings.fetch = accountClient.modelFetch(req)
            }
            await supplementTemplateSpecification(specification, settings, configuredModel(settings))
          }
          const extracted = extractTemplateFromInspection(inspected, name, bytes, specification)
          if (sampleFrontMatterRegions(bytes).length) extracted.frontMatterSource = await store.saveSampleSource(bytes)
          if (localSample) return json(res,200,{ name:extracted.name, rules:extracted.rules,
            ...(extracted.frontMatterSource && {frontMatterSource:extracted.frontMatterSource}),
            omitted:extracted.issues.filter(issue=>issue.state!=='source').length, unresolvedRequirements:extracted.unresolvedRequirements,
            requirementDetails:extracted.requirementDetails,
            unusableLinkedDirectory:extracted.unusableLinkedDirectory })
          if (pathname.endsWith('/extract-draft')) return json(res, 200, { ...extracted, ...(source ? { source } : {}) })
          const saved = await templates.save(extracted)
          return json(res, 201, { ...extracted, ...saved, ...(source ? { source } : {}) })
        }
        const templateRoute = pathname.match(/^\/api\/templates\/([^/]+)$/)
        if (templateRoute) {
          const id = checkTemplateId(templateRoute[1])
          if (req.method === 'PUT') {
            const input = await readJson(req)
            return json(res, 200, await templates.save(input, id, input?.version))
          }
          if (req.method === 'DELETE') {
            await templates.remove(id, Number(url.searchParams.get('version')))
            return json(res, 200, { ok: true })
          }
          throw problem('模板请求方法不支持', 405)
        }
        if (req.method === 'GET' && pathname === `${api}/health`) return json(res, 200, { ok: true, capabilities: ['east-asian-fonts', 'text-range-format', 'pagination-flags', 'mixed-text-ranges', 'explicit-line-spacing', 'latin-font-slot', 'document-commit-events', 'single-working-document', 'structural-body-exclusions', 'locked-sample-execution', 'template-target-readback', 'native-toc-page-cache'], modelConfigured: (await publicModelSettings()).configured, testMode: process.env.DOCX_TEST_MODE === '1' })
        if (req.method === 'GET' && pathname === `${api}/settings/model`) return json(res, 200, await publicModelSettings())
        if (req.method === 'PUT' && pathname === `${api}/settings/model`) {
          if (accountClient) throw problem('内置模型由管理员配置', 403)
          if ((activeTasks.size > 0 || initializing.size > 0)) throw problem('AI 任务运行期间不能切换模型设置', 409)
          const settings = await readJson(req)
          if ((activeTasks.size > 0 || initializing.size > 0)) throw problem('AI 任务运行期间不能切换模型设置', 409)
          if (typeof settings.apiKey !== 'string' || settings.apiKey.length > 500) throw problem('API 密钥无效')
          if (typeof settings.model !== 'string' || !/^[\w.-]{1,100}$/.test(settings.model)) throw problem('模型名称无效')
          let endpoint
          try { endpoint = new URL(settings.baseUrl) } catch { throw problem('模型地址必须是有效的 HTTP 或 HTTPS URL') }
          if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw problem('模型地址无效')
          modelSettings.apiKey = settings.apiKey.trim() || modelSettings.apiKey
          modelSettings.model = settings.model
          modelSettings.baseUrl = endpoint.toString().replace(/\/$/, '')
          for(const session of sessions.values())session.runtime.dispose()
          sessions.clear()
          return json(res, 200, await publicModelSettings())
        }
        if (req.method === 'GET' && pathname === `${api}/documents`) {
          const { documents, unavailable } = await store.list()
          return json(res, 200, { documents: documents.map(privateMetadata), unavailable })
        }
        if (req.method === 'POST' && pathname === `${api}/documents`) {
          const isDocx = String(req.headers['content-type'] || '').startsWith('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
          const payload = await readBody(req, 20 * 1024 * 1024)
          if (!isDocx && payload.length) throw problem('上传文件必须使用 DOCX Content-Type；新建空白文档请发送空请求', 415)
          if (isDocx && !payload.length) throw problem('上传的 DOCX 文件为空')
          const bytes = isDocx ? payload : undefined
          const meta = await store.create(url.searchParams.get('name') || undefined, bytes)
          return json(res, 201, privateMetadata(meta))
        }
        const match = pathname.match(/^\/api\/documents\/([a-f0-9-]{36})(?:\/(file|outline|validate|format|style-impact|style-update|chat|pause|task|toc-pages|task-directory-layout|candidate-preview))?$/)
        if (!match) throw problem('API 路径不存在', 404)
        const [, id, action] = match
        if (['PUT', 'POST'].includes(req.method) && ['file', 'format', 'style-impact', 'style-update','toc-pages'].includes(action) && activeTasks.has(id)) throw problem('请等待该文档的校排任务暂停或结束', 409)
        if (req.method === 'GET' && !action) return json(res, 200, privateMetadata(await documentForReopen(id)))
        if (req.method === 'DELETE' && !action) {
          if (activeTasks.has(id) || initializing.has(id)) throw problem('该文档正在执行 AI 任务，请先停止任务', 409)
          const session = sessions.get(id)
          if (session) {
            try { session.runtime.dispose() } catch { /* ignore */ }
            sessions.delete(id)
          }
          taskPlans.delete(id)
          taskChecklists.delete(id)
          planListeners.delete(id)
          return json(res, 200, await store.remove(id))
        }
        if (req.method === 'GET' && action === 'task') {
          const folder = store.folder(id)
          const task = await readTaskResult(folder)
          if (task?.templateSnapshot && !task.templateApplication) task.templateApplication = {
            ...templateTaskSummary(task.templateSnapshot), rulesVerified: false,
          }
          const active = activeTasks.has(id)
          const document = await documentForReopen(id, task)
          if (task && !active) {
            if (task.taskId === document.activeTask?.id) {
              task.state = document.activeTask.state === 'running' ? 'paused' : document.activeTask.state
              task.currentRevision = document.revision
              task.committedRevisions = document.activeTask.steps.map(({revision, summary}) => ({revision, summary}))
            } else {
              task.state = document.closedTask?.id === task.taskId && document.closedTask.state === 'finished' ? 'complete' : 'closed'
            }
          }
          return json(res,200,{result:publicTaskResult(task),active})
        }
        if (req.method === 'GET' && action === 'candidate-preview') {
          const { bytes, sequence } = store.readCandidatePreview(id, url.searchParams.get('key'))
          res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'cache-control': 'no-store', 'x-candidate-sequence': String(sequence) })
          return res.end(bytes)
        }
        if (req.method === 'GET' && action === 'file') {
          const requested = url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined
          const snapshot = await store.readSnapshot(id, requested)
          res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'cache-control': 'no-store', 'x-document-revision': String(snapshot.revision) }); return res.end(snapshot.bytes)
        }
        if (req.method === 'GET' && ['outline', 'validate'].includes(action)) {
          const expected = url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined
          const { bytes, revision, validation } = await store.readSnapshot(id, expected)
          return json(res, 200, { revision, ...(await inspect(bytes)), ...(action === 'validate' ? {validation} : {}) })
        }
        if (req.method === 'GET' && action === 'chat') {
          const session = await getAgent(id)
          const priorUserTexts = []
          const requestTemplates = new Map()
          let pendingTemplate
          for (const entry of session.sessionManager.getBranch()) {
            if (entry.type==='custom' && entry.customType==='document-request-template') pendingTemplate=entry.data
            if (entry.type==='message' && entry.message.role==='user') {
              const message=entry.message
              const key=typeof message.content==='string' ? message.content : message.content.filter(part=>part.type==='text').map(part=>part.text).join('')
              if (pendingTemplate?.request===key) requestTemplates.set(JSON.stringify([message.timestamp,key]),pendingTemplate.template)
              pendingTemplate=undefined
            }
          }
          let internalVisual=false
          const messages = session.sessionManager.buildSessionContext().messages
            .filter(message => message.role === 'user' || message.role === 'assistant')
            .map(message => ({ role: message.role, timestamp:message.timestamp,
              toolTurn: message.role==='assistant' && message.stopReason==='toolUse', text: typeof message.content === 'string'
              ? message.content : message.content.filter(part => part.type === 'text').map(part => part.text).join(''),
            })).reduce((out,message)=>{
              if(message.role==='user')internalVisual=/^\[宿主(?:视觉收尾|版面复核)：/u.test(message.text)
              if(internalVisual)return out
              if (message.role === 'assistant') message.text = publicReplyText(message.text)
              const last = out.at(-1)
              if (message.role==='user'&&/^\[宿主任务检查：/u.test(message.text)) {
                while (out.at(-1)?.role==='assistant' && !out.at(-1).updates?.length) out.pop()
                if (out.at(-1)?.role==='assistant') out.at(-1).text = ''
              } else if (message.toolTurn && message.text.trim()) {
                // 只恢复模型公开发出的工具前说明，私有内容块不会进入此投影。
                const reply = last?.role==='assistant' && !last.text ? last : {role:'assistant',text:'',updates:[]}
                if (reply !== last) out.push(reply)
                reply.updates.push(message.text.trim())
              } else if (message.text) {
                if (message.role==='assistant' && last?.role==='assistant' && !last.text) last.text=message.text
                else out.push(message)
              }
              return out
            },[])
            .map(({timestamp,toolTurn,...message}) => {
              if (message.role !== 'user') return message
              const {text,template:legacyTemplate} = parseUserMessage(message.text,priorUserTexts)
              const template=requestTemplates.get(JSON.stringify([timestamp,message.text])) ?? legacyTemplate
              if (text) priorUserTexts.push(text)
              return template ? { ...message, text, template } : { ...message, text }
            })
            .filter(message => message.text || message.updates?.length)
          const task=await readTaskResult(store.folder(id))
          const document = await documentForReopen(id, task)
          const { activeTask, closedTask, revision } = document
          const templateTask = task?.templateSnapshot && (task.taskId === activeTask?.id ||
            (task.templateSnapshot.template.sample && task.state === 'complete' && task.currentRevision === revision)) ? task : null
          const templateResult = templateTask?.templateSnapshot ? {
            taskId: templateTask.taskId,
            state: templateTask.state,
            currentRevision: templateTask.currentRevision,
            templateApplication: templateTask.templateApplication ? {...templateTask.templateApplication,
              results:templateTask.templateApplication.results?.filter(item=>!retiredTemplateItems.has(item.id)) ?? []} : {
              ...templateTaskSummary(templateTask.templateSnapshot), rulesVerified: false,
            },
          } : null
          const matchesTask = task && (task.taskId === activeTask?.id || task.taskId === closedTask?.id)
          let lastAssistant = messages.at(-1)
          if (matchesTask && lastAssistant?.role === 'user' && task.request?.trim().endsWith(lastAssistant.text)) {
            lastAssistant = { role:'assistant', text:'' }
            messages.push(lastAssistant)
          }
          if (matchesTask && lastAssistant?.role === 'assistant' && task.checklist?.items.length) {
            lastAssistant.steps=task.checklist.items.map(currentChecklistItem).filter(item=>item && !retiredTemplateItems.has(item.id.replace(/^template-/u,''))).map(item=>({id:`requirement-${item.id}`,category:'checklist',state:item.state,
              label:item.label,detail:[...new Set([item.reason,item.question].filter(Boolean))].join('；')}))
          }
          if (matchesTask && lastAssistant?.role === 'assistant') {
            lastAssistant.savedChanges=Boolean((task.taskId === activeTask?.id ? activeTask.steps : task.committedRevisions)?.length)
            if (activeTask && task.taskId === activeTask.id) {
              lastAssistant.status = activeTasks.has(id) ? '任务仍在运行'
                : activeTask.state === 'paused' || activeTask.state === 'running' ? '已暂停'
                  : activeTask.state === 'failed' ? '未完成' : '部分完成'
              if (activeTask.state === 'failed') lastAssistant.taskNote = task.error
              else if (activeTask.state === 'partial' && !templateTask && !lastAssistant.taskNote && !lastAssistant.steps?.some(item => !isClosedTaskItem(item))) lastAssistant.taskNote = currentTaskGuidance(task)
            } else if (closedTask?.id === task.taskId && closedTask.state === 'finished') {
              lastAssistant.status = task.templateApplication?.rulesVerified ? '模板已应用'
                : task.committedRevisions?.length ? '校排已完成' : '对话结束'
            }
          }
          return json(res, 200, { messages, templateResult })
        }
        if (req.method === 'PUT' && action === 'task-directory-layout') {
          const {key, pages} = await readJson(req) ?? {}
          const pending = taskChecklists.get(id)?.directoryLayout
          if (!pending) throw problem('当前任务没有待收取的目录页码。', 409)
          pending.accept(key, currentRevision(req), pages)
          return json(res, 202, {accepted:true})
        }
        if (req.method === 'PUT' && action === 'toc-pages') {
          const {pages} = await readJson(req) ?? {}
          return json(res, 200, privateMetadata(await store.saveTocPages(id, currentRevision(req), pages)))
        }
        if (req.method === 'PUT' && action === 'file') {
          const bytes = await readBody(req, 20 * 1024 * 1024)
          return json(res, 200, privateMetadata(await store.save(id, currentRevision(req), bytes)))
        }
        if (req.method === 'POST' && action === 'format') {
          const body = await readJson(req)
          let result
          if (body.expectedParagraph !== undefined) {
            const { expectedParagraph: target, operations, revision } = body
            if (!target || !Number.isSafeInteger(target.index) || target.index < 0 || typeof target.text !== 'string' || !target.text.trim() ||
                !Array.isArray(operations) || operations.length !== 1 || operations[0]?.scope !== 'namedStyle' ||
                operations[0]?.indices?.length !== 1 || operations[0].indices[0] !== target.index) throw problem('另存样式须绑定到单个已保存正文段落')
            result = await store.workflow.execute(id,revision,{kind:'format',operations,expectedParagraph:target})
          } else result = await store.apply(id,body.revision,body.operations)
          return json(res, 200, { document: privateMetadata(result.document), affected: result.affected, validation: result.validation })
        }
        if (req.method === 'POST' && ['style-impact','style-update'].includes(action)) {
          const body = await readJson(req)
          const keys = action === 'style-update' ? ['revision','styleId','font','confirmation'] : ['revision','styleId','font']
          if (!body || Object.keys(body).some(key=>!keys.includes(key)) || !Number.isSafeInteger(body.revision) || body.revision < 1) throw problem('样式操作需要已保存工作稿的准确版本')
          const { revision, styleId, font, confirmation } = body
          if (action === 'style-impact') {
            const snapshot = await store.readSnapshot(id,revision)
            return json(res,200,await runDocumentJob('style-impact',{bytes:snapshot.bytes,input:{styleId,font},revision}))
          }
          if (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/u.test(confirmation)) throw problem('请先核对影响范围并确认更新')
          const result = await store.workflow.execute(id,revision,{kind:'update-style',styleId,font,confirmation})
          return json(res,200,{document:privateMetadata(result.document),affected:result.affected})
        }
        if (req.method === 'POST' && action === 'chat') return await chat(req, res, id)
        if (req.method === 'POST' && action === 'pause') {
          const session = sessions.get(id)
          if (!session?.cancel) throw problem('没有正在执行的校排任务', 409)
          session.cancel()
          return json(res, 202, { state: 'pausing' })
        }
        throw problem('API 操作不存在', 404)
      } catch (error) {
        if (!res.headersSent && !res.destroyed) json(res, error.status || 500, { error: error.message || '内部错误' })
        else if (!res.destroyed) { sendEvent(res, 'error', { message: error.message || 'AI 任务失败', status: error.status }); res.end() }
      } finally { finishMutation?.() }
    }
  }

  return createApiMiddleware
}
