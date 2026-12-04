import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import {
  ALL_DOCUMENT_TOOLS,
  createDocumentPiSession,
  createTaskReadCache,
  createTaskResultPager,
  createDocumentLoopGuard,
  listDomainSkills,
  listPromptTemplates,
  loadLayeredSystemPrompt,
  readSkillDocument,
  resolveActiveToolsForTask,
} from '../server/pi/index.ts'
import { assertTaskPlanned } from '../server/pi/guards/scope.guard.ts'
import { buildToolDetailItems, toolOutputPreview } from '../server/pi/tool-preview.ts'
import type { DocumentStoreLike, DocumentTaskState } from '../server/pi/pi.types.ts'

test('.pi resource layer exposes layered system prompt, 5 skills, and 6 prompt templates', async () => {
  const prompt = loadLayeredSystemPrompt()
  assert.match(prompt, /你是文序/u)
  assert.match(prompt, /执行铁律/u)
  assert.match(prompt, /回复规范/u)

  const skills = listDomainSkills()
  assert.deepEqual(
    skills.map((item) => item.name),
    ['academic-thesis', 'business-report', 'docx-core', 'legal-contract', 'official-document'],
  )

  const thesisSkill = await readSkillDocument('academic-thesis')
  assert.match(String(thesisSkill.content), /学位论文/u)

  const thesisRef = await readSkillDocument('academic-thesis', 'thesis.json')
  assert.equal(thesisRef.skill, 'academic-thesis')
  assert.ok(thesisRef.data && typeof thesisRef.data === 'object')

  const thesisDetail = await readSkillDocument('academic-thesis', '学位论文细则.md')
  assert.match(String(thesisDetail.data), /中英文双封面/u)

  const gbDetail = await readSkillDocument('official-document', 'GB9704细则.md')
  assert.match(String(gbDetail.data), /22 行/u)

  const contractDetail = await readSkillDocument('legal-contract', '合同排版细则.md')
  assert.match(String(contractDetail.data), /显著提示/u)

  const reportDetail = await readSkillDocument('business-report', '报告标书细则.md')
  assert.match(String(reportDetail.data), /说明矩阵表/u)

  const templates = listPromptTemplates()
  assert.equal(templates.length, 6)
  assert.ok(templates.some((item) => item.name === '全文校排'))
  assert.ok(templates.some((item) => item.name === '格式体检'))
})

test('resolveActiveToolsForTask restricts tool surface cleanly by product mode', () => {
  assert.equal(ALL_DOCUMENT_TOOLS.length, 7)
  assert.deepEqual(resolveActiveToolsForTask({ mode: 'read' }), ['read_document', 'read_context', 'verify_document'])
  assert.deepEqual(resolveActiveToolsForTask({ mode: 'template' }), ['read_document', 'apply_template', 'verify_document'])
  assert.deepEqual(resolveActiveToolsForTask({ mode: 'local' }), ['read_document', 'format_content', 'verify_document'])
  assert.deepEqual(
    resolveActiveToolsForTask({ mode: 'ordinary', needsStructure: false, allowedOperations: new Set(['apply_formatting']) }),
    ['read_document', 'read_context', 'verify_document', 'format_content'],
  )
})

