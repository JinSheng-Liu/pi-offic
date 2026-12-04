import { W } from '../package.ts'

export function sectionNodes(documentBody) {
  return Array.from(documentBody.getElementsByTagNameNS(W, 'sectPr')).filter(section => {
    let parent = section.parentNode
    while (parent && parent !== documentBody) {
      if (parent.namespaceURI === W && parent.localName === 'sectPrChange') return false
      parent = parent.parentNode
    }
    return parent === documentBody
  })
}

// 同一类型的页眉页脚沿用上一节的引用，直到当前节覆盖该类型。
export function sectionStoryReferences(sections, kind, readReference) {
  const inherited = new Map()
  return sections.map(section => {
    const refs = new Map()
    for (const node of section.childNodes) {
      if (node.namespaceURI !== W || node.localName !== `${kind}Reference`) continue
      const {type, story} = readReference(node, refs)
      refs.set(type, node)
      inherited.set(type, story)
    }
    return {refs, effective:new Map(inherited)}
  })
}
