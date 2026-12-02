import test from 'node:test'
import assert from 'node:assert/strict'
import { auditNumbering } from '../server/document/directory/numbering-audit.mjs'

test('numbering audit reports numbering gaps without mutation', () => {
  const data = { paragraphs: [{ index: 0, heading: 1, text: '第一章 绪论' }, { index: 1, heading: 2, text: '研究背景' }, { index: 2, heading: 2, text: '1.2 研究意义' }], captions: [{ index: 3, kind: 'figure', text: '图1 系统架构', numbering: 'manual-or-unverified', associationVerified: true }], elements: { lists: 2, equations: 1 } }
  const report = auditNumbering(data, 4)
  assert.equal(report.revision, 4)
  assert.equal(report.headings.unprefixedCount, 1)
  assert.equal(report.captions.manualOrUnverified, 1)
  assert.equal(report.nativeLists.paragraphCount, 2)
  assert.ok(report.recommendations.some(item => item.includes('未带手工序号')))
  assert.equal(data.paragraphs[1].text, '研究背景')
})

test('native headings are not reported as missing manual numbers', () => {
  const report = auditNumbering({ paragraphs: [
    { index: 0, heading: 1, text: '绪论', numbering: { id: 1, level: 0 } },
    { index: 1, heading: 2, text: '（一）背景' },
    { index: 2, heading: 1, text: '一个普通标题' },
  ] }, 1)
  assert.equal(report.headings.nativeCount, 1)
  assert.equal(report.headings.numberedCount, 1)
  assert.equal(report.headings.unprefixedCount, 1)
})

test('large chapter numbers cannot create an unbounded audit loop', () => {
  const report = auditNumbering({ paragraphs: [{ index: 0, heading: 1, text: '第999999999章 标题' }] }, 1)
  assert.equal(report.headings.chapterGaps.length, 1000)
})
