import { zipSync } from 'fflate'
import { posix } from 'node:path'
import { canonical, digest, problem, unpack, W, xml } from '../package.mjs'
import { paragraphNodes } from '../ooxml-reader.mjs'
import { encodeXml } from '../word-parts.mjs'

const main = 'word/document.xml'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const invalid = () => problem('图片交换目标与授权原稿不一致或无法安全定位，未修改。', 422)

// Explicit content correction, never inferred from formatting authority.
// Media bytes and drawing geometry remain unchanged; only two embed IDs move.
export function swapPictureMedia(source, batch, signal) {
  signal?.throwIfAborted()
  if (batch.sourceHash !== digest(source) || batch.targets?.length !== 2
    || batch.targets[0].index === batch.targets[1].index) throw invalid()
  const parts = unpack(source), doc = xml(parts[main])
  const body = doc.getElementsByTagNameNS(W, 'body')[0]
  const paragraphs = paragraphNodes(body)
  const rels = [...xml(parts['word/_rels/document.xml.rels']).documentElement.childNodes].filter(n => n.nodeType === 1)
  const selected = batch.targets.map(target => {
    if (!Number.isSafeInteger(target.index) || target.index < 0) throw invalid()
    const p = paragraphs[target.index]
    if (!p || p.parentNode !== body || canonical(p) !== target.paragraphHash
      || p.getElementsByTagNameNS(W, 'drawing').length !== 1
      || p.getElementsByTagNameNS(WP, 'inline').length !== 1
      || p.getElementsByTagNameNS(WP, 'anchor').length) throw invalid()
    const blips = [...p.getElementsByTagNameNS(A, 'blip')]
    if (blips.length !== 1 || blips[0].hasAttributeNS(R, 'link')) throw invalid()
    const blip = blips[0], id = blip.getAttributeNS(R, 'embed')
    const matching = rels.filter(r => r.getAttribute('Id') === id)
    if (matching.length !== 1) throw invalid()
    const rel = matching[0]
    if (rel.getAttribute('TargetMode') === 'External' || !rel.getAttribute('Type').endsWith('/image')) throw invalid()
    const path = posix.normalize('word/' + rel.getAttribute('Target'))
    if (!path.startsWith('word/media/') || !parts[path] || digest(parts[path]) !== target.mediaHash) throw invalid()
    return { blip, id, path }
  })
  if (selected[0].id === selected[1].id || selected[0].path === selected[1].path) throw invalid()
  const original = canonical(doc.documentElement)
  selected[0].blip.setAttributeNS(R, 'r:embed', selected[1].id)
  selected[1].blip.setAttributeNS(R, 'r:embed', selected[0].id)
  const output = encodeXml(doc)
  selected.forEach(item => item.blip.setAttributeNS(R, 'r:embed', item.id))
  if (canonical(doc.documentElement) !== original) throw invalid()
  signal?.throwIfAborted()
  return { bytes: zipSync({ ...parts, [main]: output }), affected: 2,
    validation: { status: 'passed', checks: ['双图片原稿及媒体身份核验', '仅交换两处媒体引用，原图字节与其他部件保持'],
      limitations: ['显式内容纠错；保存前仍需候选验证，保存后须重新执行全文验收'] } }
}
