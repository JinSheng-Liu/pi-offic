import { zipSync } from 'fflate'
import { encodeXml as encode } from '../word-parts.mjs'
import { canonical, compareProtectedParts, unpack, xml, W, problem } from '../package.mjs'

const main = 'word/document.xml'
const children = (node, name) => Array.from(node?.childNodes || []).filter(n => n.namespaceURI === W && (!name || n.localName === name))
const child = (node, name) => children(node, name)[0]
const attr = (node, key) => node?.getAttributeNS(W, key) || ''
const tableStyleCache = new WeakMap()
export const tableEdges = ['top','left','bottom','right','insideH','insideV']
export const tableLineStyles = ['single','double','dashed','dotted','nil']
const color = value => typeof value === 'string' && /^#?[\da-f]{6}$/iu.test(value)
const hex = value => value.replace(/^#/u,'').toUpperCase()
const single = {style:'single',widthPt:1,color:'#000000'}
const none = {style:'nil'}
const bad = message => problem(message,422)

export function validateTableAppearance(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) || !Object.keys(rule).length ||
      Object.keys(rule).some(key => !['preset','borders','headerFill','headerRows','includeMergedHeaderCells'].includes(key))) throw problem('表格样式属性无效')
  if (rule.preset !== undefined && (rule.preset !== 'threeLine' || rule.borders !== undefined)) throw problem('三线表预设不能与自定义边框同用')
  if (rule.headerFill !== undefined && rule.headerFill !== null && !color(rule.headerFill)) throw problem('表头底纹须为 #RRGGBB 或 null（无填色）')
  if (rule.headerRows !== undefined && ((rule.headerFill === undefined && !rule.preset) || !Number.isInteger(rule.headerRows) || rule.headerRows < 1 || rule.headerRows > 100)) throw problem('表头须指定从首行起 1–100 行')
  if (rule.includeMergedHeaderCells !== undefined && (rule.headerFill === undefined || typeof rule.includeMergedHeaderCells !== 'boolean')) {
    throw problem('包含跨行合并单元格时须指定表头底纹')
  }
  if (!rule.preset && rule.borders === undefined && rule.headerFill === undefined) throw problem('没有需要设置的表格边框或底纹')
  if (rule.borders !== undefined) {
    const borders = rule.borders
    if (!borders || typeof borders !== 'object' || Array.isArray(borders) || !Object.keys(borders).length) throw problem('表格边框须指定要修改的边')
    for (const [edge, line] of Object.entries(borders)) {
      if (!tableEdges.includes(edge) || !line || typeof line !== 'object' || Array.isArray(line) || !Object.keys(line).length ||
          Object.keys(line).some(key => !['style','widthPt','color'].includes(key)) ||
          line.style !== undefined && !tableLineStyles.includes(line.style) ||
          line.widthPt !== undefined && (!Number.isInteger(line.widthPt * 8) || line.widthPt < 0.25 || line.widthPt > 12 || typeof line.widthPt !== 'number') ||
          line.color !== undefined && !color(line.color) ||
          line.style === 'nil' && Object.keys(line).length !== 1) throw problem(`表格边框 ${edge} 的线型、线宽或颜色无效`)
    }
  }
}

export function documentTables(doc) {
  const body = doc.getElementsByTagNameNS(W,'body')[0]
  return Array.from(body?.getElementsByTagNameNS(W,'tbl') || [])
}

function rowsOf(table) {
  return children(table,'tr').map(row=>children(row,'tc'))
}

