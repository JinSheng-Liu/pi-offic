import { posix } from 'node:path'
import { problem, W, xml } from '../package.ts'
import { docRels, R } from '../word-parts.ts'
import { sectionStoryReferences } from './nodes.ts'

const elements = node => [...(node?.childNodes || [])].filter(n => n.nodeType === 1)
const descendants = (node, name) => [...node.getElementsByTagNameNS(W, name)]
const attr = (node, name) => node?.getAttributeNS(W, name)
const pageField = /^\s*PAGE(?:\s|$)/iu
export const ordinaryPage = /^\s*PAGE\s*(?:\\\*\s*MERGEFORMAT\s*)?$/iu

export function footerRelationships(parts) {
  const rels = parts[docRels] ? xml(parts[docRels]) : null
  const byId = new Map(elements(rels?.documentElement).map(node => [node.getAttribute('Id'), node]))
  return { rels, byId }
}

// 页脚可从前一节继承。读取保留损坏引用的诊断，写入时拒绝此类引用。
export function resolveFooterSections(parts, sections, {writing = false} = {}) {
  const {byId} = footerRelationships(parts)
  return sectionStoryReferences(sections, 'footer', ref => {
    const relationship = byId.get(ref.getAttributeNS(R, 'id'))
    const target = relationship?.getAttribute('Target')
    const external = relationship?.getAttribute('TargetMode') === 'External'
    const path = target && !external
      ? (target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join('word', target)))
      : null
    if (writing) {
      if (!relationship || external || !relationship.getAttribute('Type').endsWith('/footer')) throw problem('页脚关系无效', 422)
      if (!path || !/^word\/[^/]+\.xml$/.test(path) || !parts[path]) throw problem('页脚路径无效', 422)
    }
    return {type:attr(ref, 'type') || 'default', story:path}
  }).map(({effective}) => effective)
}
const MC='http://schemas.openxmlformats.org/markup-compatibility/2006'
const WP='http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const VML='urn:schemas-microsoft-com:vml'
const WPS='http://schemas.microsoft.com/office/word/2010/wordprocessingShape'
const inParagraph=(p,name)=>descendants(p,name).filter(n=>{
  let parent=n.parentNode
  while(parent&&!(parent.namespaceURI===W&&parent.localName==='p'))parent=parent.parentNode
  return parent===p
})

export function pageParagraphs(root) {
  return descendants(root, 'p').flatMap(p => {
    const simple = inParagraph(p, 'fldSimple').map(n => attr(n, 'instr'))
    const instructions = inParagraph(p, 'instrText').map(n => n.textContent)
    const matches = [...simple, ...instructions].filter(s => pageField.test(s))
    const joined = !matches.length && pageField.test(instructions.join(''))
    return matches.length || joined ? [{ p, simple, instructions, matches, joined }] : []
  })
}

