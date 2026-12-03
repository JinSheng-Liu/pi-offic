import assert from 'node:assert/strict'
import test from 'node:test'
import { Type, validateToolArguments } from '@earendil-works/pi-ai'
import { createDocumentToolset } from '../server/document-toolset.mjs'

test('the three document tools declare and execute only authorized operations', async () => {
  const calls = []
  const operations = ['inspect_document', 'apply_formatting', 'apply_layout_template', 'verify_formatting'].map(name => ({
    name,
    parameters: Type.Object({revision:Type.Integer({minimum:1})}, {additionalProperties:false}),
    execute(call, args) { calls.push({name, call, args}) },
  }))
  let allowed = new Set(['inspect_document', 'apply_layout_template', 'verify_formatting'])
  const toolset = createDocumentToolset(operations, () => allowed)
  assert.deepEqual(toolset.names(), ['inspect_document', 'apply_formatting', 'verify_formatting'])
  const formatting = toolset.tools.find(tool => tool.name === 'apply_formatting')
  const modelTool = {...formatting, parameters:toolset.modelParameters(formatting.name)}
  const call = {arguments:{request:{operation:'apply_layout_template',input:{revision:3}}}}
  const args = validateToolArguments(modelTool, call)
  await formatting.execute('apply', args)
  assert.deepEqual(calls, [{name:'apply_layout_template',call:'apply',args:{revision:3}}])
  assert.throws(() => validateToolArguments(modelTool, {arguments:{request:{operation:'apply_layout_template',input:{revision:0}}}}))
  assert.throws(() => validateToolArguments(modelTool, {arguments:{request:{operation:'apply_formatting',input:{revision:3}}}}))
  allowed = new Set(['inspect_document'])
  assert.deepEqual(toolset.names(), ['inspect_document'])
  assert.throws(() => formatting.execute('unauthorized', args), {status:422})
  assert.equal(calls.length, 1)
})
