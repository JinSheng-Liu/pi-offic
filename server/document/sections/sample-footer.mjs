import { zipSync } from 'fflate'
import { attr, child, children, textOf } from '../ooxml-reader.mjs'
import { unpack, W, xml } from '../package.mjs'
import { encodeXml } from '../word-parts.mjs'
import { inspectFooters } from './footer-inspection.mjs'
import { ordinaryPage, pageParagraphs } from './footer-fields.mjs'
import { sectionNodes } from './nodes.mjs'

const total = /^\s*NUMPAGES\s*(?:\\\*\s*MERGEFORMAT\s*)?$/iu
const numericResult = /^\s*(?:\d+|[ivxlcdm]+)?\s*$/iu
const elements = (node,name) => [...node.getElementsByTagNameNS(W,name)]

function footerSections(parts) {
  const body = child(xml(parts['word/document.xml']).documentElement,'body')
  const sections = sectionNodes(body)
  const starts = new Map()
  let heading = ''
  for (const block of children(body)) {
    heading ||= textOf(block).normalize('NFKC').replace(/\s+/gu,'')
    const section = block.localName === 'sectPr' ? block : child(child(block,'pPr'),'sectPr')
    if (!section) continue
    starts.set(section,heading)
    heading = ''
  }
  return inspectFooters(parts,sections).map((section,index) => ({...section,heading:starts.get(sections[index])}))
}

function hasTotalField(footer) {
  const instructions = elements(footer,'instrText').map(node => node.textContent)
  return /\bNUMPAGES\b/iu.test(instructions.join('')) || instructions.some(value => /\bNUMPAGES\b/iu.test(value)) ||
    elements(footer,'fldSimple').some(node => /\bNUMPAGES\b/iu.test(attr(node,'instr')))
}

function runToken(run) {
  if (run.namespaceURI !== W || run.localName !== 'r') return null
  const payload = children(run).filter(node => node !== child(run,'rPr'))
  return payload.length === 1 && payload[0].namespaceURI === W ? payload[0] : null
}

function removableTotals(paragraph,pageParagraphSet) {
  const items = children(paragraph).filter(item => item !== child(paragraph,'pPr'))
  const tokens = items.map(runToken)
  const marker = (token,kind) => token?.localName === 'fldChar' && attr(token,'fldCharType') === kind
  const totals = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (item.namespaceURI === W && item.localName === 'fldSimple') {
      const instruction = attr(item,'instr')
      if (ordinaryPage.test(instruction)) continue
      const result = children(item).map(runToken)
      if (!total.test(instruction) || result.some(token => token?.localName !== 't') ||
          !numericResult.test(result.map(token => token.textContent).join(''))) return []
      totals.push(item)
      continue
    }
    if (elements(item,'p').some(node => pageParagraphSet.has(node))) continue
    const [begin,instruction,separator,result,end] = tokens.slice(index,index+5)
    if (!marker(begin,'begin') || instruction?.localName !== 'instrText' || !marker(separator,'separate') ||
        result?.localName !== 't' || !numericResult.test(result.textContent) || !marker(end,'end')) return []
    if (total.test(instruction.textContent)) totals.push(...items.slice(index,index+5))
    else if (!ordinaryPage.test(instruction.textContent)) return []
    index += 4
  }
  return totals
}

function removeStandaloneTotal(doc) {
  const root = doc.documentElement
  const pageParagraphSet = new Set(pageParagraphs(root).map(({p}) => p))
  const totals = children(root).filter(node => node.namespaceURI === W && node.localName === 'p')
    .flatMap(paragraph => removableTotals(paragraph,pageParagraphSet))
  for (const node of totals) node.parentNode.removeChild(node)
  return totals.length > 0
}

export function applySampleFooterTotals(bytes,reference,{preserveCover=false} = {}) {
  const parts = unpack(bytes), sampleParts = unpack(reference)
  const target = footerSections(parts), sample = footerSections(sampleParts)
  if (target.length !== sample.length) return bytes
  const eligible = new Map()
  target.forEach(({heading,footers},index) => {
    const corresponding = (index !== 0 || !preserveCover) && heading && sample[index].heading === heading &&
      [target,sample].every(sections => sections.filter(section => section.heading === heading).length === 1)
    for (const {path,type,valid} of footers) {
      if (!valid || eligible.get(path) === false) continue
      const match = corresponding && sample[index].footers.find(footer => footer.type === type && footer.valid)
      eligible.set(path,Boolean(match && !hasTotalField(xml(sampleParts[match.path]).documentElement)))
    }
  })
  let changed = false
  for (const [path,allowed] of eligible) {
    if (!allowed) continue
    const footer = xml(parts[path])
    if (!removeStandaloneTotal(footer)) continue
    parts[path] = encodeXml(footer)
    changed = true
  }
  return changed ? zipSync(parts) : bytes
}
