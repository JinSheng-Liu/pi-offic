import { Type } from '@earendil-works/pi-ai'
import { problem } from './document/package.mjs'

// 操作保留各自的参数约束，Pi 只获得三个文档工具。
const readOperations = new Set(['inspect_document', 'analyze_formatting', 'audit_numbering',
  'audit_reference_front_matter', 'read_task_request', 'read_task_report'])

const groups = {
  inspect_document: { label: '读取文档', description: '读取文档或排版上下文。按本次要求选择所需的操作和范围。' },
  apply_formatting: { label: '修改文档格式', description: '提交已确认的 JSON 排版操作。包含目标、属性和待办关联；使用刚读到的文档版本。' },
  verify_formatting: { label: '检查是否修改完成', description: '检查当前文档版本是否满足排版要求。只读取核验结果。' },
}

export function documentToolGroup(operation) {
  if (readOperations.has(operation)) return 'inspect_document'
  return operation === 'verify_formatting' ? operation : 'apply_formatting'
}

export function createDocumentToolset(operations, allowedOperations) {
  const byName = new Map(operations.map(operation => [operation.name, operation]))
  const available = (name, allowed) => operations.filter(operation =>
    documentToolGroup(operation.name) === name && (!allowed || allowed.has(operation.name)))
  const parameters = (entries) => Type.Object({
    request: Type.Union(entries.map(operation => Type.Object({
      operation: Type.Literal(operation.name, {description:operation.description}),
      input: operation.parameters,
    }, {additionalProperties:false}))),
  }, {additionalProperties:false})

  function execute(name, call, request, signal, ...rest) {
    const operation = byName.get(request.operation)
    if (!operation || documentToolGroup(operation.name) !== name || !allowedOperations()?.has(operation.name)) {
      throw problem('本阶段没有开放该文档操作。', 422)
    }
    return operation.execute(call, request.input, signal, ...rest)
  }

  return {
    execute,
    names() {
      return Object.keys(groups).filter(name => available(name, allowedOperations()).length)
    },
    // 运行参数覆盖全部已实现操作，模型端只声明本任务可用的子集。
    tools: Object.entries(groups).map(([name, group]) => ({
      name, ...group, parameters:parameters(available(name)), executionMode:'sequential',
      execute: (call, {request}, signal, ...rest) => execute(name, call, request, signal, ...rest),
    })),
    modelParameters(name) {
      const entries = available(name, allowedOperations())
      return entries.length ? parameters(entries) : undefined
    },
  }
}
