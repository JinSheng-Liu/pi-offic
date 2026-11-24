import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { zipSync } from 'fflate'
import { applyLayoutTemplate, applyTemplateDecisions } from '../server/document/layout-template.mjs'
import { templateNumberingLevels } from '../server/document/layout-template-structure.mjs'
import { extractTemplateFromInspection } from '../server/document/template-extract.mjs'
import { inspect } from '../server/document/structure.mjs'
import { readOoxmlDocument as readEditorDocument } from '../server/document/ooxml-reader.mjs'
import { unpack } from '../server/document/package.mjs'
import { format } from '../server/engine.mjs'
import { LayoutTemplateStore } from '../server/layout-templates.mjs'
import { DocumentStore } from '../server/store.mjs'
import { applyThreeLineTableOOXML, validateThreeLineTable } from '../server/document/native-table-borders.mjs'
import { documentFixture, paragraph, richParagraph, table } from './helpers/docx-fixture.mjs'

const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')

test('multiple templates persist, validate format choices, and prevent stale updates', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-templates-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const templates = new LayoutTemplateStore(root)
  const rules = { body: { font: { name: ' 宋体 ', size: 12 }, paragraph: { lineSpacingMultiple: 1.5 } } }
  const first = await templates.save({ name: '论文', rules })
  const second = await templates.save({ name: '报告', rules: { heading1: { font: { bold: true } } } })
  const reopened = new LayoutTemplateStore(root)
  assert.equal((await reopened.list()).length, 2)
  assert.equal((await reopened.read(first.id)).rules.body.font.name, '宋体')
  assert.equal((await reopened.save({ name: '论文终稿', rules }, first.id, 1)).version, 2)
  await assert.rejects(reopened.save({ name: '旧写入', rules }, first.id, 1), { status: 409 })
  await assert.rejects(reopened.save({ name: '无版本', rules }, first.id), { status: 400 })
  await assert.rejects(reopened.save({ name: '空模板', rules: {} }), { status: 400 })
  await assert.rejects(reopened.save({ name: '改原文', rules: { body: { text: '不允许' } } }), { status: 400 })
  await assert.rejects(reopened.save({ name: '行距冲突', rules: { body: { paragraph: { lineSpacing: 18, lineSpacingMultiple: 2 } } } }), { status: 400 })
  await reopened.remove(second.id, 1)
  assert.deepEqual((await reopened.list()).map(template => template.name), ['论文终稿'])
})

test('template matches complete chapter targets, preserves protected roles, and retries only remaining work', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-template-docs-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(root)
  const blocks = heading('第一章 绪论') + paragraph('第一章正文。')
    + heading('第二章 方法') + paragraph('第二章正文。')
    + paragraph('2.1 疑似小标题') + paragraph('图 2.1 题注') + table([['表内文字']])
    + heading('第三章 结论') + paragraph('第三章正文。')
  const doc = await store.create('选择章节.docx', documentFixture(blocks))
  const template = { name: '论文', version: 1, rules: {
    page: { margins: { top: 1100 } },
    body: { font: { name: '宋体', latinName: 'Times New Roman', size: 12.5 }, paragraph: { lineSpacingMultiple: 1.5 } },
    heading1: { font: { size: 16, bold: true } },
    heading2: { font: { size: 14 } },
  } }
  const application = { template, skip: [] }
  const apply = (revision, args = {}) => applyLayoutTemplate({
    store, id: doc.id, revision, args, application, persist: async () => {},
  })
  const before = await inspect(await store.bytes(doc.id))
  const first = await apply(1, { scope: { kind: 'chapter', index: 2 } })
  assert.equal(first.planState, 'executed')
  assert.equal(first.results.find(rule => rule.id === 'page').state, 'notApplicable')
  assert.equal(first.results.find(rule => rule.id === 'body').verified, 1)
  assert.deepEqual(first.questions, [{ index: 4, text: '2.1 疑似小标题' }])
  const updated = await inspect(await store.bytes(doc.id))
  assert.equal(updated.paragraphs[2].font.size, 16)
  assert.equal(updated.paragraphs[3].font.size, 12.5)
  assert.equal(updated.paragraphs[3].lineSpacing.multiple, 1.5)
  for (const index of [0, 1, 4, 5, 6, 7, 8]) assert.deepEqual(updated.paragraphs[index], before.paragraphs[index])
  assert.deepEqual(updated.sections, before.sections)
  await assert.rejects(apply(first.revision, { scope: { kind: 'document' } }), /范围已锁定/)
  assert.throws(() => applyTemplateDecisions(application, [{ index: 0, role: 'body' }]), { status: 409 })
  applyTemplateDecisions(application, [{ index: 4, role: 'heading2' }])
  const resumed = await apply(first.revision)
  assert.equal(resumed.revision, first.revision + 1)
  assert.equal(resumed.results.find(rule => rule.id === 'heading2').verified, 1)
  assert.equal((await inspect(await store.bytes(doc.id))).paragraphs[4].font.size, 14)
  const repeated = await apply(resumed.revision)
  assert.equal(repeated.planState, 'unchanged')
  assert.equal(repeated.revision, resumed.revision)
})

