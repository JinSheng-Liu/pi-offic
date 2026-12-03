import assert from 'node:assert/strict'

const reads = ['inspect_document', 'analyze_formatting', 'audit_numbering', 'audit_reference_front_matter',
  'read_task_request', 'read_task_report']

export function documentModelDelta(delta) {
  if (!delta.tool_calls) return delta
  return {...delta, tool_calls:delta.tool_calls.map(call => {
    const {name:operation, arguments:input} = call.function
    const name = reads.includes(operation) ? 'inspect_document'
      : operation === 'verify_formatting' ? operation : 'apply_formatting'
    return {...call, function:{name, arguments:JSON.stringify({request:{operation, input:JSON.parse(input)}})}}
  })}
}

export function declaredDocumentOperations(tools) {
  const declared = []
  for (const {function:{name, parameters}} of tools ?? []) {
    assert.ok(['inspect_document', 'apply_formatting', 'verify_formatting'].includes(name), name)
    const request = parameters.properties.request
    for (const entry of request.anyOf ?? [request]) {
      declared.push({name:entry.properties.operation.const, parameters:entry.properties.input})
    }
  }
  return declared
}
