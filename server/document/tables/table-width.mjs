import {zipSync} from 'fflate'
import {encodeXml} from '../word-parts.mjs'
import {unpack,xml,W,problem} from '../package.mjs'
import {readSingleColumnWidthAt} from '../sections/section-columns.mjs'
const children=(n,name)=>Array.from(n?.childNodes||[]).filter(c=>c.namespaceURI===W&&c.localName===name)
const number=(n,key)=>Number(n?.getAttributeNS(W,key)||0)

function distributeColumnWidths(total, ratios, minimum = 0) {
  const weight = ratios.reduce((sum, ratio) => sum + ratio, 0)
  const widths = ratios.map(ratio => Math.floor(ratio * total / weight))
  if (widths.some(width => width < minimum)) throw problem('调整后列宽过窄，不能安全排版',422)
  widths[widths.length - 1] += total - widths.reduce((sum, width) => sum + width, 0)
  return widths
}

export function matchesColumnRatios(widths, ratios) {
  if (!widths?.length || widths.length !== ratios.length || widths.some(width => width <= 0)) return false
  const total = widths.reduce((sum, width) => sum + width, 0)
  const expected = distributeColumnWidths(total, ratios)
  return widths.every((width, index) => width === expected[index])
}

function fitTable(table,body,{columnRatios,maxWidthTwips=Infinity,fixedLayout=false}) {
  if(!table||table.parentNode!==body)throw problem('版心适配仅支持正文顶层表格',422)
  const rows=children(table,'tr'),grid=children(table,'tblGrid')[0],cols=children(grid,'gridCol')
  if(!cols.length||rows.length!==table.getElementsByTagNameNS(W,'tr').length)throw problem('嵌套或缺少列网格的表格需单独处理',422)
  const columnWidth = readSingleColumnWidthAt(table,body)
  if(columnWidth===null)throw problem('无法确认单栏版心',422)
  const pr=children(table,'tblPr')[0]
  if(!pr||children(pr,'tblpPr').length||children(pr,'tblCellSpacing').some(n=>number(n,'w')>0))throw problem('浮动表格或带单元格间距的表格需单独处理',422)
  const indent=children(pr,'tblInd')[0]
  if(indent&&indent.getAttributeNS(W,'type')!=='dxa')throw problem('表格缩进单位不明确',422)
  const available=columnWidth-Math.max(0,number(indent,'w'))
  const widths=cols.map(c=>number(c,'w')),total=widths.reduce((a,b)=>a+b,0)
  if(available<100||widths.some(w=>w<=0))throw problem('表格网格或版心宽度无效',422)
  const ratios=columnRatios || widths
  if(ratios.length!==cols.length||ratios.some(v=>!Number.isFinite(v)||v<=0))throw problem('列宽比例与表格网格不匹配',422)
  const target=Math.min(total,available,maxWidthTwips)
  const scaled=distributeColumnWidths(target,ratios,240)
  const cells = []
  for (const row of rows) {
    const rowPr = children(row,'trPr')[0]
    if (children(rowPr,'gridBefore').length || children(rowPr,'gridAfter').length) {
      throw problem('带前后省略网格的表格暂不支持适配',422)
    }
    let offset = 0
    for (const cell of children(row,'tc')) {
      const span = number(children(children(cell,'tcPr')[0],'gridSpan')[0],'val') || 1
      if (span < 1 || offset + span > cols.length) throw problem('表格合并网格不一致',422)
      cells.push([cell,scaled.slice(offset,offset+span).reduce((sum,width)=>sum+width,0)])
      offset += span
    }
    if (offset !== cols.length) throw problem('表格行未覆盖全部网格',422)
  }
  const doc = body.ownerDocument
  const undo=[]
  const attr=(n,key,value)=>{const old=n.getAttributeNS(W,key),had=n.hasAttributeNS(W,key);n.setAttributeNS(W,'w:'+key,String(value));undo.push(()=>had?n.setAttributeNS(W,'w:'+key,old):n.removeAttributeNS(W,key))}
  const width=(owner,group,name,value)=>{
    let p=group?children(owner,group)[0]:owner
    if(!p){p=doc.createElementNS(W,'w:'+group);owner.insertBefore(p,owner.firstChild);undo.push(()=>owner.removeChild(p))}
    let w=children(p,name)[0]
    if(!w){w=doc.createElementNS(W,'w:'+name);const before=group==='tblPr'?['jc','tblCellSpacing','tblInd','tblBorders','shd','tblLayout','tblCellMar','tblLook','tblCaption','tblDescription','tblPrChange']:['gridSpan','hMerge','vMerge','tcBorders','shd','noWrap','tcMar','textDirection','tcFitText','vAlign','hideMark','headers','cellIns','cellDel','cellMerge','tcPrChange'];const next=Array.from(p.childNodes).find(n=>n.namespaceURI===W&&before.includes(n.localName));p.insertBefore(w,next||null);undo.push(()=>p.removeChild(w))}
    attr(w,'w',value);attr(w,'type','dxa')
  }
  cols.forEach((c,i)=>attr(c,'w',scaled[i]))
  width(table,'tblPr','tblW',target)
  if(fixedLayout){
    let layout=children(pr,'tblLayout')[0]
    if(!layout){
      layout=doc.createElementNS(W,'w:tblLayout')
      const next=Array.from(pr.childNodes).find(node=>node.namespaceURI===W&&
        ['tblCellMar','tblLook','tblCaption','tblDescription','tblPrChange'].includes(node.localName))
      pr.insertBefore(layout,next||null)
      undo.push(()=>pr.removeChild(layout))
    }
    attr(layout,'type','fixed')
  }
  for (const [cell,cellWidth] of cells) width(cell,'tcPr','tcW',cellWidth)
  return undo
}

// All recoverable table errors are checked before mutating that table.
export function fitTableWidths(bytes,requests,signal,{skipUnsupported=false}={}) {
  signal?.throwIfAborted()
  if (!requests.length) return {bytes,affected:0}
  const parts = unpack(bytes)
  const doc = xml(parts['word/document.xml'])
  const body = doc.getElementsByTagNameNS(W,'body')[0]
  const tables = Array.from(body.getElementsByTagNameNS(W,'tbl'))
  const original = Buffer.from(encodeXml(doc))
  const tableEdits = []
  for (const request of requests) {
    signal?.throwIfAborted()
    try {
      tableEdits.push(fitTable(tables[request.tableIndex],body,request))
    } catch (error) {
      if (!skipUnsupported || error.status !== 422) throw error
    }
  }
  if (!tableEdits.length) return {bytes,affected:0}
  const documentXml = encodeXml(doc)
  for (const undo of tableEdits.reverse()) {
    for (const restore of undo.reverse()) restore()
  }
  if (!original.equals(encodeXml(doc))) throw problem('表格调整改变了非目标内容，已取消保存',422)
  signal?.throwIfAborted()
  return {bytes:zipSync({...parts,'word/document.xml':documentXml}),affected:tableEdits.length,
    validation:{status:'passed',checks:['表格列宽与单元格宽度按版心协调','表格非目标内容保持'],
      limitations:['宽度声明已适配；不可断行内容及实际溢出仍需页面核验']}}
}

export function fitTableWidth(bytes,op,signal,options) {
  return fitTableWidths(bytes,[{...op,...options}],signal)
}