test('expanded templates verify typography, pagination, gutter and additional document roles', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-template-expanded-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(join(root, 'documents'))
  const templates = new LayoutTemplateStore(join(root, 'templates'))
  const blocks = richParagraph('文档标题', '<w:pStyle w:val="Title"/>')
    + richParagraph('文档副标题', '<w:pStyle w:val="Subtitle"/>')
    + heading('第一章 引言') + richParagraph('术语摘录', '<w:outlineLvl w:val="2"/>')
    + paragraph('正文内容保留。') + paragraph('图 1 示例题注') + table([['数据']])
  const doc = await store.create('扩展格式.docx', documentFixture(blocks))
  const template = await templates.save({ name: '扩展格式', rules: {
    page: { margins: { gutter: 240 } },
    title: { font: { size: 23 } },
    subtitle: { font: { size: 16 } },
    heading3: { font: { size: 14 }, paragraph: { keepNext: true } },
    body: {
      font: { color: '#245685', underline: 'Single' },
      paragraph: { leftIndent: 12, rightIndent: 8, keepLines: true, widowControl: false, pageBreakBefore: false },
    },
    figureCaption: { font: { size: 10 } },
    tableText: { font: { size: 9.5 } },
  } })
  const application = { template, skip: [] }
  const result = await applyLayoutTemplate({
    store, id: doc.id, revision: 1, args: { scope: { kind: 'document' } }, application, persist: async () => {},
  })
  assert.equal(result.planState, 'executed', JSON.stringify(result.results))
  assert.equal(result.questions.length, 0)
  assert.deepEqual(result.results.map(rule => [rule.id, rule.total, rule.verified, rule.state]),
    Object.keys(template.rules).map(id => [id, 1, 1, 'addressed']))
  const { paragraphs, sections } = await inspect(await store.bytes(doc.id))
  assert.equal(sections[0].margins.gutter, 240)
  assert.deepEqual(paragraphs.map(item => item.text),
    ['文档标题', '文档副标题', '第一章 引言', '术语摘录', '正文内容保留。', '图 1 示例题注', '数据'])
  assert.deepEqual([0, 1, 3, 5, 6].map(index => paragraphs[index].font.size), [23, 16, 14, 10, 9.5])
  assert.equal(paragraphs[3].styleName, '扩展格式·三级标题')
  assert.equal(paragraphs[3].heading, 3)
  assert.equal(paragraphs[4].styleName, '扩展格式·正文')
  assert.deepEqual([paragraphs[4].paragraph.leftIndent, paragraphs[4].paragraph.rightIndent], [12, 8])
  assert.equal(paragraphs[4].font.color, '#245685')
  assert.equal(paragraphs[4].font.underline, 'Single')
  assert.equal(paragraphs[3].pagination.keepNext, true)
  assert.deepEqual(paragraphs[4].pagination,
    { keepNext: null, keepLines: true, widowControl: false, pageBreakBefore: false })
})

test('old higher levels and caption settings survive migration without entering current rules', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-template-migrate-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const templates = new LayoutTemplateStore(join(root, 'templates'))
  await mkdir(templates.root)
  const id = randomUUID()
  const heading4 = { font: { size: 17 } }
  const caption = { font: { size: 10 } }
  await writeFile(templates.path(id), JSON.stringify({ id, version: 1, name: '旧模板', updatedAt: new Date().toISOString(),
    rules: { heading4, caption, body: { font: { size: 12 } } } }), 'utf8')
  const migrated = await templates.requireVersion(id, 1)
  assert.deepEqual(migrated.legacyRules, { heading4, caption })
  assert.equal(migrated.rules.heading4, undefined)
  assert.deepEqual(migrated.rules.figureCaption, caption)
  assert.deepEqual(migrated.rules.tableCaption, caption)
  assert.deepEqual((await templates.save(migrated, id, 1)).legacyRules, migrated.legacyRules)
  await assert.rejects(templates.save({ name: '新模板', rules: { heading4 } }), { status: 400 })
})

