import { posix } from 'node:path'
import { strToU8 } from 'fflate'
import { XMLSerializer } from '@xmldom/xmldom'
import { xml, problem } from './package.mjs'

export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PR = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
export const docRels = 'word/_rels/document.xml.rels'
const encoder = new TextEncoder()
export const encodeXml = doc => encoder.encode(new XMLSerializer().serializeToString(doc))

export function internalStoryPath(rels, id, kind) {
  const rel = [...rels.getElementsByTagNameNS(PR, 'Relationship')].find(node => node.getAttribute('Id') === id)
  const target = rel?.getAttribute('Target')
  if (!target || rel.getAttribute('Type') !== `${R}/${kind}` || rel.getAttribute('TargetMode') === 'External' || /[\\?#%:]/.test(target)) {
    throw problem(`无法解析 ${kind} 的内部关系`, 422)
  }
  return posix.resolve('/word', target).slice(1)
}

export function openWordParts(parts) {
  const rels = xml(parts[docRels] || strToU8(`<Relationships xmlns="${PR}"/>`))
  const types = xml(parts['[Content_Types].xml'])
  const ids = new Set([...rels.getElementsByTagNameNS(PR, 'Relationship')].map(node => node.getAttribute('Id')))
  let changed = false
  return {
    rels,
    register(path, kind, contentType = `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`) {
      let counter = 1
      while (ids.has(`rIdPi${counter}`)) counter++
      const id = `rIdPi${counter}`
      ids.add(id)
      const rel = rels.createElementNS(PR, 'Relationship')
      rel.setAttribute('Id', id)
      rel.setAttribute('Type', `${R}/${kind}`)
      rel.setAttribute('Target', posix.relative('word', path))
      rels.documentElement.appendChild(rel)
      const type = types.createElementNS(CT, 'Override')
      type.setAttribute('PartName', '/' + path)
      type.setAttribute('ContentType', contentType)
      if (![...types.getElementsByTagNameNS(CT, 'Override')].some(node => node.getAttribute('PartName') === '/' + path)) types.documentElement.appendChild(type)
      changed = true
      return id
    },
    save() {
      if (!changed) return
      parts[docRels] = encodeXml(rels)
      parts['[Content_Types].xml'] = encodeXml(types)
    },
  }
}
