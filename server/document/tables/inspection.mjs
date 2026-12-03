import { W, M } from '../package.mjs'
import { readSingleColumnWidthAt } from '../sections/section-columns.mjs'
import { documentTables, inspectTableAppearance } from './native-table-borders.mjs'
import { analysisTableRecommendation, databaseTableRecommendation } from './table-recommendation.mjs'

const elements = (node, name) => Array.from(node?.getElementsByTagNameNS(W, name) || [])
const attr = (node, name) => node?.getAttributeNS(W, name) || undefined
const children = (node, name) => Array.from(node?.childNodes || [])
  .filter(child => child.nodeType === 1 && child.namespaceURI === W && child.localName === name)

function matchesGridWidths(rows, grid, declaredWidth) {
  if (declaredWidth.type !== 'dxa' || !grid.length ||
      grid.some(width => !Number.isSafeInteger(width) || width <= 0) ||
      grid.reduce((sum, width) => sum + width, 0) !== declaredWidth.twips) return false
  return rows.length > 0 && rows.every(row => {
    const properties = children(row,'trPr')[0]
    if (children(properties,'gridBefore').length || children(properties,'gridAfter').length) return false
    let offset = 0
    for (const cell of children(row,'tc')) {
      const properties = children(cell,'tcPr')[0]
      const span = Number(attr(children(properties,'gridSpan')[0],'val') ?? 1)
      const width = children(properties,'tcW')[0]
      if (!Number.isSafeInteger(span) || span < 1 || offset + span > grid.length || attr(width,'type') !== 'dxa') return false
      const expected = grid.slice(offset,offset + span).reduce((sum, value) => sum + value,0)
      if (Number(attr(width,'w')) !== expected) return false
      offset += span
    }
    return offset === grid.length
  })
}

export function inspectTables({ mainDocument, documentBody, parts, blockParagraphs, sdkParagraphs }) {
  const paragraphIndices=new Map()
  if(blockParagraphs.length===sdkParagraphs.length)blockParagraphs.forEach((p,i)=>{if(elements(p,'t').map(t=>t.textContent||'').join('')===sdkParagraphs[i].text)paragraphIndices.set(p,i)})
  const on = node => Boolean(node) && !['0','false','off','no'].includes((attr(node,'val') || 'true').toLowerCase())
  return documentTables(mainDocument).map((table, index) => {
    const rows = children(table, 'tr')
    const firstRowCells = rows.length===1 ? children(rows[0],'tc') : []
    const [equationCell, numberCell] = firstRowCells
    const equationLayout = firstRowCells.length>0 && firstRowCells.length<=2 &&
      equationCell.getElementsByTagNameNS(M,'oMath').length>0 &&
      elements(equationCell,'t').every(node=>!node.textContent.trim()) &&
      (!numberCell || /^[（(]\d+(?:[.．－-]\d+)*[）)]$/u.test(elements(numberCell,'t').map(node=>node.textContent).join('').trim()))
    let availableWidthTwips=null
    if(table.parentNode===documentBody){
      const indent=children(children(table,'tblPr')[0],'tblInd')[0]
      const width=readSingleColumnWidthAt(table,documentBody)
      if(width!==null&&(!indent||attr(indent,'type')==='dxa'))availableWidthTwips=width-Math.max(0,Number(attr(indent,'w')||0))
    }
    let equationLead
    if (equationLayout && table.parentNode === documentBody) {
      let previous = table.previousSibling
      while (previous && previous.nodeType !== 1) previous = previous.previousSibling
      const index = paragraphIndices.get(previous)
      if (index !== undefined && /^\S[^。！？\r\n\t]{0,39}[:：]$/u.test(sdkParagraphs[index].text.trim())) equationLead = index
    }
    const gridWidthsTwips = children(children(table,'tblGrid')[0],'gridCol').map(column => Number(attr(column,'w') ?? 0))
    const width = children(children(table,'tblPr')[0],'tblW')[0]
    const declaredWidth = {type:attr(width,'type') ?? 'auto',twips:Number(attr(width,'w') ?? 0)}
    return { availableWidthTwips, index, indexSpace:'document.xml body descendant tables in document order', rows: rows.length, columns: Math.max(0, ...rows.map(row => children(row, 'tc').length)),
      gridWidthsTwips, declaredWidth, widthsMatchGrid:matchesGridWidths(rows,gridWidthsTwips,declaredWidth),
      topLevel: table.parentNode===documentBody, ...(equationLayout&&{equationLayout, equationLead}), appearance:inspectTableAppearance(table,parts),
      layoutRecommendation: databaseTableRecommendation(table,index,paragraphIndices) || analysisTableRecommendation(table,index,paragraphIndices),
      cellDetails: rows.flatMap((row,rowIndex)=>children(row,'tc').map((cell,cellIndex)=>{
        const pr=children(cell,'tcPr')[0]
        return {rowIndex,cellIndex,verticalAlignment:attr(children(pr,'vAlign')[0],'val')||null,
          gridSpan:Number(attr(children(pr,'gridSpan')[0],'val')||1),verticalMerge:children(pr,'vMerge').length?(attr(children(pr,'vMerge')[0],'val')||'continue'):null}
      })),
      rowDetails: rows.map((row,rowIndex)=>({rowIndex,header:on(children(children(row,'trPr')[0]||row,'tblHeader')[0]),cantSplit:on(children(children(row,'trPr')[0]||row,'cantSplit')[0]),cells:children(row,'tc').length})),
      text: elements(table, 't').map(text => text.textContent || '').join('').slice(0, 500) }
  })
}
