import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { createDocumentPiSession } from '../server/pi/session-factory.ts'
import type { DocumentStoreLike } from '../server/pi/pi.types.ts'

test('native Pi compaction and restored session retain document tools and system rules', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-native-'))
  const requests: Array<Record<string, any>> = []
  let mode: 'history' | 'summary' | 'tool' | 'finish' = 'history'
  let readCalls = 0
  let session: Awaited<ReturnType<typeof createDocumentPiSession>>['session'] | undefined

  const endpoint = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const payload = JSON.parse(body)
    requests.push(payload)
    const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) => ({
      id: 'native',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'test-model',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })

    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (mode === 'tool') {
      mode = 'finish'
      assert.ok(payload.tools.some((tool: any) => tool.function.name === 'read_document'))
      assert.match(JSON.stringify(payload.messages), /PRESERVE_DOCUMENT/)
      res.write(
        `data: ${JSON.stringify(
          chunk({
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'read-doc-1',
                type: 'function',
                function: { name: 'read_document', arguments: '{}' },
              },
            ],
          }),
        )}\n\n`,
      )
      res.write(`data: ${JSON.stringify(chunk({}, 'tool_calls'))}\n\n`)
    } else {
      const content =
        mode === 'summary'
          ? '## Goal\nPreserve document; continue remaining formatting.'
          : mode === 'history'
            ? 'History '.repeat(1000)
            : 'Done'
      res.write(`data: ${JSON.stringify(chunk({ role: 'assistant', content }))}\n\n`)
      res.write(`data: ${JSON.stringify(chunk({}, 'stop'))}\n\n`)
    }
    res.end('data: [DONE]\n\n')
  })

  await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', () => resolve()))
  const address = endpoint.address() as { port: number }

  const fakeStore: DocumentStoreLike = {
    async metadata() {
      return { revision: 1, name: 'compaction.docx' }
    },
    async bytes() {
      readCalls++
      return new Uint8Array()
    },
    async readSnapshot() {
      return { revision: 1, bytes: new Uint8Array() }
    },
    async apply() {
      throw new Error('unexpected write')
    },
    async addCaptions() {
      throw new Error('unexpected captions')
    },
    workflow: {
      async execute() {
        throw new Error('unexpected workflow')
      },
    },
  }

  try {
    const model = {
      id: 'test-model',
      name: 'test',
      api: 'openai-completions' as const,
      provider: 'openai' as const,
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      reasoning: false,
      input: ['text' as const],
      contextWindow: 128_000,
      maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }

    const createSessionWithManager = async (manager: SessionManager) => {
      const created = await createDocumentPiSession({
        documentId: 'doc-compaction',
        agentDir: dir,
        model,
        apiKey: 'test-only',
        store: fakeStore,
        readInspection: async () => ({
          hash: 'abc',
          partCount: 1,
          paragraphs: [],
          tables: [],
          sections: [],
          captions: [],
          captionTargets: { figures: [], tables: [] },
          elements: {},
          limitations: [],
        }),
        getTask: () => undefined,
        getPlans: () => [],
        setPlans: () => {},
        emitPlanProgress: () => {},
        summarizeValues: () => [],
        sessionManager: manager,
        systemPrompt: 'PRESERVE_DOCUMENT',
        compaction: { keepRecentTokens: 100, reserveTokens: 1000 },
        includeSkillDirectory: false,
      })
      return created.session
    }

    const manager = SessionManager.create(dir, join(dir, 'sessions'))
    session = await createSessionWithManager(manager)
    await session.prompt('Preserve original text. Analyze formatting.', { expandPromptTemplates: false })
    await session.prompt('Continue analysis.', { expandPromptTemplates: false })

    const compactionEvents: string[] = []
    session.subscribe((event: any) => {
      if (event.type === 'compaction_start') compactionEvents.push(event.reason)
    })

    await session.setModel({ ...model, contextWindow: 3000 }, { persist: false })
    mode = 'summary'
    await session.prompt('Continue with existing rules.', { expandPromptTemplates: false })
    assert.ok(compactionEvents.includes('threshold'), 'native threshold automatically compacts')

    await session.setModel(model, { persist: false })
    mode = 'history'
    await session.prompt('More analysis before manual compaction.', { expandPromptTemplates: false })
    await session.prompt('Record remaining work.', { expandPromptTemplates: false })
    mode = 'summary'
    await session.compact('Keep original requirements and remaining work.')
    assert.ok(manager.getBranch().some((entry) => entry.type === 'compaction'))

    session.dispose()
    session = await createSessionWithManager(SessionManager.continueRecent(dir, join(dir, 'sessions')))
    mode = 'tool'
    await session.prompt('Read current document before continuing.', { expandPromptTemplates: false })
    assert.equal(readCalls, 1)
    assert.deepEqual(
      session.agent.state.tools.map((tool) => tool.name),
      ['read_document'],
    )
    assert.ok(requests.some((payload) => !payload.tools?.length), 'native summary request used')
  } finally {
    session?.dispose()
    endpoint.closeAllConnections()
    await new Promise<void>((resolve) => endpoint.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
