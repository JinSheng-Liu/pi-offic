import assert from 'node:assert/strict'
import test from 'node:test'
import { createFormatContentTool } from '../server/pi/tools/format-content.tool.ts'
import { createDocxGuardExtension } from '../server/pi/extensions/docx-guard.ext.ts'
import {
  ALL_DOCUMENT_TOOLS,
  resolveActiveToolsForTask,
  resolvePolicyOperationName,
} from '../server/pi/index.ts'

test('the 7 first-class document tools activate cleanly by task mode and resolve policy operations', () => {
  assert.deepEqual(ALL_DOCUMENT_TOOLS, [
    'read_document',
    'read_context',
    'format_content',
    'format_structure',
    'apply_template',
    'manage_checklist',
    'verify_document',
  ])

  assert.deepEqual(resolveActiveToolsForTask({ mode: 'read' }), [
    'read_document',
    'read_context',
    'verify_document',
  ])
  assert.deepEqual(resolveActiveToolsForTask({ mode: 'template' }), [
    'read_document',
    'apply_template',
    'verify_document',
  ])
  assert.deepEqual(resolveActiveToolsForTask({ mode: 'local' }), [
    'read_document',
    'format_content',
    'verify_document',
  ])
  assert.deepEqual(
    resolveActiveToolsForTask({
      mode: 'ordinary',
      allowedOperations: new Set(['inspect_document', 'apply_formatting', 'update_task_checklist']),
    }),
    ['read_document', 'read_context', 'verify_document', 'format_content', 'manage_checklist'],
  )
  assert.deepEqual(
    resolveActiveToolsForTask({
      mode: 'ordinary',
      allowedOperations: new Set(['inspect_document', 'update_native_toc', 'update_task_checklist']),
    }),
    ['read_document', 'read_context', 'verify_document', 'format_structure', 'manage_checklist'],
  )

  assert.equal(resolvePolicyOperationName('read_document', { action: 'analyze' }), 'analyze_formatting')
  assert.equal(resolvePolicyOperationName('read_context', { action: 'skill' }), 'read_skill')
  assert.equal(resolvePolicyOperationName('format_content', {}), 'apply_formatting')
  assert.equal(resolvePolicyOperationName('format_structure', { action: 'update_toc' }), 'update_native_toc')
  assert.equal(resolvePolicyOperationName('format_structure', { action: 'page_numbers' }), 'set_section_page_numbers')
  assert.equal(resolvePolicyOperationName('apply_template', { action: 'template' }), 'apply_layout_template')
  assert.equal(resolvePolicyOperationName('apply_template', { action: 'full' }), 'apply_full_format')
  assert.equal(resolvePolicyOperationName('manage_checklist', {}), 'update_task_checklist')
  assert.equal(resolvePolicyOperationName('verify_document', {}), 'verify_formatting')
})

test('a malformed text batch identifies the operation and never reaches storage', async () => {
  const tool = createFormatContentTool({} as any)
  const schema = (tool.parameters as any).properties.operations.items.anyOf
  const textSchema = schema.find((branch: any) => branch.properties?.scope?.const === 'text')
  assert.ok(textSchema.required.includes('indices'))
  assert.equal(textSchema.properties.indices.minItems, 1)
  const result = await tool.execute('bad-batch', {
    revision: 1,
    operations: [{ scope: 'text', text: '小标题', font: { bold: true } }],
    batches: [{ end: 1, label: '行内小标题', itemId: 'inline-heading' }],
  } as any)
  assert.equal(result.isError, true)
  assert.equal(result.details.committed, false)
  assert.deepEqual(result.details.issues, [{ batch: 1, label: '行内小标题', operation: 1, message: '段落索引无效' }])
})

test('checklist rejection is reconsidered after planning and skill reads remain available', async () => {
  const task = { intent: { mode: 'ordinary', restrictions: [] }, checklist: { requiresPlan: true, items: [] }, currentRevision: 1, requirements: [], requests: [], failedCalls: new Map(), metrics: { repeatedFailures: 0 } }
  let handle: (event: any) => Promise<any>
  createDocxGuardExtension({ getTask: () => task } as any)({ on(name: string, listener: typeof handle) {
    if (name === 'tool_call') handle = listener
  }} as any)
  const event = { toolName: 'format_content', toolCallId: 'write', input: { revision: 1, operations: [] } }
  assert.equal((await handle(event)).block, true)
  assert.equal(task.failedCalls.size, 0)
  assert.equal(await handle({ toolName: 'read_context', toolCallId: 'skill', input: { action: 'skill' } }), undefined)
  task.checklist.items.push({ id: 'heading' })
  assert.equal(await handle(event), undefined)
})