test('createDocumentPiSession wires 4 extensions, 7 tools, strips cwd, and blocks unauthorized calls', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'pi-docx-v2-'))
  const capturedPayloads: Array<Record<string, any>> = []
  let turnIndex = 0

  const mockModelServer = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    capturedPayloads.push(payload)

    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) => ({
      id: `chat-${turnIndex}`,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'mock-model',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })

    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (turnIndex === 0) {
      turnIndex++
      res.write(
        `data: ${JSON.stringify(
          chunk({
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call-skill',
                type: 'function',
                function: {
                  name: 'read_context',
                  arguments: JSON.stringify({ action: 'skill', skill: 'docx-core' }),
                },
              },
            ],
          }),
        )}\n\n`,
      )
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
    } else if (turnIndex === 1) {
      turnIndex++
      res.write(
        `data: ${JSON.stringify(
          chunk({
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call-blocked',
                type: 'function',
                function: {
                  name: 'format_content',
                  arguments: JSON.stringify({
                    revision: 1,
                    operations: [{ scope: 'body', font: { size: 12 } }],
                  }),
                },
              },
            ],
          }),
        )}\n\n`,
      )
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
    } else {
      turnIndex++
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content: '已完成规范读取并遵守只读边界。' }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`)
    }
    res.end('data: [DONE]\n\n')
  })

  await new Promise<void>((resolve) => mockModelServer.listen(0, '127.0.0.1', () => resolve()))
  const address = mockModelServer.address() as { port: number }

  const fakeStore: DocumentStoreLike = {
    async metadata() {
      return { revision: 1, name: 'sample.docx' }
    },
    async bytes() {
      return new Uint8Array()
    },
    async readSnapshot() {
      return { revision: 1, bytes: new Uint8Array() }
    },
    async apply() {
      throw new Error('should not be called in read-only task')
    },
    async addCaptions() {
      throw new Error('should not be called')
    },
    workflow: {
      async execute() {
        throw new Error('should not be called')
      },
    },
  }

  const task: DocumentTaskState = {
    currentRevision: 1,
    guidance: '本轮仅检查文档，禁止修改。',
    readOnly: true,
    requests: ['请检查当前文稿'],
    commits: [],
    requirements: [],
    intent: { mode: 'read', restrictions: [] },
    checklist: { items: [] },
    evidence: [],
    failedCalls: new Map(),
    metrics: {
      modelRequests: 0,
      modelHeadersMs: 0,
      modelStreamMs: 0,
      repeatedReads: 0,
      effectiveReads: 0,
      repeatedFailures: 0,
    },
    reads: createTaskReadCache(),
    pages: createTaskResultPager(),
    loop: createDocumentLoopGuard(),
    async persist() {},
    async verifyRequirements() {
      return []
    },
    async readAudit() {
      return []
    },
    async readFormatChecklist() {
      return []
    },
    async readSavedPlans() {
      return []
    },
    async recordTocRefresh() {},
  }

  let session: Awaited<ReturnType<typeof createDocumentPiSession>>['session'] | undefined
  try {
    const created = await createDocumentPiSession({
      documentId: 'doc-test-1',
      agentDir: tempDir,
      model: {
        id: 'mock-model',
        name: 'mock-model',
        api: 'openai-completions',
        provider: 'openai',
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        reasoning: false,
        input: ['text'],
        contextWindow: 128_000,
        maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      apiKey: 'test-only',
      store: fakeStore,
      readInspection: async () => ({ paragraphs: [], tables: [], sections: [], captions: [], captionTargets: { figures: [], tables: [] } }),
      getTask: () => task,
      getPlans: () => [],
      setPlans: () => {},
      emitPlanProgress: () => {},
      summarizeValues: () => [],
      sessionManager: SessionManager.inMemory(tempDir),
    })

    session = created.session
    const tools = ['read_document', 'read_context', 'format_content', 'verify_document'] as const
    task.activeTools = new Set(tools)
    session.setActiveToolsByName([...tools])

    let settled = false
    const unsubscribe = session.subscribe((event) => {
      if (event.type === 'agent_settled') settled = true
    })

    await session.prompt('请读取通用规范并检查文稿。', { expandPromptTemplates: false })
    unsubscribe()

    assert.equal(settled, true)
    assert.equal(capturedPayloads.length, 3)

    const firstSystem = capturedPayloads[0].messages[0].content as string
    assert.match(firstSystem, /你是文序/u)
    assert.match(firstSystem, /\[当前任务指引\]/u)
    assert.match(firstSystem, /docx-core/u)
    assert.doesNotMatch(firstSystem, /Current working directory:/u)

    const declaredTools = capturedPayloads[0].tools.map((tool: any) => tool.function.name).sort()
    assert.deepEqual(declaredTools, ['format_content', 'read_context', 'read_document', 'verify_document'])

    const toolResults = capturedPayloads[2].messages.filter((msg: any) => msg.role === 'tool')
    assert.match(String(toolResults[0].content), /排版核心操作手册/u)
    assert.match(String(toolResults[1].content), /本阶段仅复核，不允许修改文档/u)
  } finally {
    session?.dispose()
    mockModelServer.closeAllConnections()
    await new Promise<void>((resolve) => mockModelServer.close(() => resolve()))
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('read_skill is allowed before manage_checklist and error previews never return empty on blocked calls', () => {
  const ordinaryTask = {
    intent: { mode: 'ordinary', restrictions: [] },
    checklist: { requiresPlan: true, items: [] },
    readOnly: false,
    resumeReadOnly: false,
  } as unknown as DocumentTaskState

  // 查阅排版规范属于只读操作，必须在登记清单前放行
  assert.doesNotThrow(() => assertTaskPlanned(ordinaryTask, 'read_skill', { action: 'skill', skill: 'official-document' }))
  // 未登记清单的写入操作仍必须拦截
  assert.throws(() => assertTaskPlanned(ordinaryTask, 'apply_formatting', { operations: [] }), /执行修改前需要本次排版清单/u)

  // 被拦截或报错且 details 为空时，应从 content 提取可读错误信息
  const blockedEvent = {
    isError: true,
    result: {
      details: {},
      content: [{ type: 'text', text: '执行修改前需要本次排版清单。' }],
    },
  }
  assert.equal(toolOutputPreview(blockedEvent), '执行修改前需要本次排版清单。')
  assert.deepEqual(buildToolDetailItems('read_context', { action: 'skill', skill: 'official-document' }, blockedEvent), [
    { kind: 'error', label: '失败原因', text: '执行修改前需要本次排版清单。' },
  ])

  // 正常读取规范与登记清单生成面向用户的中文结构化条目
  const skillDetails = buildToolDetailItems(
    'read_context',
    { action: 'skill', skill: 'official-document', reference: 'GB9704细则.md' },
    { result: { details: { skill: 'official-document', reference: 'GB9704细则.md' } } },
  )
  assert.deepEqual(skillDetails, [
    { kind: 'kv', label: '参考规范', text: '党政机关公文规范' },
    { kind: 'kv', label: '细则文档', text: 'GB9704细则.md' },
  ])

  const checklistDetails = buildToolDetailItems(
    'manage_checklist',
    {},
    {
      result: {
        details: {
          items: [
            { id: 'body', label: '统一正文仿宋三号', target: '正文第3至14段', state: 'pending' },
          ],
        },
      },
    },
  )
  assert.deepEqual(checklistDetails, [
    { kind: 'item', label: '待执行', text: '统一正文仿宋三号（正文第3至14段）' },
  ])
})
