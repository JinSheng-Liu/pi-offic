import { W } from '../package.mjs'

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
