import { zipSync } from 'fflate'
import { encodeXml } from '../word-parts.mjs'
import { unpack, xml, W, problem } from '../package.mjs'
import { sectionNodes } from './nodes.mjs'
import { validatePage, validateMargins } from '../rules.mjs'
import { columnsFit, mergeSectionColumns, readSectionColumns, setSectionColumns, validateColumns } from './section-columns.mjs'
import { ensureChild } from '../ooxml-format.mjs'
export function applySectionOperations(bytes, operations, {preflight=false}={}) {
  const parts = unpack(bytes)
  const document = xml(parts['word/document.xml'])
  const body = document.getElementsByTagNameNS(W, 'body')[0]
  const sections = sectionNodes(body)
  const child = (node, name) => Array.from(node.childNodes).find(n => n.namespaceURI === W && n.localName === name)
  const attributes = (node, keys) => Object.fromEntries(keys.map(key => [key, Number(node?.getAttributeNS(W, key) || 0)]))
  const planned = sections.map(section => ({
    size: attributes(child(section, 'pgSz'), ['w', 'h']),
    margins: attributes(child(section, 'pgMar'), ['top', 'bottom', 'left', 'right', 'gutter']),
    hasSize: Boolean(child(section, 'pgSz')),
    hasMargins: Boolean(child(section, 'pgMar')),
    columns: readSectionColumns(section),
    editColumns: false,
    editWidth: false,
  }))
  for (const operation of operations) {
    if (operation.page) validatePage(operation.page)
    if (operation.margins) validateMargins(operation.margins)
    if (Object.hasOwn(operation,'columns')) validateColumns(operation.columns)
    const indices = operation.sectionIndices
    if (!Array.isArray(indices) || !indices.length || indices.some(index => !Number.isInteger(index) || index < 0 || index >= sections.length)) throw problem('分节索引无效或超出范围')
    for (const index of new Set(indices)) {
      const plan = planned[index]
      plan.editWidth ||= operation.page?.widthTwips!==undefined || ['left','right','gutter'].some(key=>operation.margins?.[key]!==undefined)
      if (operation.columns) {
        const section=sections[index], p=section.parentNode?.parentNode
        const topLevel=section.parentNode===body || section.parentNode?.localName==='pPr' && p?.localName==='p' && p.parentNode===body
        if (!topLevel || Array.from(section.childNodes).some(node=>node.localName==='AlternateContent')) {
          throw problem(`第 ${index+1} 节的分栏结构不明确，未修改`,422)
        }
        plan.editColumns=true
        plan.columns=mergeSectionColumns(plan.columns,operation.columns)
      }
      if (operation.page) {
        plan.hasSize = true
        if (operation.page.widthTwips !== undefined) plan.size.w = operation.page.widthTwips
        if (operation.page.heightTwips !== undefined) plan.size.h = operation.page.heightTwips
      }
      if (operation.margins) {
        plan.hasMargins = true
        Object.assign(plan.margins, operation.margins)
      }
    }
  }
  for (const { size, margins, hasSize, hasMargins, columns, editColumns, editWidth } of planned) {
    if ((editColumns || editWidth && columns.count!==1) && (!hasSize || !hasMargins || !columnsFit(size.w,margins,columns))) {
      throw problem('纸张、边距或栏距无法提供有效的分栏版心，未修改',422)
    }
    if (!hasSize || !hasMargins) continue
    if (margins.left + margins.right + margins.gutter >= size.w || margins.top + margins.bottom >= size.h) {
      throw problem('页边距总和必须小于纸张尺寸，正文区域不能为空',422)
    }
  }
  if(preflight)return
  {
    const outputParts = unpack(bytes)
    const outputDocument = xml(outputParts['word/document.xml'])
    const outputSections = sectionNodes(outputDocument.getElementsByTagNameNS(W, 'body')[0])
    for (const operation of operations) {
      for (const index of new Set(operation.sectionIndices)) {
        const section = outputSections[index]
        if (!section) throw problem('分节数量不一致', 422)
        if (operation.page) {
          let size = child(section, 'pgSz')
          if (!size) { size = outputDocument.createElementNS(W, 'w:pgSz'); section.insertBefore(size, child(section, 'pgMar') || section.firstChild) }
          for (const [key, value] of Object.entries(operation.page)) size.setAttributeNS(W, `w:${({widthTwips:'w',heightTwips:'h',orientation:'orient'})[key]}`, String(value))
        }
        if (operation.columns) setSectionColumns(ensureChild(section,'cols'), operation.columns)
        if (!operation.margins) continue
        let margin = Array.from(section.childNodes).find(node => node.namespaceURI === W && node.localName === 'pgMar')
        if (!margin) {
          margin = outputDocument.createElementNS(W, 'w:pgMar')
          const next = Array.from(section.childNodes).find(node => node.namespaceURI === W &&
            ['paperSrc', 'pgBorders', 'lnNumType', 'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'].includes(node.localName))
          section.insertBefore(margin, next || null)
        }
        for (const [key, value] of Object.entries(operation.margins)) margin.setAttributeNS(W, `w:${key}`, String(value))
      }
    }
    outputParts['word/document.xml'] = encodeXml(outputDocument)
    return {
      bytes: zipSync(outputParts),
      affected: operations.reduce((sum, op) => sum + new Set(op.sectionIndices).size, 0),
    }
  }
}