test('advanced template runs real three-level numbering, page furniture and three-line tables once', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-template-structure-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(join(root, 'documents'))
  const templates = new LayoutTemplateStore(join(root, 'templates'))
  const source = documentFixture(heading('引言') + richParagraph('方法', '<w:outlineLvl w:val="1"/>')
    + richParagraph('细节', '<w:outlineLvl w:val="2"/>') + richParagraph('深入细节', '<w:outlineLvl w:val="3"/>')
    + paragraph('正文内容。') + table([['表头'], ['数据']]).replaceAll('"9000"', '"14000"'))
  const numberedPages = await format(source, [{ scope: 'ensurePageNumbers' }])
  const doc = await store.create('结构规则.docx', numberedPages.bytes)
  const template = await templates.save({ name: '论文规范', rules: {
    body: { font: { size: 12 } },
    heading1: { font: { size: 16 } },
    numbering: { scheme: 'decimal' },
    furniture: { titlePage: true, headerDistanceTwips: 800 },
    pageNumbers: { alignment: 'Right' },
    tableLayout: { fitWidth: true, threeLine: true },
    toc: { levels: 3 },
  } })
  const application = { template, skip: [] }
  const apply = (revision, args = {}) => applyLayoutTemplate({
    store, id: doc.id, revision, args, application, persist: async () => {},
  })
  const first = await apply(1, { scope: { kind: 'document' } })
  assert.deepEqual(first.results.map(rule => [rule.id, rule.state]), [
    ['body', 'addressed'], ['heading1', 'addressed'], ['numbering', 'addressed'],
    ['furniture', 'addressed'], ['pageNumbers', 'addressed'], ['tableLayout', 'addressed'], ['toc', 'notApplicable'],
  ], JSON.stringify(first.results))
  const output = await store.bytes(doc.id)
  const after = await inspect(output)
  assert.equal(after.sections[0].titlePage, true)
  assert.equal(after.sections[0].margins.header, 800)
  assert.equal(after.pageNumbers[0].footers[0].pageFields[0].alignment, 'right')
  assert.ok(after.tables[0].declaredWidth.twips <= after.tables[0].availableWidthTwips)
  assert.deepEqual(after.paragraphs.slice(0, 3).map(p => Number(p.numbering?.level ?? 0)), [0, 1, 2])
  assert.equal(after.paragraphs[3].heading, 4)
  assert.equal(after.paragraphs[3].numbering, undefined)
  assert.equal(after.paragraphs[4].styleName, '论文规范·正文')
  assert.equal(validateThreeLineTable(source, output, 0).status, 'passed')
  assert.deepEqual(after.paragraphs.map(p => p.text), (await inspect(source)).paragraphs.map(p => p.text))
  assert.equal((await apply(first.revision)).revision, first.revision)
})

test('confirmed unstyled headings receive an outline before template numbering', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-template-confirmed-heading-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(root)
  const doc = await store.create('确认标题.docx', documentFixture(heading('引言') + paragraph('方法待确认')))
  const application = { template: { name: '只配置编号', schemaVersion: 2, rules: { numbering: { scheme: 'decimal' } } }, skip: [] }
  const apply = (revision, args = {}) => applyLayoutTemplate({ store, id: doc.id, revision, args, application, persist: async () => {} })
  const pending = await apply(1, { scope: { kind: 'document' }, uncertain: [1] })
  assert.equal(pending.results[0].state, 'needsDecision')
  applyTemplateDecisions(application, [{ index: 1, role: 'heading2' }])
  const done = await apply(pending.revision)
  assert.equal(done.results[0].verified, 2)
  const { paragraphs } = await inspect(await store.bytes(doc.id))
  assert.equal(paragraphs[1].heading, 2)
  assert.equal(paragraphs[1].styleName, '只配置编号·二级标题')
  assert.equal(Number(paragraphs[1].numbering.level), 1)
})

