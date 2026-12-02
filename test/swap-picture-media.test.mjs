import test from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { withInlinePicture } from './helpers/docx-fixture.mjs'
import { canonical, digest, unpack, W, xml } from '../server/document/package.mjs'
import { paragraphNodes } from '../server/document/ooxml-reader.mjs'
import { encodeXml } from '../server/document/word-parts.mjs'
import { swapPictureMedia } from '../server/document/objects/swap-picture-media.mjs'
import { DocumentWorkflow } from '../server/document/workflow.mjs'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
function fixture() {
  const parts = unpack(withInlinePicture())
  const doc = xml(parts['word/document.xml']), body = doc.getElementsByTagNameNS(W, 'body')[0]
  const p = paragraphNodes(body).find(p => p.getElementsByTagNameNS(A, 'blip').length)
  const copy = p.cloneNode(true)
  copy.getElementsByTagNameNS(A, 'blip')[0].setAttributeNS(R, 'r:embed', 'rIdSwapTest')
  body.insertBefore(copy, p.nextSibling)
  const rels = xml(parts['word/_rels/document.xml.rels'])
  const originalId = p.getElementsByTagNameNS(A, 'blip')[0].getAttributeNS(R, 'embed')
  const rel = [...rels.documentElement.childNodes].find(n => n.nodeType === 1 && n.getAttribute('Id') === originalId)
  const second = rel.cloneNode(true)
  second.setAttribute('Id', 'rIdSwapTest'); second.setAttribute('Target', 'media/swap-test.png')
  rels.documentElement.appendChild(second)
  const media = parts['word/' + rel.getAttribute('Target')]
  parts['word/media/swap-test.png'] = new Uint8Array([...media, 0])
  parts['word/document.xml'] = encodeXml(doc)
  parts['word/_rels/document.xml.rels'] = encodeXml(rels)
  const source = zipSync(parts), ps = paragraphNodes(body)
  const batch = { kind: 'swap-picture-media', sourceHash: digest(source), targets: [p, copy].map((node, i) => ({
    index: ps.indexOf(node), paragraphHash: canonical(node), mediaHash: digest(i ? parts['word/media/swap-test.png'] : media),
  })) }
  return { source, batch, ids: [originalId, 'rIdSwapTest'] }
}
test('swaps exactly two embed IDs and preserves all other package parts', () => {
  const { source, batch, ids } = fixture()
  const before = unpack(source), after = unpack(swapPictureMedia(source, batch).bytes)
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort())
  for (const key of Object.keys(before)) if (key !== 'word/document.xml') assert.deepEqual(after[key], before[key])
  const doc = xml(after['word/document.xml']), ps = paragraphNodes(doc.getElementsByTagNameNS(W, 'body')[0])
  batch.targets.forEach((t, i) => {
    const blip = ps[t.index].getElementsByTagNameNS(A, 'blip')[0]
    assert.equal(blip.getAttributeNS(R, 'embed'), ids[1 - i])
    blip.setAttributeNS(R, 'r:embed', ids[i])
  })
  assert.equal(canonical(doc.documentElement), canonical(xml(before['word/document.xml']).documentElement))
})
test('rejects stale source, paragraph, media, duplicate targets and cancellation', () => {
  const { source, batch } = fixture()
  for (const mutate of [b => b.sourceHash = '', b => b.targets[0].paragraphHash = '', b => b.targets[0].mediaHash = '', b => b.targets[1] = b.targets[0]]) {
    const bad = structuredClone(batch); mutate(bad)
    assert.throws(() => swapPictureMedia(source, bad), { status: 422 })
  }
  assert.throws(() => swapPictureMedia(source, batch, AbortSignal.abort()), { name: 'AbortError' })
})
test('workflow refuses content correction without candidate verification before reading or committing', async () => {
  const store = { exclusive: async (_id, _rev, fn) => fn({}), assertWritable() {}, bytes() { assert.fail('must not read') }, commit() { assert.fail('must not commit') } }
  await assert.rejects(new DocumentWorkflow(store).execute('test', 1, { kind: 'swap-picture-media' }), { status: 422 })
})

test('Worker-backed workflow commits once and candidate rejection commits nothing', async () => {
  for (const reject of [true, false]) {
    const { source, batch } = fixture()
    let commits = 0
    const store = {
      exclusive: async (_id, _rev, fn) => fn({ revision: 1 }), assertWritable() {},
      bytes: async () => source, taskContext: { getStore: () => undefined },
      commit: async (_meta, bytes) => { commits++; return { revision: 2, current: { hash: digest(bytes) } } },
    }
    const run = new DocumentWorkflow(store).execute('test', 1, batch, undefined, async candidate => {
      assert.deepEqual(unpack(candidate), unpack(swapPictureMedia(source, batch).bytes))
      if (reject) throw Object.assign(new Error('candidate rejected'), { status: 422 })
    })
    if (reject) await assert.rejects(run, /candidate rejected/u)
    else assert.equal((await run).document.revision, 2)
    assert.equal(commits, reject ? 0 : 1)
  }
})