function mergedCellsByOrigin(rows) {
  const continuations = new Map()
  let above = new Map()
  for (const row of rows) {
    if (!row.length) return null
    const rowProps = child(row[0].parentNode, 'trPr')
    let column = Number(attr(child(rowProps, 'gridBefore'), 'val') || 0)
    if (!Number.isSafeInteger(column) || column < 0) return null
    const current = new Map()
    for (const cell of row) {
      const props = child(cell, 'tcPr')
      const span = Number(attr(child(props, 'gridSpan'), 'val') || 1)
      if (!Number.isSafeInteger(span) || span < 1 || !Number.isSafeInteger(column + span)) return null
      const key = String(column) + ':' + span
      column += span
      const merge = child(props, 'vMerge')
      if (!merge) continue
      const value = attr(merge, 'val')
      if (value === 'restart') {
        current.set(key, cell)
        continuations.set(cell, [])
      } else {
        const origin = above.get(key)
        if (!origin || (value && value !== 'continue')) return null
        current.set(key, origin)
        continuations.get(origin).push(cell)
      }
    }
    above = current
  }
  return continuations
}
const cellBorders = cell => child(child(cell,'tcPr'),'tcBorders')
const tableBorders = table => child(child(table,'tblPr'),'tblBorders')
const headerSize = rule => rule.headerRows ?? 1
const readLine = node => {
  const style = attr(node,'val')
  if (['nil','none'].includes(style)) return none
  if (!tableLineStyles.includes(style) || !color(attr(node,'color')) || attr(node,'themeColor') || attr(node,'themeTint') || attr(node,'themeShade')) return null
  const widthPt = Number(attr(node,'sz')) / 8
  return widthPt >= 0.25 && widthPt <= 12 ? {style,widthPt,color:`#${hex(attr(node,'color'))}`} : null
}
const readFill = node => {
  if (!node || attr(node,'themeFill') || attr(node,'themeFillTint') || attr(node,'themeFillShade')) return undefined
  const value = attr(node,'fill')
  if (attr(node,'val') !== 'clear') return undefined
  return value === 'auto' ? null : color(value) ? `#${hex(value)}` : undefined
}

// Use the same descendant index as inspect_document.tables; never fall back to a top-level ordinal.
function locate(doc,index) {
  const table = documentTables(doc)[index]
  if (!table) throw bad('表格目标不存在')
  for (let n=table;n && n.localName!=='body';n=n.parentNode) {
    if (['AlternateContent','ins','del','moveFrom','moveTo','txbxContent'].includes(n.localName)) throw bad('兼容分支、修订或文本框中的表格不支持安全修改')
  }
  const rows = rowsOf(table)
  if (!rows.length || rows.some(row=>!row.length) || children(table).some(n=>!['tblPr','tblGrid','tr','bookmarkStart','bookmarkEnd'].includes(n.localName)) ||
      children(table,'tr').some(row=>children(row).some(n=>!['trPr','tblPrEx','tc','bookmarkStart','bookmarkEnd'].includes(n.localName)))) throw bad('表格含包装行或单元格，无法安全确定目标')
  const check = (owner,key) => {
    const nodes = children(owner,key)
    if (nodes.length>1 || children(nodes[0],`${key}Change`).length) throw bad('表格存在重复属性或格式修订，未修改')
  }
  check(table,'tblPr')
  for (const cell of rows.flat()) check(cell,'tcPr')
  return {table,rows}
}

// An inherited border can override the requested direct edges. Until its precedence is resolved,
// do not promise a verified appearance for conditional/row-level overrides.
function inheritedBorderConflict(table,parts,detectAny=false) {
  if (children(table,'tr').some(row=>child(child(row,'tblPrEx'),'tblBorders'))) return true
  const props = child(table,'tblPr')
  const borders = tableBorders(table)
  if (children(props,'tblBorders').length>1 || ['start','end'].some(edge=>child(borders,edge)) ||
      tableEdges.some(edge=>children(borders,edge).length>1)) return true
  const styleId=attr(child(props,'tblStyle'),'val')
  const styleBytes=parts['word/styles.xml']
  if (!styleBytes) return Boolean(styleId)
  let definitions=tableStyleCache.get(styleBytes)
  if(!definitions){
    definitions=Array.from(xml(styleBytes).getElementsByTagNameNS(W,'style')).filter(n=>attr(n,'type')==='table')
    tableStyleCache.set(styleBytes,definitions)
  }
  let style = styleId || attr(definitions.find(n=>['1','true','on'].includes(attr(n,'default'))),'styleId')
  const seen = new Set()
  while (style) {
    const matches = definitions.filter(n=>attr(n,'styleId')===style)
    if (matches.length!==1 || seen.has(style)) return true
    const [node] = matches
    const inherited=Array.from(node.getElementsByTagNameNS(W,'tblBorders'))
    if (node.getElementsByTagNameNS(W,'tcBorders').length || (detectAny && inherited.length) || inherited.some(border=>border.parentNode!==child(node,'tblPr'))) return true
    seen.add(style)
    style = attr(child(node,'basedOn'),'val')
  }
  return false
}