test('extractTemplateFromInspection extracts validated template rules from an inspected DOCX', async () => {
  const bytes = documentFixture(
    richParagraph('毕业论文总标题', '<w:pStyle w:val="Title"/>') +
      heading('第一章 绪论') +
      paragraph('这是示例正文段落内容，用于验证提取出的正文规则。') +
      table([['表内单元格']]),
  )
  const inspected = await inspect(bytes)
  const extracted = extractTemplateFromInspection(inspected, '标准样板.docx')
  assert.equal(extracted.name, '标准样板 模板')
  assert.ok(extracted.rules.body)
  assert.ok(extracted.rules.heading1)
  assert.ok(extracted.rules.title)
  assert.ok(extracted.rules.tableText)
  assert.equal(extracted.detectedCounts.body, 1)
  assert.equal(extracted.detectedCounts.heading1, 1)
})

const mixedSection = '<w:p><w:pPr><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="0" w:gutter="0"/></w:sectPr></w:pPr><w:r><w:t>横向分节</w:t></w:r></w:p>'
const emphasizedText = '<w:p><w:r><w:t>普通正文</w:t></w:r><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>重点</w:t></w:r></w:p>'

test('template extraction keeps section differences and selects a font pair that exists in the sample', async () => {
  const styled = (text, eastAsia, latin) => richParagraph(text, '', `<w:rFonts w:eastAsia="${eastAsia}" w:ascii="${latin}" w:hAnsi="${latin}"/>`)
  const sample = documentFixture(mixedSection + styled('正文 A。', '宋体', '宋体') + styled('正文 B。', '宋体', '宋体')
    + styled('正文 C。', '黑体', 'Arial') + styled('正文 D。', '宋体', '宋体') + emphasizedText)
  const extracted = extractTemplateFromInspection(await inspect(sample), '混排样板.docx')
  assert.equal(extracted.rules.page.page, undefined)
  assert.equal(extracted.rules.page.margins.left, undefined)
  assert.equal(extracted.rules.page.margins.top, 1440)
  assert.equal(extracted.rules.page.margins.gutter, 0)
  assert.equal(extracted.rules.body.font.name, '宋体')
  assert.equal(extracted.rules.body.font.latinName, undefined)
  assert.equal(extracted.rules.body.font.bold, undefined)
  assert.ok(extracted.issues.some(issue => issue.target === '纸张尺寸与方向' && issue.state === 'mixed'))
})

test('sample extraction reads advanced paragraph formatting and reusable native structures', async () => {
  const toc = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-2" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>'
    + paragraph('目录结果') + '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  const body = richParagraph('样板正文。', '<w:keepNext w:val="0"/><w:widowControl/><w:ind w:left="200" w:right="280"/><w:spacing w:line="360" w:lineRule="atLeast"/>',
    '<w:color w:val="336699"/><w:u w:val="double"/><w:i/>')
  const input = documentFixture(heading('正式标题') + body + table([['表头'], ['表格数据']]).replaceAll('9000', '9026'))
  const numbered = (await format(input, [{ scope: 'nativeNumbering', groups: [{
    levels: templateNumberingLevels('decimal'), items: [{ index: 0, level: 0 }],
  }] }])).bytes
  const paged = (await format(numbered, [{ scope: 'ensurePageNumbers' }])).bytes
  const sample = applyThreeLineTableOOXML(paged, 0)
  const parts = unpack(sample)
  const document = new TextDecoder().decode(parts['word/document.xml'])
  parts['word/document.xml'] = new TextEncoder().encode(document.replace('<w:body>', '<w:body>' + toc))
  const actual = zipSync(parts)
  const extracted = extractTemplateFromInspection(await inspect(actual), '完整样板.docx', actual)
  assert.deepEqual(extracted.rules.body.paragraph, {
    alignment: 'Left', firstLineIndent: 0, leftIndent: 10, rightIndent: 14,
    spaceBefore: 0, spaceAfter: 8, keepNext: false, widowControl: true, lineSpacingAtLeast: 18,
  })
  assert.equal(extracted.rules.body.font.underline, 'Double')
  assert.equal(extracted.rules.body.font.color, '#336699')
  assert.equal(extracted.rules.body.font.italic, true)
  assert.equal(extracted.rules.body.preserveInlineEmphasis, true)
  assert.equal(extracted.rules.furniture.headerDistanceTwips, 720)
  assert.deepEqual(extracted.rules.numbering, { scheme: 'decimal' })
  assert.deepEqual(extracted.rules.toc, { levels: 2 })
  assert.deepEqual(extracted.rules.pageNumbers, { alignment: 'Centered' })
  assert.deepEqual(extracted.rules.tableLayout, { fitWidth: true, threeLine: true })

  const target = documentFixture(paragraph('目标文稿。'))
  const applied = (await format(target, [{ scope: 'namedStyle', indices: [0], styleName: '提取·正文',
    ...extracted.rules.body }])).bytes
  assert.equal((await inspect(applied)).paragraphs[0].lineSpacing.rule, 'atLeast')
})

