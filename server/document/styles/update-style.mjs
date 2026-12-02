import { zipSync } from 'fflate'
import { encodeXml } from '../word-parts.mjs'
import { unpack, xml, W, canonical, digest, problem } from '../package.mjs'
import { attr, child, children } from '../ooxml-reader.mjs'
import { fontProperties } from '../../../shared/ooxml-format-properties.mjs'
import { studioStyleFamily } from '../../../shared/style-gallery.mjs'
import { validateOperations } from '../rules.mjs'

export function updateStyle(bytes, { styleId, font, confirmation }, revision) {
  if (typeof styleId !== 'string' || !/^PiStyle[\da-f]{24}$/u.test(styleId) ||
      !font || typeof font !== 'object' || Array.isArray(font) || !Object.keys(font).length ||
      Object.keys(font).some(key => !['size', 'color'].includes(key))) throw problem('仅支持更新 Studio 段落样式的字号或文字颜色')
  validateOperations([{ scope:'indices', indices:[0], font }])
  const parts = unpack(bytes)
  if (font.size !== undefined && !Number.isInteger(font.size * 2)) throw problem('字号须为半磅倍数')
  if (!parts['word/styles.xml'] || Object.keys(parts).some(name => /^word\/(?:stylesWithEffects|glossary\/styles)\.xml$/iu.test(name))) {
    throw problem('当前文档含替代样式定义，无法安全更新',422)
  }
  const styles = xml(parts['word/styles.xml']), root = styles.documentElement
  const definitions = children(root).filter(node => node.namespaceURI === W && node.localName === 'style')
  const matches = definitions.filter(node => attr(node,'styleId') === styleId)
  const target = matches[0], name = attr(child(target,'name'))
  if (matches.length !== 1 || attr(target,'type') !== 'paragraph' || attr(target,'customStyle') !== '1' ||
      ['1','true','on'].includes(attr(target,'default')) || child(target,'locked') ||
      !studioStyleFamily(styleId,name,'paragraph',attr(child(target,'aliases')))) throw problem('只能更新未锁定、非默认的 Studio 段落样式',422)
  if (definitions.some(node => ['basedOn','link'].some(key => attr(child(node,key)) === styleId)) || child(target,'link')) {
    throw problem('此样式参与其他样式的继承或链接，不能安全更新；可另存为样式',422)
  }
  let body = 0, other = 0
  for (const [part, source] of Object.entries(parts)) {
    if (!/^word\/.*\.xml$/iu.test(part) || part === 'word/styles.xml') continue
    const doc = xml(source)
    for (const node of Array.from(doc.getElementsByTagNameNS(W,'pStyle'))) {
      if (attr(node) !== styleId) continue
      if (node.parentNode?.localName !== 'pPr' || node.parentNode?.parentNode?.localName !== 'p') {
        throw problem('此样式被列表或其他结构定义使用，不能安全更新',422)
      }
      if (part === 'word/document.xml') body++
      else other++
    }
  }
  if (!body && !other) throw problem('当前已保存工作稿没有使用此样式',422)
  const original = canonical(target)
  const add = (parent,key) => parent.appendChild(styles.createElementNS(W,`w:${key}`))
  const rpr = child(target,'rPr') || add(target,'rPr')
  for (const { localName, attributes } of fontProperties(font)) {
    const matching = children(rpr).filter(node => node.namespaceURI === W && node.localName === localName)
    if (matching.length > 1) throw problem('样式含重复字体属性，未修改',422)
    const property = matching[0] || add(rpr,localName)
    if (localName === 'color') for (const key of ['themeColor','themeTint','themeShade']) property.removeAttributeNS(W,key)
    property.setAttributeNS(W,'w:val',attributes.val)
  }
  const changed = canonical(target) !== original
  // Do not let immutable template/create operations reuse this changed definition.
  if (changed) child(target,'aliases').setAttributeNS(W,'w:val',`PiUpdated_${digest(Buffer.from(canonical(target))).slice(0,16)}`)
  const receipt = { revision, styleId, name, body, other, changed,
    confirmation:digest(Buffer.from(JSON.stringify([revision,digest(bytes),styleId,canonical(target)]))) }
  if (confirmation === undefined) return receipt
  if (confirmation !== receipt.confirmation) throw problem('样式影响范围或更新内容已变化，请重新预检后确认',409)
  const validation = { status:'passed', checks:['样式 ID 与影响范围已确认','只更新目标样式定义，原有引用和直接格式不变'],
    limitations:['直接格式可能覆盖更新后的样式','未核验实际页面显示'] }
  if (!changed) return { bytes, affected:0, hasChanges:false, validation }
  parts['word/styles.xml'] = encodeXml(styles)
  const readback = xml(parts['word/styles.xml'])
  if (canonical(readback.documentElement) !== canonical(root)) throw problem('样式定义回读不一致，未保存',422)
  return { bytes:Buffer.from(zipSync(parts)), affected:body+other, validation }
}
