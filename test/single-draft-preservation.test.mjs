import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from '../server/engine.mjs'
import { DocumentStore } from '../server/store.mjs'
import { unpack, canonical, xml, W } from '../server/document/package.mjs'
import { paragraph, richParagraph, table, withInlinePicture } from './helpers/docx-fixture.mjs'

test('a complex single draft preserves untouched parts and paragraphs through save and reopen', async t => {
  const root = await mkdtemp(join(tmpdir(), 'complex-docx-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const store = new DocumentStore(root)
  const protectedBlocks = '<w:p><w:bookmarkStart w:id="77" w:name="keep"/><w:fldSimple w:instr=" REF keep "><w:r><w:t>引用</w:t></w:r></w:fldSimple><w:bookmarkEnd w:id="77"/></w:p>'
    + '<w:p><w:ins w:id="78" w:author="Synthetic"><w:r><w:t>保留修订</w:t></w:r></w:ins></w:p>'
    + '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/></w:sectPr></w:pPr></w:p>'
    + table([['项目','说明'],['甲','乙']]) + richParagraph('保留字号','','<w:sz w:val="26"/>')
  const source = withInlinePicture(paragraph('仅修改此段'), protectedBlocks)
  const doc = await store.create('复杂样本文稿.docx', source)
  const task = { id:'complex-format', summary:'单段字号' }
  await store.beginTask(doc.id, 1, task)
  await store.withTask(task, () => store.apply(doc.id, 1, [{scope:'indices',indices:[0],font:{size:16}}]))
  await store.finishTask(doc.id, task, {conversationState:'complete', state:'complete', currentRevision:2})
  const reopened = new DocumentStore(root)
  const saved = await reopened.bytes(doc.id, 2)
  const [before, after] = [source,saved].map(unpack)
  const main = 'word/document.xml'
  assert.deepEqual(Object.keys(after).sort(),Object.keys(before).sort())
  assert.ok(Object.keys(before).some(name=>name.startsWith('word/media/')))
  for (const name of Object.keys(before)) if (name !== main) assert.deepEqual(after[name], before[name],name)
  const nonTarget = parts => {
    const body = xml(parts[main]).getElementsByTagNameNS(W,'body')[0]
    return [...body.childNodes].filter(node=>node.nodeType===1).slice(1).map(node=>canonical(node))
  }
  assert.deepEqual(nonTarget(after),nonTarget(before))
  assert.equal((await inspect(saved)).paragraphs[0].font.size,16)
  assert.deepEqual((await readdir(store.folder(doc.id))).sort(), ['metadata.json','working.docx'])
  await assert.rejects(()=>reopened.bytes(doc.id,1),{status:409})
})