// 同一位置通过两个互斥分支渲染同一个页码。
export function centeredFloatingPage(root,pages=pageParagraphs(root), { requireParagraphCenter = true } = {}) {
  if(pages.length!==2)return false
  const controls=[...root.getElementsByTagNameNS(MC,'AlternateContent')]
  const child=(n,ns,name)=>elements(n).filter(x=>x.namespaceURI===ns&&x.localName===name)
  const within=(n,ns,name)=>[...n.getElementsByTagNameNS(ns,name)]
  return controls.some(control=>{
    const [choice,fallback,...rest]=elements(control)
    if(rest.length||choice?.namespaceURI!==MC||choice.localName!=='Choice'||fallback?.namespaceURI!==MC||fallback.localName!=='Fallback'
      ||choice.lookupNamespaceURI(choice.getAttribute('Requires'))!==WPS)return false
    const centers=within(choice,WP,'positionH'), shapes=within(fallback,VML,'shape')
    if(centers.length!==1||shapes.length!==1||within(choice,WP,'anchor').length!==1)return false
    const [position]=centers, [shape]=shapes
    if(!['margin','page'].includes(position.getAttribute('relativeFrom'))||elements(position).length!==1
      ||child(position,WP,'align')[0]?.textContent!=='center')return false
    const style=shape.getAttribute('style').toLowerCase().split(';').map(s=>s.trim())
    if(style.filter(s=>s.startsWith('mso-position-horizontal:')).join()!=='mso-position-horizontal:center'
      ||style.filter(s=>s.startsWith('mso-position-horizontal-relative:')).join()!=='mso-position-horizontal-relative:'+position.getAttribute('relativeFrom'))return false
    return [choice,fallback].every(branch=>{
      const entry=pages.find(({p})=>branch.contains(p)), boxes=descendants(branch,'txbxContent')
      if(!entry||boxes.length!==1||elements(boxes[0]).length!==1||entry.p.parentNode!==boxes[0])return false
      const {p,simple,instructions,matches,joined}=entry
      const align=child(child(p,W,'pPr')[0],W,'jc')
      const markers=descendants(p,'fldChar').map(n=>attr(n,'fldCharType'))
      const display = descendants(p,'t').map(node => node.textContent).join('')
      return (!requireParagraphCenter || align.length===1&&attr(align[0],'val')==='center')&&!joined&&matches.length===1&&ordinaryPage.test(matches[0])
        &&elements(p).every(n=>n.namespaceURI===W&&['pPr','r','fldSimple'].includes(n.localName))
        &&/^\s*(?:[-–—]\s*)?[0-9IVXLCDM]*(?:\s*[-–—])?\s*$/iu.test(display)
        &&descendants(p,'r').every(run=>elements(run).every(n=>n.namespaceURI===W&&['rPr','t','fldChar','instrText'].includes(n.localName)))
        &&!descendants(p,'vanish').length
        &&(simple.length===1?!instructions.length&&!markers.length:instructions.length===1&&markers.join(',')==='begin,separate,end')
    })
  })
}

export function inspectFooters(parts, sections) {
  const childElements = (node, name) =>
    Array.from(node?.childNodes || []).filter((c) => c.namespaceURI === W && c.localName === name)
  return resolveFooterSections(parts, sections).map((footers, index) => {
    const section = sections[index]
    const page = childElements(section, 'pgNumType')[0]
    return {
      index,
      format: page?.getAttributeNS(W, 'fmt') || 'decimal',
      start: page?.getAttributeNS(W, 'start') || null,
      footers: [...footers].map(([type, path]) => {
        if (!path || !parts[path]) return { type, path, valid: false, pageFields: [] }
        const doc = xml(parts[path])
        const fields = []
        const pages = pageParagraphs(doc.documentElement)
        const centeredBox = centeredFloatingPage(doc.documentElement, pages)
        for (const { p, matches, joined, instructions } of pages) {
          const fonts = Array.from(p.getElementsByTagNameNS(W, 'r')).map((r) => {
            const pr = childElements(r, 'rPr')[0]
            const font = childElements(pr, 'rFonts')[0]
            const size = childElements(pr, 'sz')[0]
            return {
              ascii: font?.getAttributeNS(W, 'ascii') || null,
              hAnsi: font?.getAttributeNS(W, 'hAnsi') || null,
              eastAsia: font?.getAttributeNS(W, 'eastAsia') || null,
              size: size ? Number(size.getAttributeNS(W, 'val')) / 2 : null,
            }
          })
          const paragraphAlignment = childElements(childElements(p, 'pPr')[0], 'jc')[0]?.getAttributeNS(W, 'val') || null
          let inTextBox = false
          for (let parent = p.parentNode; parent !== doc.documentElement; parent = parent.parentNode) {
            if (parent.namespaceURI === W && parent.localName === 'txbxContent') inTextBox = true
          }
          for (const instruction of joined ? [instructions.join('')] : matches) {
            fields.push({ instruction, alignment: inTextBox ? (centeredBox ? 'center' : null) : paragraphAlignment, fonts })
          }
        }
        return { type, path, valid: true, pageFields: fields }
      }),
    }
  })
}
