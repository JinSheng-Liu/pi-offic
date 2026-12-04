import { problem, unpack, W, xml } from '../package.ts'
import { attr, child, children, readOoxmlDocument } from '../ooxml-reader.ts'

const attributes = { count:'num', spacingTwips:'space', separator:'sep' }
export const defaultSectionColumns = { count:1, spacingTwips:720, separator:false }
export const columnLimits = { count:45, spacingTwips:31680 }
const fitsInt=(value,min,max)=>Number.isInteger(value) && value>=min && value<=max
const on=['1','true','on'], off=['0','false','off']
const number=value=>/^\d+$/u.test(value??'')?Number(value):NaN
const readAttributes=(node,keys)=>Array.from(node.attributes).every(a=>
  a.namespaceURI==='http://www.w3.org/2000/xmlns/' || a.namespaceURI===W && keys.includes(a.localName))

export function validateColumns(columns) {
  if (!columns || typeof columns !== 'object' || Array.isArray(columns) || !Object.keys(columns).length ||
      Object.keys(columns).some(key=>key!=='items' && !Object.hasOwn(attributes,key))) throw problem('分栏只接受栏数、栏距、分隔线或逐栏尺寸')
  if (Object.hasOwn(columns,'items')) {
    if (Object.hasOwn(columns,'count') || Object.hasOwn(columns,'spacingTwips')) throw problem('逐栏尺寸不能与等宽栏数或统一栏距混用')
    if (!Array.isArray(columns.items) || !fitsInt(columns.items.length,2,columnLimits.count) || columns.items.some((item,index)=>
      !item || typeof item!=='object' || Object.keys(item).some(key=>!['widthTwips','spacingTwips'].includes(key)) ||
      !fitsInt(item.widthTwips,1,columnLimits.spacingTwips) || (index===columns.items.length-1
        ? Object.hasOwn(item,'spacingTwips') : !fitsInt(item.spacingTwips,0,columnLimits.spacingTwips)))) {
      throw problem('逐栏尺寸需列出每栏正宽度和栏后间距，末栏不传间距')
    }
  }
  for (const key of ['count','spacingTwips']) if (Object.hasOwn(columns,key) && !fitsInt(columns[key],key==='count'?1:0,columnLimits[key])) {
    throw problem(`分栏 ${key} 超出范围`)
  }
  if (Object.hasOwn(columns,'separator') && typeof columns.separator!=='boolean') throw problem('分隔线必须为布尔值')
}

export function readSectionColumns(section) {
  const nodes=children(section).filter(node=>node.namespaceURI===W && node.localName==='cols')
  if (!nodes.length) return { equalWidth:true, explicit:false, ...defaultSectionColumns }
  const [node]=nodes, cols=children(node)
  const equal=attr(node,'equalWidth')??'1', sep=attr(node,'sep')??'0', num=attr(node,'num'), space=attr(node,'space')
  const unknown={equalWidth:false,explicit:true}
  if (nodes.length!==1 || !readAttributes(node,['num','space','equalWidth','sep']) || ![...on,...off].includes(sep)) return unknown
  const separator=on.includes(sep)
  if (off.includes(equal)) {
    // WPS 可能显式写入固定宽度单栏；仅调整页面属性时需保留该栏宽。
    if (!fitsInt(cols.length,1,columnLimits.count) || num!==undefined && number(num)!==cols.length ||
        cols.some(col=>col.namespaceURI!==W || col.localName!=='col' || children(col).length || !readAttributes(col,['w','space']))) return unknown
    const items=[]
    for (const [index,col] of cols.entries()) {
      const widthTwips=number(attr(col,'w')), space=attr(col,'space'), last=index===cols.length-1
      const spacingTwips=space===undefined && last ? 0 : number(space)
      if (!fitsInt(widthTwips,1,columnLimits.spacingTwips) || !fitsInt(spacingTwips,0,last?0:columnLimits.spacingTwips)) return unknown
      items.push(last?{widthTwips}:{widthTwips,spacingTwips})
    }
    return {equalWidth:false,explicit:true,count:items.length,items,separator}
  }
  const count=num===undefined?1:number(num), spacingTwips=space===undefined?720:number(space)
  if (!on.includes(equal) || cols.length || !fitsInt(count,1,columnLimits.count) || !fitsInt(spacingTwips,0,columnLimits.spacingTwips)) return unknown
  return {equalWidth:true,explicit:true,count,spacingTwips,separator}
}

