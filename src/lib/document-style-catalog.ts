import { unzipSync } from 'fflate'
import { studioStyleFamily } from '../../shared/style-gallery.mjs'

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export type StyleCatalog = ReadonlyMap<string, { family?: string; quick: boolean }>

export function readStyleCatalog(bytes: ArrayBuffer | Uint8Array): StyleCatalog {
  const catalog = new Map<string, { family?: string; quick: boolean }>()
  try {
    const part = unzipSync(new Uint8Array(bytes), {
      filter: entry => entry.name === 'word/styles.xml' && entry.originalSize <= 20 * 1024 * 1024,
    })['word/styles.xml']
    if (!part) return catalog
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(part), 'application/xml')
    if (doc.documentElement.namespaceURI !== word || doc.documentElement.localName !== 'styles') return catalog
    for (const style of Array.from(doc.documentElement.children)) {
      if (style.namespaceURI !== word || style.localName !== 'style' || style.getAttributeNS(word,'type') !== 'paragraph') continue
      const field = (name: string) => Array.from(style.children).find(node => node.namespaceURI === word && node.localName === name)
      const value = (name: string) => field(name)?.getAttributeNS(word,'val') ?? ''
      const id = style.getAttributeNS(word,'styleId')
      if (!id) continue
      const enabled = (name: string) => Boolean(field(name)) && !['0','false','off'].includes(value(name))
      catalog.set(id, {
        family: style.getAttributeNS(word,'customStyle') === '1' ? studioStyleFamily(id,value('name'),'paragraph',value('aliases')) : undefined,
        quick: enabled('qFormat') && !enabled('semiHidden') && !enabled('hidden'),
      })
    }
  } catch {
    // The editor remains authoritative; an unreadable catalog never hides options.
    return new Map()
  }
  return catalog
}