const order = {
  tblPr:['tblStyle','tblpPr','tblOverlap','bidiVisual','tblStyleRowBandSize','tblStyleColBandSize','tblW','jc','tblCellSpacing','tblInd','tblBorders','shd','tblLayout','tblCellMar','tblLook','tblCaption','tblDescription','tblPrChange'],
  tcPr:['cnfStyle','tcW','gridSpan','hMerge','vMerge','tcBorders','shd','noWrap','tcMar','textDirection','tcFitText','vAlign','hideMark','headers','cellIns','cellDel','cellMerge','tcPrChange'],
  tblBorders:tableEdges,
}
function ensure(parent,name) {
  const old=child(parent,name)
  if (old) return old
  const node=parent.ownerDocument.createElementNS(W,`w:${name}`)
  const siblings=order[parent.localName]
  const next=name==='tblPr'||name==='tcPr' ? parent.firstChild : siblings && children(parent).find(n=>siblings.indexOf(n.localName)>siblings.indexOf(name))
  parent.insertBefore(node,next||null)
  return node
}
function setLine(parent,edge,line) {
  const node=ensure(parent,edge)
  for (const key of ['val','sz','color','themeColor','themeTint','themeShade']) node.removeAttributeNS(W,key)
  node.setAttributeNS(W,'w:val',line.style)
  if (line.style!=='nil') {
    node.setAttributeNS(W,'w:sz',String(line.widthPt*8))
    node.setAttributeNS(W,'w:color',hex(line.color))
  }
}
const threeLineBorderRules = {top:single,left:none,bottom:single,right:none,insideH:none,insideV:none}

function makeChanges(located,parts,rule) {
  const {table,rows}=located
  const borderRules=rule.preset ? threeLineBorderRules : rule.borders
  const count=headerSize(rule)
  if ((rule.preset || rule.headerFill!==undefined) && (count>rows.length || rule.preset && count===rows.length)) throw bad('表头行超出范围，三线表还需要数据行')
  const changes=[]
  if (borderRules) {
    if (inheritedBorderConflict(table,parts)) throw bad('表格存在未支持的继承边框、行级边框或方向边框，未修改')
    for (const [edge,line] of Object.entries(borderRules)) {
      const previous=child(tableBorders(table),edge)
      const prior=readLine(previous)
      if (!line.style && (!prior || prior.style==='nil')) throw bad(`边框 ${edge} 没有可保留的明确线型，请同时指定线型`)
      if (previous && !prior && line.style!=='nil' && (line.widthPt===undefined || line.color===undefined)) throw bad(`边框 ${edge} 含未解析的线宽或颜色，请明确指定两者`)
      const value=line.style==='nil' ? none : {...single,...(prior?.style!=='nil' ? prior : null),...line}
      if (value.color) value.color=`#${hex(value.color)}`
      changes.push({group:'tblPr',container:'tblBorders',name:edge,value,owner:table})
    }
    for (const [rowIndex,row] of rows.entries()) for (const cell of row) {
      const props=child(cell,'tcPr'), borders=cellBorders(cell)
      if (children(props,'tcBorders').length>1 || children(borders).some(n=>!tableEdges.includes(n.localName) || children(borders,n.localName).length>1)) throw bad('单元格存在不支持的方向、斜线或重复边框')
      if (!rule.preset && Object.keys(borderRules).length!==tableEdges.length && children(borders).length) throw bad('部分边框修改不能安全处理单元格边框覆盖')
      for (const node of children(borders)) if (!(rule.preset && rowIndex===count-1 && node.localName==='bottom'))
        changes.push({group:'tcPr',container:'tcBorders',name:node.localName,value:null,owner:cell})
      if (rule.preset && rowIndex===count-1) changes.push({group:'tcPr',container:'tcBorders',name:'bottom',value:single,owner:cell})
    }
  }
  if ((rule.preset || rule.headerFill!==undefined && !rule.includeMergedHeaderCells) && rows[count]?.some(cell=>{
    const merge=child(child(cell,'tcPr'),'vMerge')
    return merge && attr(merge,'val')!=='restart'
  })) throw bad('纵向合并跨过表头边界，无法单独修改表头')
  if (rule.headerFill!==undefined) {
    const headerCells = rows.slice(0,count).flat()
    const continuations = rule.includeMergedHeaderCells ? mergedCellsByOrigin(rows) : new Map()
    if (!continuations) throw bad('跨行合并单元格的网格边界不明确')
    const targetCells = new Set(headerCells.flatMap(cell => [cell, ...(continuations.get(cell) ?? [])]))
    const value = rule.headerFill === null ? null : '#' + hex(rule.headerFill)
    for (const cell of targetCells) {
      if (children(child(cell,'tcPr'),'shd').length>1) throw bad('单元格存在重复底纹，未修改')
      changes.push({group:'tcPr',name:'shd',value,owner:cell})
    }
  }
  return changes
}
const groupOf = ({owner,group,container}) => container ? child(child(owner,group),container) : child(owner,group)
function matches(change) {
  const node=child(groupOf(change),change.name), value=change.value
  if (change.name==='shd') return Boolean(node) && readFill(node)===value
  if (value===null) return !node
  const actual=readLine(node)
  return Boolean(actual) && Object.entries(value).every(([key,want])=>actual[key]===want)
}

