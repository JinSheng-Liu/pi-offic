import { legacyTemplateRuleLabels, templateRuleLabels, textRuleIds } from '../../shared/layout-template-ranges.ts'
import { documentCoverage } from './coverage.mjs'

const manualHeading = /^(?:第[一二三四五六七八九十百零〇\d]+[章节篇]|\d+(?:[.．]\d+){1,3}(?:\s|[、.．]|(?=\p{Script=Han}))|[一二三四五六七八九十百]+[、.．])/u
export const layoutRuleLabel = id => templateRuleLabels[id] || legacyTemplateRuleLabels[id]

export function layoutTemplateRoles(data, modern) {
  const markers = new Map(documentCoverage(data).regions
    .filter(item => item.region !== 'body').flatMap(item => item.headingIndices.map(index => [index, item.region])))
  const captions = new Map((data.captions || []).map(caption => [caption.index, caption.kind]))
  const roles = new Map()
  let region
  let boundedAbstract = false

  for (const [position, paragraph] of data.paragraphs.entries()) {
    const { index, role, heading, text, style, styleName } = paragraph
    if (markers.has(index)) {
      region = markers.get(index)
      if (region === 'abstract' || region === 'englishAbstract') {
        boundedAbstract = data.paragraphs.slice(position + 1).some(p => markers.has(p.index) || p.role === 'heading')
      }
    } else if (role === 'heading') region = undefined

    if (region) {
      const contents = !markers.has(index) && ['unclassified-text', 'list'].includes(role) && text.trim()
      if (modern && region === 'references' && contents) roles.set(index, 'references')
      else if (modern && (region === 'abstract' || region === 'englishAbstract') && boundedAbstract
        && contents && !/^(?:关键词|key\s*words)\s*[:：]/iu.test(text.trim())) roles.set(index, 'abstract')
      else if (modern && region === 'cover' && role === 'title') roles.set(index, /^subtitle$/i.test(style) ? 'subtitle' : 'title')
      continue
    }
    if (role === 'title') roles.set(index, /^subtitle$/i.test(style) ? 'subtitle' : 'title')
    if (role === 'heading') roles.set(index, `heading${heading}`)
    if (role === 'table' && text.trim()) roles.set(index, 'tableText')
    if (role === 'caption') {
      if (!modern) roles.set(index, 'caption')
      else if (captions.get(index) === 'figure') roles.set(index, 'figureCaption')
      else if (captions.get(index) === 'table') roles.set(index, 'tableCaption')
    }
    if (role === 'unclassified-text') {
      const styleLabel = modern && style?.startsWith('PiStyle')
        ? styleName?.replace(/ · [0-9a-f]{6}$/u, '').split('·').at(-1) : null
      const styledRole = styleLabel && textRuleIds.find(id => layoutRuleLabel(id) === styleLabel)
      const candidate = text.trim()
      roles.set(index, styledRole || (manualHeading.test(candidate) && !/[。！？；!?;]$/u.test(candidate) ? 'unknown' : 'body'))
    }
  }
  return roles
}
