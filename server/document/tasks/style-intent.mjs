import { problem } from '../package.mjs'

export function requireExplicitStyleCreation(operations, requests = []) {
  if (!operations.some(op => op?.scope === 'namedStyle' || op?.scope === 'characterStyle')) return
  const names = new Set()
  for (const request of requests) {
    const clauses = request.split(/[。；;！？!?\r\n]/u)
    if (clauses.some(clause => /(?:不要|不得|禁止|无需|不允许).{0,24}(?:创建|新增|新建|另存).{0,12}样式/u.test(clause))) { names.clear(); continue }
    for (const clause of clauses) {
      const match = /^(?:请\s*)?(?:将[^，,]{1,80}?\s*)?(?:另存为|新建|创建|新增)(?:一个)?(?:命名|段落|字符|可复用)?样式\s*(?:名为\s*)?(?:“([^”]+)”|「([^」]+)」|"([^"]+)")(?=\s*(?:$|[，,]))/u.exec(clause.trim())
      if (match) names.add((match[1] ?? match[2] ?? match[3]).trim())
    }
  }
  for (const op of operations) if (['namedStyle','characterStyle'].includes(op?.scope) &&
      (typeof op.styleName !== 'string' || !names.has(op.styleName.trim()))) {
    throw problem('局部格式请用直接格式；只有用户明确要求「另存为样式“名称”」时才可创建命名样式。',422)
  }
}
