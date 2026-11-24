import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocumentPreview } from '../server/document/preview.mjs'
import { DocumentStore } from '../server/store.mjs'

test('buildDocumentPreview extracts title, body lines, counts and orientation', () => {
  const preview = buildDocumentPreview(
    {
      paragraphs: [
        { text: '年度政务数据治理研究报告', tableNestingLevel: 0, heading: 1, paragraph: { alignment: 'Centered' }, font: { bold: true } },
        { text: '一、政策演进背景', tableNestingLevel: 0, heading: 2, paragraph: { alignment: 'Left' }, font: { bold: true } },
        { text: '随着公共数据要素市场化配置加速推进，各地持续完善数据共享交换机制。', tableNestingLevel: 0, heading: 0, paragraph: { alignment: 'Justified' }, font: { bold: false } },
      ],
      tables: [{ index: 0 }, { index: 1 }],
      sections: [{ page: { orientation: 'landscape' } }],
      elements: { images: 3 },
    },
    2,
  )

  assert.equal(preview.revision, 2)
  assert.equal(preview.title, '年度政务数据治理研究报告')
  assert.equal(preview.titleAlign, 'center')
  assert.equal(preview.lines.length, 2)
  assert.equal(preview.lines[0].kind, 'heading')
  assert.equal(preview.lines[1].kind, 'body')
  assert.equal(preview.tableCount, 2)
  assert.equal(preview.imageCount, 3)
  assert.equal(preview.orientation, 'landscape')
  assert.ok(preview.charCount > 40)
})

test('DocumentStore persists preview on create and lazily hydrates legacy metadata on list', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-docx-preview-'))
  try {
    const store = new DocumentStore(dir)
    const created = await store.create('测试空白.docx')
    assert.ok(created.preview)
    assert.equal(created.preview.revision, 1)
    assert.equal(created.preview.orientation, 'portrait')

    // 模拟旧版本磁盘 metadata 没有 preview 字段
    const metaPath = join(dir, created.id, 'metadata.json')
    const raw = JSON.parse(await readFile(metaPath, 'utf8'))
    delete raw.preview
    await writeFile(metaPath, JSON.stringify(raw, null, 2), 'utf8')

    const listed = await store.list()
    assert.equal(listed.length, 1)
    assert.ok(listed[0].preview)
    assert.equal(listed[0].preview.revision, 1)

    const removed = await store.remove(created.id)
    assert.deepEqual(removed, { id: created.id, deleted: true })
    await assert.rejects(() => access(join(dir, created.id)), { code: 'ENOENT' })
    assert.equal((await store.list()).length, 0)
    await assert.rejects(() => store.remove(created.id), (err) => err?.status === 404)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