export function formatTableAppearance(bytes,op,signal) {
  signal?.throwIfAborted()
  const {tableIndex,appearance}=op
  validateTableAppearance(appearance)
  const parts=unpack(bytes), doc=xml(parts[main]), located=locate(doc,tableIndex)
  const requested=makeChanges(located,parts,appearance)
  const verifiedTargets=[
    ...Object.keys(appearance.borders||{}).map(edge=>`table:${tableIndex}.border.${edge}`),
    ...(appearance.preset?[`table:${tableIndex}.threeLine`]:[]),
    ...(appearance.headerFill!==undefined?[`table:${tableIndex}.headerFill`]:[]),
  ]
  const changes=requested.filter(change=>!matches(change))
  const validation={status:'passed',verifiedTargets,checks:['目标格式重读验证','非目标格式、结构和包部件保持'],limitations:['未核验实际页面显示']}
  if (!changes.length) return {bytes,affected:0,hasChanges:false,validation}
  const expected=canonical(doc.documentElement)
  // Save the exact original properties. Compare the serialized/read-back package after undoing only allowed deltas.
  const original=new Map()
  for (const change of changes) {
    signal?.throwIfAborted()
    const {owner,group,container,name,value}=change
    if (!original.has(owner)) original.set(owner,{group,node:child(owner,group)?.cloneNode(true),leaves:[]})
    original.get(owner).leaves.push(change)
    const props=ensure(owner,group), parent=container ? ensure(props,container) : props
    if (name==='shd') {
      const node=ensure(parent,name)
      for (const a of Array.from(node.attributes)) if (a.namespaceURI===W) node.removeAttributeNS(W,a.localName)
      node.setAttributeNS(W,'w:val','clear');node.setAttributeNS(W,'w:color','auto');node.setAttributeNS(W,'w:fill',value===null?'auto':hex(value))
    } else if (value===null) parent.removeChild(child(parent,name))
    else setLine(parent,name,value)
  }
  const output=zipSync({...parts,[main]:encode(doc)})
  const saved=unpack(output), readback=xml(saved[main]), verified=locate(readback,tableIndex)
  const mapped=new Map([[located.table,verified.table]])
  for (const [i,row] of located.rows.entries()) for (const [j,cell] of row.entries()) mapped.set(cell,verified.rows[i]?.[j])
  if (requested.some(change=>!mapped.get(change.owner) || !matches({...change,owner:mapped.get(change.owner)}))) throw bad('目标表格样式回读失败')
  if (appearance.preset && !hasThreeLineBorders(verified.table,headerSize(appearance),saved)) throw bad('三线表边框回读失败')
  for (const [owner,{group,node,leaves}] of original) {
    const actualOwner=mapped.get(owner), current=child(actualOwner,group)
    const strip = props => {
      if (!props) return ''
      const copy=props.cloneNode(true)
      for (const {container,name} of leaves) {
        const parent=container ? child(copy,container) : copy
        const leaf=child(parent,name)
        if (leaf) parent.removeChild(leaf)
        if (container && parent && !parent.childNodes.length && !parent.attributes.length) copy.removeChild(parent)
      }
      return !copy.childNodes.length && !copy.attributes.length ? '' : canonical(copy)
    }
    if(strip(current)!==strip(node))throw bad('表格未授权属性发生变化，未提交')
    if (node) actualOwner.replaceChild(readback.importNode(node,true),current)
    else actualOwner.removeChild(current)
  }
  // The candidate is generated by the narrow writer; independently check everything outside the allowed property nodes.
  if (canonical(readback.documentElement)!==expected) throw bad('表格非目标内容发生变化，未提交')
  compareProtectedParts(parts,saved,{formatting:false})
  if (Object.keys(parts).length!==Object.keys(saved).length) throw bad('表格操作改变了包部件清单')
  return {bytes:output,affected:changes.length,validation}
}