export function readSingleColumnWidthAt(node, body) {
  let block = node
  while (block?.parentNode && block.parentNode !== body) block = block.parentNode
  if (block?.parentNode !== body) return null

  let section
  for (let sibling = block; sibling; sibling = sibling.nextSibling) {
    section = sibling.namespaceURI === W && sibling.localName === 'sectPr'
      ? sibling
      : child(child(sibling,'pPr'),'sectPr')
    if (section) break
  }
  const page = child(section,'pgSz')
  const margins = child(section,'pgMar')
  if (!page || !margins) return null
  const columns = readSectionColumns(section)
  if (columns.count !== 1) return null
  const pageWidth = number(attr(page,'w'))
  const horizontalMargins = ['left','right','gutter'].map(key => Number(attr(margins,key) ?? 0))
  const available = horizontalMargins.reduce((width,margin) => width - margin,pageWidth)
  if (!Number.isSafeInteger(available) || available <= 0) return null
  return columns.equalWidth ? available : Math.min(available, columns.items[0].widthTwips)
}

export function mergeSectionColumns(current, update) {
  // 仅当用户明确要求单栏时，才规范化已解析的固定宽度单栏设置。
  if (!current.equalWidth && current.count === 1 && current.items?.length === 1 && update.count === 1) {
    return { equalWidth: true, count: 1, spacingTwips: update.spacingTwips ?? 0,
      separator: update.separator ?? current.separator }
  }
  if (!current.equalWidth && (!current.items || update.count!==undefined || update.spacingTwips!==undefined)) {
    throw problem('原节分栏不等宽或无法安全解析，不能用等宽参数覆盖',422)
  }
  if (update.items) return {equalWidth:false,count:update.items.length,items:update.items,separator:update.separator??current.separator}
  return {...current,...update}
}

export function columnsFit(widthTwips, margins, {count,spacingTwips,items}) {
  const width=widthTwips-(margins.left??0)-(margins.right??0)-(margins.gutter??0)
  if (items) return items.reduce((sum,item)=>sum+item.widthTwips+(item.spacingTwips??0),0)===width
  return Number.isFinite(width) && width-(count-1)*spacingTwips>=count
}

export function columnPropertyMatches(actual, key, value) {
  if (!actual) return false
  if (key==='items') return !actual.equalWidth && actual.items?.length===value.length && value.every((item,index)=>
    actual.items[index].widthTwips===item.widthTwips && actual.items[index].spacingTwips===item.spacingTwips)
  if (['count','spacingTwips'].includes(key) && !actual.equalWidth) return false
  return actual[key]===value
}

export function setSectionColumns(node, columns) {
  if (columns.items) {
    node.setAttributeNS(W,'w:equalWidth','0')
    node.setAttributeNS(W,'w:num',String(columns.items.length))
    node.removeAttributeNS(W,'space')
    for (const col of children(node)) node.removeChild(col)
    for (const {widthTwips,spacingTwips} of columns.items) {
      const col=node.ownerDocument.createElementNS(W,'w:col')
      col.setAttributeNS(W,'w:w',String(widthTwips))
      if (spacingTwips!==undefined) col.setAttributeNS(W,'w:space',String(spacingTwips))
      node.appendChild(col)
    }
  } else if (columns.count !== undefined || !off.includes(attr(node,'equalWidth'))) {
    node.setAttributeNS(W,'w:equalWidth','1')
    for (const col of children(node)) node.removeChild(col)
  }
  for (const [key,value] of Object.entries(columns)) if(key!=='items') {
    node.setAttributeNS(W,`w:${attributes[key]}`,String(typeof value==='boolean'?Number(value):value))
  }
}

export const tabChildren = (n, name) =>
  Array.from(n?.childNodes || []).filter((c) => c.nodeType === 1 && (!name || (c.namespaceURI === W && c.localName === name)))

export function readTabContext(bytes) {
  const parts = unpack(bytes)
  const doc = xml(parts['word/document.xml'])
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const ps = []
  const walk = (n) => {
    if (n.namespaceURI === W && n.localName === 'p') {
      ps.push(n)
      return
    }
    for (const c of tabChildren(n)) walk(c)
  }
  walk(body)
  return { parts, doc, body, ps, reader: readOoxmlDocument(bytes) }
}

export function singleColumnWidthAt(p, body) {
  const width = readSingleColumnWidthAt(p, body)
  if (width === null || width < 100 || width > 14400) throw problem('无法确认目标所在分节的单栏版心宽度', 422)
  return width
}
