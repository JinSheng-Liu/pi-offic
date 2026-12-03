import assert from 'node:assert/strict'
import test from 'node:test'
import { restoreDisplayMath } from '../server/document/objects/display-math.mjs'
import { A, W, unpack, xml } from '../server/document/package.mjs'
import { WP } from '../server/document/objects/object-flow.mjs'
import { R, docRels, internalStoryPath } from '../server/document/word-parts.mjs'
import { paragraphDocument } from './helpers/docx-fixture.mjs'

test('套版公式保留普通文字和源码，不替换渲染失败或受保护的段落', async () => {
  const protectedSource = '$$x^3$$'
  const diagram = String.raw`\xymatrix{A \otimes A & & A \ar[ll]^-{\tau_{A,A}} \otimes A \\ & \ar[lu]^-\Delta A \ar[ru]_-\Delta &}`
  const invalid = String.raw`$$\UnknownStudioMath{1}=0$$`
  const money = '金额 $$120$$，请核对'
  const sample = paragraphDocument([protectedSource, '独立公式：$$x^2 + 1$$', `$$${diagram}$$`, invalid, money])
  const result = await restoreDisplayMath(sample, undefined, { protectedPrefix: 1 })
  assert.deepEqual(result.verification, { converted: 2, remaining: 1 })
  const source = unpack(sample), output = unpack(result.bytes)
  for (const name of Object.keys(source).filter(name => !['word/document.xml', docRels, '[Content_Types].xml'].includes(name))) {
    assert.deepEqual(output[name], source[name], name)
  }
  const document = xml(output['word/document.xml'])
  assert.deepEqual([...document.getElementsByTagNameNS(W, 't')].map(n => n.textContent), ['$$x^3$$', '独立公式：', invalid, money])
  assert.deepEqual([...document.getElementsByTagNameNS(WP, 'docPr')].map(n => n.getAttribute('descr')), ['$$x^2 + 1$$', `$$${diagram}$$`])
  const rels = xml(output[docRels])
  for (const ref of document.getElementsByTagNameNS(A, 'blip')) {
    const path = internalStoryPath(rels, ref.getAttributeNS(R, 'embed'), 'image')
    assert.deepEqual([...output[path].slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  }
  const repeat = await restoreDisplayMath(result.bytes, undefined, { protectedPrefix: 1 })
  assert.deepEqual(repeat.verification, { converted: 0, remaining: 1 })
  assert.equal(repeat.bytes, result.bytes)
})