export function hasThreeLineBorders(table,count=1,parts) {
  const rows=rowsOf(table), borders=tableBorders(table)
  return rows.length>count && (!parts || !inheritedBorderConflict(table,parts)) &&
    Object.entries(threeLineBorderRules).every(([edge,value])=>{
      const actual=attr(child(borders,edge),'val')
      return value.style==='nil' ? ['nil','none'].includes(actual) : actual==='single'
    }) && rows.every((row,index)=>row.length && row.every(cell=>{
      const nodes=children(cellBorders(cell))
      return index===count-1 ? nodes.length===1 && nodes[0].localName==='bottom' && attr(nodes[0],'val')==='single' : nodes.length===0
    }))
}

// Compact table-level evidence; leave unknown, inherited, or mixed visual rules unclassified.
export function inspectTableAppearance(table,parts) {
  const rows=rowsOf(table), inherited=inheritedBorderConflict(table,parts)
  const direct=rows.some(row=>row.some(cell=>children(cellBorders(cell)).length))
  const borders=inherited||direct ? {} : Object.fromEntries(tableEdges.flatMap(edge=>{
    const line=readLine(child(tableBorders(table),edge));return line ? [[edge,line]] : []
  }))
  const firstRows = rows.slice(0,100)
  const summarizeFill = cells => {
    const values=cells.map(cell=>readFill(child(child(cell,'tcPr'),'shd')))
    return values.length && values.every(value=>value===values[0]) ? values[0] : undefined
  }
  const headerFills=firstRows.map(summarizeFill)
  const continuations=mergedCellsByOrigin(rows)
  const mergedHeaderFills=continuations && firstRows.map(row=>summarizeFill(row.flatMap(cell=>[cell,...(continuations.get(cell)??[])])))
  const separator=rows.findIndex(row=>row.some(cell=>children(cellBorders(cell)).length))+1
  const threeLineHeaderRows=separator && hasThreeLineBorders(table,separator,parts) ? separator : undefined
  return {borders,headerFills,mergedHeaderFills,threeLine:threeLineHeaderRows===1,threeLineHeaderRows,
    hasBorderDefinitions:Boolean(inherited||direct||children(tableBorders(table)).length||inheritedBorderConflict(table,parts,true)),
    hasFillDefinitions:rows.some(row=>row.some(cell=>child(child(cell,'tcPr'),'shd')))}
}

export function auditTableAppearance(table,rule) {
  const checks={}
  if (rule.preset) checks.threeLine=rule.headerRows===undefined || rule.headerRows===1 ? table?.threeLine===true : table?.threeLineHeaderRows===rule.headerRows
  for (const [edge,line] of Object.entries(rule.borders||{})) checks[`border.${edge}`]=Boolean(table?.borders[edge]) && Object.entries(line).every(([key,value])=>table.borders[edge][key]===(key==='color'?`#${hex(value)}`:value))
  if (rule.headerFill!==undefined) {
    const count=headerSize(rule), fill=rule.headerFill===null?null:`#${hex(rule.headerFill)}`
    const fills = rule.includeMergedHeaderCells ? table?.mergedHeaderFills : table?.headerFills
    checks.headerFill=Boolean(fills && fills.length>=count && fills.slice(0,count).every(value=>value===fill))
  }
  return checks
}

export function applyThreeLineTableOOXML(bytes,tableIndex) {
  return formatTableAppearance(bytes,{tableIndex,appearance:{preset:'threeLine'}}).bytes
}
export function validateThreeLineTable(_source,output,tableIndex) {
  const parts=unpack(output)
  if (!hasThreeLineBorders(locate(xml(parts[main]),tableIndex).table,1,parts)) throw bad('三线表边框回读失败：单元格覆盖或表头分隔线不一致')
  return {status:'passed'}
}