test('a regular paragraph style can keep local emphasis, and replacement remains explicit', async () => {
  const bytes = documentFixture(emphasizedText + paragraph('范围外正文'))
  const operation = { scope: 'namedStyle', indices: [0], styleName: '模板·正文', font: { bold: false, italic: false } }
  const read = output => readEditorDocument(output).paragraphs[0]
  const preserved = read((await format(bytes, [{ ...operation, preserveInlineEmphasis: true }])).bytes)
  assert.deepEqual(preserved.styleEmphasis, { bold: false, italic: false })
  const emphases = p => p.runs.map(run => [run.font.bold, run.font.italic])
  assert.deepEqual(emphases(preserved), [[false, false], [true, true]])
  const replaced = read((await format(bytes, [operation])).bytes)
  assert.deepEqual(emphases(replaced), [[false, false], [false, false]])
})

test('sample extraction distinguishes abstract text from keywords and the following chapter', async () => {
  const sample = documentFixture(paragraph('摘要') + richParagraph('摘要正文。', '', '<w:sz w:val="26"/>')
    + richParagraph('关键词：排版', '', '<w:sz w:val="32"/>') + heading('第一章 绪论') + paragraph('普通正文。'))
  const extracted = extractTemplateFromInspection(await inspect(sample), '摘要样板.docx')
  assert.equal(extracted.detectedCounts.abstract, 1)
  assert.equal(extracted.detectedCounts.body, 1)
  assert.equal(extracted.rules.abstract.font.size, 13)
  const openEnded = extractTemplateFromInspection(await inspect(documentFixture(paragraph('摘要') + paragraph('边界不明。'))))
  assert.equal(openEnded.rules.abstract, undefined)
})

test('a new template task pauses before flattening mixed pages and can keep them while applying other rules', async t => {
  const root = await mkdtemp(join(tmpdir(), 'layout-template-mixed-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(root)
  const bytes = documentFixture(mixedSection + paragraph('这一段正文保持纵向分节。'))
  const doc = await store.create('横纵混排.docx', bytes)
  const application = {
    template: { schemaVersion: 2, name: '统一格式', rules: {
      page: { page: { widthTwips: 11906, heightTwips: 16838, orientation: 'portrait' } },
      body: { font: { size: 12, bold: false }, preserveInlineEmphasis: true },
    } },
    skip: [],
    reviewPageLayout: true,
  }
  const apply = args => applyLayoutTemplate({ store, id: doc.id, revision: 1, args, application, persist: async () => {} })
  const paused = await apply({ scope: { kind: 'document' } })
  assert.equal(paused.revision, 1)
  assert.equal((await store.metadata(doc.id)).revision, 1)
  assert.equal(paused.results.find(rule => rule.id === 'page').state, 'needsDecision')
  assert.equal(application.pageConflict.canApply, true)
  application.pageDecision = 'skip'
  const continued = await apply({})
  assert.equal(continued.results.find(rule => rule.id === 'page').state, 'notApplicable')
  assert.equal(continued.results.find(rule => rule.id === 'body').state, 'addressed')
  const final = await inspect(await store.bytes(doc.id))
  assert.deepEqual(final.sections, (await inspect(bytes)).sections)
  assert.equal(final.paragraphs[1].font.size, 12)

  const second = await store.create('确认统一.docx', bytes)
  const confirmed = { template: application.template, skip: [], reviewPageLayout: true }
  const applySecond = args => applyLayoutTemplate({ store, id: second.id, revision: 1, args, application: confirmed, persist: async () => {} })
  await applySecond({ scope: { kind: 'document' } })
  confirmed.pageDecision = 'apply'
  const unified = await applySecond({})
  assert.equal(unified.results.find(rule => rule.id === 'page').state, 'addressed')
  assert.deepEqual((await inspect(await store.bytes(second.id))).sections.map(section => section.page.orientation), ['portrait', 'portrait'])
})
