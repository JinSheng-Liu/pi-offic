import { W } from '../package.mjs'

const englishOpening = /^(?:Thesis|Dissertation)\s+(?:for|submitted)\b/iu
const nodes = (node, name) => [...node.getElementsByTagNameNS(W, name)]
const text = node => nodes(node, 't').map(run => run.textContent).join('').replace(/\s+/gu, ' ').trim()

function findCoverOpening(blocks) {
  if (blocks.some(block => block.namespaceURI !== W || block.localName !== 'p')) return
  const paragraphs = blocks.map((node, index) => ({ node, index, text:text(node) }))
  const openings = paragraphs.filter(paragraph => englishOpening.test(paragraph.text))
  if (openings.length !== 1) return
  const opening = openings[0]
  const preceding = paragraphs.slice(0, opening.index).filter(paragraph => paragraph.text)
  const english = paragraphs.slice(opening.index).filter(paragraph => paragraph.text)
  if (!preceding.length || english.length < 2) return
  return {opening, preceding, english}
}

export function sampleCoverBoundary(blocks) {
  const cover = findCoverOpening(blocks)
  if (!cover) return
  const {opening, preceding} = cover
  const direct = nodes(opening.node, 'pageBreakBefore').some(node =>
    !['0','false','off'].includes(node.getAttributeNS(W, 'val')))
  const boundary = blocks.slice(preceding.at(-1).index+1, opening.index).some(node =>
    nodes(node, 'br').some(br => br.getAttributeNS(W, 'type') === 'page'))
  return {opening:opening.node, direct, boundary}
}
