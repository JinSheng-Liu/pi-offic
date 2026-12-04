import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { zipSync } from 'fflate'
import { applyLayoutTemplate, applyTemplateDecisions, templateTaskSummary } from '../server/document/templates/layout-template.ts'
import { directoryRuleGap, sampleTemplateApplication } from '../server/document/templates/sample-template.ts'
import { prepareNativeToc, writeNativeToc } from '../server/document/directory/native-toc.ts'
import { existingTocIdentity } from '../server/document/directory/toc-cache.ts'
import { templateNumberingLevels } from '../server/document/templates/layout-template-structure.ts'
import { extractTemplateFromInspection } from '../server/document/templates/template-extract.ts'
import { layoutTemplateRoles } from '../server/document/templates/layout-template-roles.ts'
import { inspect } from '../server/document/structure.ts'
import { readOoxmlDocument } from '../server/document/ooxml-reader.ts'
import { unpack } from '../server/document/package.ts'
import { format } from '../server/engine.ts'
import { LayoutTemplateStore } from '../server/layout-templates.ts'
import { DocumentStore } from '../server/store.ts'
import { applyThreeLineTableOOXML, validateThreeLineTable } from '../server/document/tables/native-table-borders.ts'
import { documentFixture, paragraph, richParagraph, table } from './helpers/docx-fixture.ts'

const heading = text => richParagraph(text, '<w:outlineLvl w:val="0"/>')

test('body formatting excludes an independently styled opening title using Normal', async () => {
  const pt = (text, size, properties = '') => richParagraph(text, properties, `<w:sz w:val="${size * 2}"/>`)
  for (const [prefix, alignment, bodySize] of [['', 'center', 14], ['附件1：', 'left', 16]]) {
    const title = pt('独立文档名称',22,`<w:jc w:val="${alignment}"/>`)
    const body = pt('第一段正文。',bodySize) + pt('下一段正文。',bodySize)
    const data = await inspect(documentFixture((prefix ? pt(prefix,bodySize) : '') + title + body))
    const roles = layoutTemplateRoles(data, true)
    const index = prefix ? 1 : 0
    assert.equal(roles.get(index), 'title')
    assert.equal(roles.get(index + 1), 'body')
    assert.equal(roles.get(index + 2), 'body')
    const ordinary = await inspect(documentFixture(pt('普通文句',bodySize) + body))
    assert.equal(layoutTemplateRoles(ordinary,true).get(0),'body')
  }
})

test('template roles recognize older product title and subtitle styles when reapplying', async () => {
  const source = documentFixture(paragraph('附件编号') + paragraph('通知标题') + paragraph('副题') + paragraph('正文。'))
  const title = await format(source,[{scope:'namedStyle',indices:[1],styleName:'公文·标题',font:{size:20}}])
  const subtitle = await format(title.bytes,[{scope:'namedStyle',indices:[2],styleName:'公文·副标题',font:{size:16}}])
  const roles = layoutTemplateRoles(await inspect(subtitle.bytes), true)
  assert.deepEqual([...roles.values()],['body','title','subtitle','body'])
})

test('plain numbered report headings inherit a level from a complete bounded peer sequence', async () => {
  const h2 = text => richParagraph(text, '<w:outlineLvl w:val="1"/>')
  const bytes = documentFixture(h2('二、现有情况') + paragraph('三、处理结果')
    + table([['四、表内分项']]) + paragraph('四、风险事项') + h2('五、后续工作')
    + paragraph('六、单独的候选不推断'))
  const roles = layoutTemplateRoles(await inspect(bytes), true)
  assert.equal(roles.get(1),'heading2')
  assert.equal(roles.get(3),'heading2')
  assert.equal(roles.get(2),'tableText')
  assert.equal(roles.get(5),'unknown')
})

test('natural wording keeps the original page settings during a sample application', () => {
  const input = {name:'报告样板', omitted:0, rules:{body:{font:{size:12}}, page:{margins:{left:1440}}}}
  const application = sampleTemplateApplication(input, '按模板排版，保留原页面设置')
  assert.equal(application.preservePageLayout, true)
  assert.deepEqual(application.skip, ['page'])
  assert.equal(application.template.rules.body.font.size, 12)
})

test('sample body recovers a consistent first-line indent without averaging incompatible examples', async () => {
  const withIndent = twips => richParagraph('普通正文段落。', `<w:ind w:firstLine="${twips}"/>`)
  const rule = async values => {
    const bytes = documentFixture(values.map(withIndent).join(''))
    return extractTemplateFromInspection(await inspect(bytes),'正文样板.docx',bytes).rules.body.paragraph
  }
  assert.equal((await rule([474,480,482,494,0])).firstLineIndent,24.05)
  assert.equal((await rule([0,0,480,482])).firstLineIndent,undefined)
})

test('an unusable sample directory can be resolved by retaining a verified target directory', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-preserve-toc-'))
  t.after(() => rm(root, {recursive:true, force:true}))
  const store = new DocumentStore(root)
  const source = documentFixture(heading('第一章 绪论') + paragraph('正文内容。'))
  const withDirectory = writeNativeToc(await prepareNativeToc(source, {mode:'insert', paragraphIndex:0}))
  for (const [bytes, valid] of [[withDirectory,true],[source,false]]) {
    const document = await store.create('原稿.docx', bytes)
    const application = sampleTemplateApplication({
      name:'样板',omitted:0,rules:{body:{font:{size:12}}},unusableLinkedDirectory:true,
      unresolvedRequirements:[directoryRuleGap],requirementDetails:{[directoryRuleGap]:'样板链接目标不一致。'},
    },'按样板排版')
    const outcome = await applyLayoutTemplate({
      store,id:document.id,revision:1,args:{},application,persist:async()=>{},
    })
    const item = outcome.results.find(result => result.id === 'existingToc')
    assert.equal(item.state, valid ? 'addressed' : 'needsDecision')
    assert.deepEqual(templateTaskSummary(application).unresolvedRequirements, valid ? [] : [directoryRuleGap])
    assert.equal(templateTaskSummary(application).templateDirectoryIssue, '样板链接目标不一致。')
    if (valid) assert.deepEqual(existingTocIdentity(await store.bytes(document.id)),existingTocIdentity(bytes))
  }
})

test('template keeps an associated table caption with its table unless the rule specifies otherwise', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-table-caption-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(root)
  const source = documentFixture(paragraph('表 1：经费明细') + table([['金额'],['100 元']]) +
    paragraph('表 2：交接记录') + paragraph('其他段落。'))
  for (const keepNext of [undefined, false]) {
    const doc = await store.create('表题.docx', source)
    const style = { font:{ size:10 }, ...(keepNext === undefined ? {} : { paragraph:{ keepNext } }) }
    const application = { template:{ schemaVersion:2, name:'报告', rules:{ tableCaption:style } }, skip:[] }
    const apply = revision => applyLayoutTemplate({
      store, id:doc.id, revision, args:{ scope:{kind:'document'} }, application, persist:async()=>{},
    })
    const report = await apply(1)
    const { paragraphs, captions } = await inspect(await store.bytes(doc.id))
    const [associated, detached] = captions
    assert.equal(associated.associationVerified, true)
    assert.equal(detached.associationVerified, false)
    assert.equal(paragraphs[associated.index].pagination.keepNext, keepNext ?? true)
    assert.equal(paragraphs[detached.index].pagination.keepNext, keepNext ?? null)
    assert.equal(paragraphs[associated.index + 1].pagination.keepNext, keepNext === false ? null : true)
    assert.equal(report.results[0].state, 'addressed')
    assert.equal((await apply(report.revision)).revision, report.revision)
  }
})

test('linked directory diagnosis does not invent native TOC rules', async () => {
  const link = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK \\l _Toc123_WPSOffice_Level1 </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>第一章 绪论</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  const bytes = documentFixture(heading('目录') + link + heading('第一章 绪论') + paragraph('正文。'))
  const result = extractTemplateFromInspection(await inspect(bytes), '链接目录', bytes)
  assert.equal(result.rules.toc, undefined)
  assert.match(result.requirementDetails['目录 · 缺少可验证的原生目录规则'], /链接域目录/)
})

test('sample extraction trusts linked TOC levels only when the row resolves to its heading', async () => {
  const link = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText>HYPERLINK \\l _Toc12_WPSOffice_Level1</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    '<w:sdt><w:sdtContent><w:r><w:t>第一章 绪论</w:t></w:r></w:sdtContent></w:sdt>' +
    '<w:r><w:tab/></w:r><w:bookmarkStart w:id="13" w:name="_Toc12_WPSOffice_Level1Page"/>' +
    '<w:r><w:t>7</w:t></w:r><w:bookmarkEnd w:id="13"/><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
  const toc = '<w:sdt><w:sdtContent>' + paragraph('目录') + link + '</w:sdtContent></w:sdt>'
  for (const [title, valid] of [['第一章 绪论', true], ['第一章 范围', false]]) {
    const target = heading(title).replace('<w:r>', '<w:bookmarkStart w:id="12" w:name="_Toc12_WPSOffice_Level1"/><w:r>')
      .replace('</w:p>', '<w:bookmarkEnd w:id="12"/></w:p>')
    const bytes = documentFixture(toc + target + paragraph('正文内容。'))
    const result = extractTemplateFromInspection(await inspect(bytes), '样板', bytes)
    assert.deepEqual(result.rules.toc, valid ? {levels:1} : undefined)
    if (valid) assert.ok(result.issues.some(issue => issue.state === 'source' && /链接目录/u.test(issue.reason)))
    else assert.match(result.requirementDetails['目录 · 缺少可验证的原生目录规则'], /目标标题不一致/u)
  }
})

test('single-column template accepts an explicit fixed-width column and is idempotent', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-fixed-column-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const parts = unpack(documentFixture(paragraph('原文保留。')))
  parts['word/document.xml'] = Buffer.from(Buffer.from(parts['word/document.xml']).toString().replace(
    '</w:sectPr>', '<w:cols w:equalWidth="0" w:num="1"><w:col w:w="8505"/></w:cols></w:sectPr>'))
  const store = new DocumentStore(root)
  const doc = await store.create('固定单栏.docx', zipSync(parts))
  const application = { template: { name: '单栏', rules: { page: { columns: { count: 1, spacingTwips: 0, separator: false } } } }, skip: [], reviewPageLayout: true }
  const apply = revision => applyLayoutTemplate({ store, id: doc.id, revision, args: { scope: { kind: 'document' } }, application, persist: async () => {} })
  const first = await apply(1)
  assert.equal(first.results.find(rule => rule.id === 'page').state, 'addressed')
  const saved = await inspect(await store.bytes(doc.id))
  assert.equal(saved.sections[0].columns.count, 1)
  assert.equal(saved.paragraphs[0].text, '原文保留。')
  assert.equal((await apply(first.revision)).revision, first.revision)
  const checked = structuredClone(application.results)
  const followup = await applyLayoutTemplate({
    store, id: doc.id, revision:first.revision, args:{question:'是否还需要调整该节？'},
    application, persist:async()=>{},
  })
  assert.deepEqual(followup.results, checked)
  assert.deepEqual(application.results, checked)
  assert.equal(application.question, undefined)
})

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
  const current = await templates.save({ name: '新模板', rules: { heading4, toc: {levels:4} } })
  assert.deepEqual((await templates.read(current.id)).rules, { heading4, toc: {levels:4} })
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
    ['furniture', 'addressed'], ['pageNumbers', 'addressed'], ['tableLayout', 'addressed'], ['toc', 'needsDecision'],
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

test('written requirements use their stated settings regardless of the instruction paragraph formatting', async () => {
  const specification = '正文采用宋体小四，西文字体 Times New Roman，1.5 倍行距，首行缩进 2 字符。'
  const realSample = richParagraph('企业研究正文。', '<w:spacing w:line="240" w:lineRule="auto"/>')
  for (const font of ['宋体', '微软雅黑']) {
    const bytes = documentFixture(paragraph('排版要求') + richParagraph(specification, '',
      '<w:rFonts w:eastAsia="' + font + '"/><w:sz w:val="20"/>') + realSample)
    const result = extractTemplateFromInspection(await inspect(bytes), '版式说明.docx', bytes)
    assert.equal(result.rules.body.font.name, '宋体')
    assert.equal(result.rules.body.font.size, 12)
    assert.equal(result.rules.body.font.latinName, 'Times New Roman')
    assert.equal(result.rules.body.paragraph.lineSpacingMultiple, 1.5)
    assert.equal(result.rules.body.paragraph.firstLineIndentChars, 2)
    assert.equal(result.rules.body.paragraph.firstLineIndent, undefined)
    assert.equal(result.detectedCounts.body, 1)
    assert.ok(result.issues.some(issue => issue.state === 'source' && issue.reason.includes('第 2 段') && issue.reason.includes('优先采用')))
  }
})

test('sample placeholders carry explicit typography without treating prose parentheses as rules', async () => {
  const bytes = documentFixture(richParagraph('正文正文正文正文（宋体，小四）','', '<w:sz w:val="20"/>')
    + paragraph('正文（本章的研究使用宋体数据集）不属于格式说明。')
    + richParagraph('一级标题（黑体，三号）','', '<w:sz w:val="20"/>'))
  const result = extractTemplateFromInspection(await inspect(bytes), '注释样板.docx', bytes)
  assert.equal(result.rules.body.font.name, '宋体')
  assert.equal(result.rules.body.font.size, 12)
  assert.equal(result.rules.heading1.font.name, '黑体')
  assert.equal(result.rules.heading1.font.size, 16)
  assert.equal(result.detectedCounts.body, 2)
  const citations = result.issues.filter(x=>x.state==='source'&&x.target.startsWith('正文'))
  assert.equal(citations.length,1)
  assert.match(citations[0].reason,/第 1 段/u)
  assert.doesNotMatch(citations[0].reason,/第 2 段/u)
})

test('annotated sample text follows its section without promoting abstract typography to body', async () => {
  const bytes = documentFixture(heading('摘要')
    + richParagraph('正文正文正文（宋体，小四）', '<w:spacing w:line="500" w:lineRule="atLeast"/>', '<w:sz w:val="20"/>')
    + heading('绪论') + paragraph('正文（仿宋，五号）'))
  const result = extractTemplateFromInspection(await inspect(bytes), '分区样板.docx', bytes)
  assert.equal(result.rules.body.font.name, '仿宋')
  assert.equal(result.rules.body.font.size, 10.5)
  assert.equal(result.rules.chineseAbstract.font.name, '宋体')
  assert.equal(result.rules.chineseAbstract.font.size, 12)
  assert.equal(result.rules.chineseAbstract.paragraph.lineSpacingAtLeast, 25)
  assert.deepEqual(result.unresolvedRequirements, [])
})

test('mixed core typography remains open rather than silently choosing a sample size', async () => {
  const bytes = documentFixture(heading('绪论') + richParagraph('普通正文段落。','', '<w:sz w:val="22"/>')
    + richParagraph('另一个普通段落。','', '<w:sz w:val="24"/>'))
  const result = extractTemplateFromInspection(await inspect(bytes), '混合样板.docx', bytes)
  assert.equal(result.rules.body.font?.size, undefined)
  assert.ok(result.unresolvedRequirements.includes('正文 · 字号'))
  assert.match(result.requirementDetails['正文 · 字号'], /11、12 磅/)
})

test('body typography follows the sample default style when local overrides differ', async () => {
  const parts = unpack(documentFixture(heading('绪论') + paragraph('普通正文段落。') + paragraph('另一个沿用默认样式的段落。')
    + richParagraph('这个正文段落有单独的字号。','', '<w:sz w:val="23"/>')))
  parts['word/styles.xml'] = new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="DefaultBody"><w:name w:val="Normal"/>'
    + '<w:rPr><w:sz w:val="24"/></w:rPr></w:style></w:styles>')
  const bytes = zipSync(parts)
  const result = extractTemplateFromInspection(await inspect(bytes), '段落样板.docx', bytes)
  assert.equal(result.rules.body.font.size, 12)
  assert.ok(!result.unresolvedRequirements.includes('正文 · 字号'))
})

test('sample body keeps the evidenced line height when native formula paragraphs use other spacing', async () => {
  const minimum = (text, twips) => richParagraph(text, `<w:spacing w:line="${twips}" w:lineRule="atLeast"/>`)
  const formula = '<w:p><w:pPr><w:spacing w:line="222" w:lineRule="auto"/></w:pPr>'
    + '<w:r><w:t>（1）</w:t></w:r><m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">'
    + '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></m:oMathPara></w:p>'
  const inherited = paragraph('该段使用正文的默认行距。')
  const ordinary = minimum('该段规定最小行距，又不限制特殊行高。', 500)
  const makeSample = extra => {
    const parts = unpack(documentFixture(heading('正文标题') + inherited + ordinary + formula + extra))
    parts['word/styles.xml'] = new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>'
      + '<w:pPr><w:spacing w:line="500" w:lineRule="exact"/></w:pPr>'
      + '<w:rPr><w:sz w:val="24"/></w:rPr></w:style></w:styles>')
    return zipSync(parts)
  }
  const sample = makeSample('')
  const extracted = extractTemplateFromInspection(await inspect(sample), '报告样板.docx', sample)
  assert.equal(extracted.rules.body.paragraph.lineSpacingAtLeast, 25)
  const output = (await format(documentFixture(paragraph('目标正文。')), [{
    scope: 'namedStyle', indices: [0], styleName: '报告正文', ...extracted.rules.body,
  }])).bytes
  assert.equal((await inspect(output)).paragraphs[0].lineSpacing.rawValue, 500)
  const conflicting = makeSample(minimum('另一段普通正文明确采用其他行距。', 400))
  const conflict = extractTemplateFromInspection(await inspect(conflicting), '冲突样板.docx', conflicting)
  assert.ok(!Object.keys(conflict.rules.body.paragraph ?? {}).some(key => key.startsWith('lineSpacing')))
  assert.ok(conflict.unresolvedRequirements.includes('正文 · 行距'))

  const localOverride = makeSample(paragraph('另一段也继承同一正文行距。')
    + minimum('这一段有局部行距覆盖。', 400))
  const reliable = extractTemplateFromInspection(await inspect(localOverride), '报告样板.docx', localOverride)
  assert.equal(reliable.rules.body.paragraph.lineSpacingAtLeast, 25)
  assert.ok(!reliable.unresolvedRequirements.includes('正文 · 行距'))
})

test('specification tables and heading exceptions can be combined with advanced structural requirements', async () => {
  const specTable = table([
    ['毕业论文排版要求'],
    ['对象', '字体', '字号', '行距（磅）', '首行缩进'],
    ['正文', '宋体', '小四', '最小 20', '2 字符'],
    ['一级标题', '黑体', '三号', '固定 28', '0'],
  ])
  const bytes = documentFixture(paragraph('排版规范') + specTable
    + richParagraph('各级标题均加粗，其中二级标题不加粗\n三级标题段前 6 磅、段后 3 磅。')
    + paragraph('排版要求：一级和二级标题与下段同页。')
    + paragraph('页面设置：A4 横向，上下边距各 2.5 厘米，左边距 3 厘米。')
    + paragraph('页眉距上边缘 1.5 cm；目录显示到三级；标题编号用 1.1；表格采用三线表。'))
  const result = extractTemplateFromInspection(await inspect(bytes), '规范.docx', bytes)
  assert.equal(result.detectedCounts.tableText, 0)
  assert.deepEqual(result.rules.body, { font: { name: '宋体', size: 12 }, paragraph: { lineSpacingAtLeast: 20, firstLineIndentChars: 2 } })
  assert.deepEqual(result.rules.heading1, { font: { name: '黑体', size: 16, bold: true }, paragraph: { lineSpacing: 28, firstLineIndent: 0, keepNext: true } })
  assert.equal(result.rules.heading2.font.bold, false)
  assert.equal(result.rules.heading2.paragraph.keepNext, true)
  assert.deepEqual(result.rules.heading3, { font: { bold: true }, paragraph: { spaceBefore: 6, spaceAfter: 3 } })
  assert.deepEqual(result.rules.page, { page: { widthTwips: 16838, heightTwips: 11906, orientation: 'landscape' }, margins: { top: 1417, bottom: 1417, left: 1701 } })
  assert.deepEqual(result.rules.furniture, { headerDistanceTwips: 850 })
  assert.deepEqual(result.rules.toc, { levels: 3 })
  assert.deepEqual(result.rules.numbering, { scheme: 'decimal' })
  assert.deepEqual(result.rules.tableLayout, { threeLine: true })
  assert.ok(result.issues.some(issue => issue.reason.includes('表 1 第 3 行')))
})

test('contradictory and ungrounded written values are left for review without overwriting reliable fields', async () => {
  const statements = [
    '正文固定行距 28 磅。',
    '正文行距为 1.5 倍。',
    '正文不得使用五号。',
    '正文行距为 1.5～2 倍。',
    '正文使用黑体或仿宋。',
    '正文采用宋体。',
  ]
  for (const lines of [statements, [...statements].reverse()]) {
    const bytes = documentFixture(heading('一级标题') + paragraph('排版规范') + lines.map(paragraph).join(''))
    const result = extractTemplateFromInspection(await inspect(bytes), '冲突.docx', bytes)
    assert.equal(result.detectedCounts.heading1, 1)
    assert.equal(result.rules.body.font.name, '宋体')
    assert.equal(result.rules.body.font.size, undefined)
    assert.ok(!Object.keys(result.rules.body.paragraph ?? {}).some(key => key.startsWith('lineSpacing')))
    assert.ok(result.issues.some(issue => issue.target === '正文 · 行距' && issue.state === 'mixed'))
    assert.ok(result.issues.some(issue => issue.state === 'unavailable' && issue.reason.includes('不得使用')))
  }
})

test('character indent is written, read back and extracted as native Word units', async () => {
  const bytes = documentFixture(richParagraph('正文段落。', '<w:ind w:firstLine="480"/>'))
  const characterIndent = await format(bytes, [{ scope: 'indices', indices: [0], paragraph: { firstLineIndentChars: 2.25 } }])
  const raw = new TextDecoder().decode(unpack(characterIndent.bytes)['word/document.xml'])
  assert.match(raw, /w:firstLineChars="225"/u)
  assert.doesNotMatch(raw, /w:firstLine="/u)
  const visible = await inspect(characterIndent.bytes)
  assert.equal(visible.paragraphs[0].paragraph.firstLineIndentChars, 2.25)
  const result = extractTemplateFromInspection(visible, '缩进.docx', characterIndent.bytes)
  assert.equal(result.rules.body.paragraph.firstLineIndentChars, 2.25)
  assert.equal(result.rules.body.paragraph.firstLineIndent, undefined)
  const pointIndent = await format(characterIndent.bytes, [{ scope: 'indices', indices: [0], paragraph: { firstLineIndent: -12 } }])
  const final = (await inspect(pointIndent.bytes)).paragraphs[0].paragraph
  assert.equal(final.firstLineIndent, -12)
  assert.equal(final.firstLineIndentChars, undefined)
})

test('an extracted character indent is applied and verified through the template workflow', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-char-indent-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(root)
  const target = await store.create('目标文档.docx', documentFixture(paragraph('原正文保留。')))
  const source = documentFixture(paragraph('排版要求：正文用宋体小四，首行缩进 2 字符，行距最小 20 磅。'))
  const extracted = extractTemplateFromInspection(await inspect(source), '文字规范.docx', source)
  const run = (revision, rules) => applyLayoutTemplate({ store, id: target.id, revision, args: { scope: { kind: 'document' } },
    application: { template: { schemaVersion: 2, name: extracted.name, version: 1, rules }, skip: [] }, persist: async () => {} })

  const applied = await run(1, extracted.rules)
  assert.equal(applied.results.find(item => item.id === 'body').state, 'addressed')
  const bytes = await store.bytes(target.id)
  const before = (await inspect(bytes)).paragraphs[0]
  assert.equal(before.text, '原正文保留。')
  assert.equal(before.paragraph.firstLineIndentChars, 2)
  assert.equal(before.lineSpacing.rule, 'atLeast')
  assert.equal(before.lineSpacing.rawValue, 400)

  const metadata = await store.metadata(target.id)
  const reset = await run(metadata.revision, { body: { paragraph: { firstLineIndent: 0 } } })
  assert.equal(reset.results.find(item => item.id === 'body').state, 'addressed')
  const after = (await inspect(await store.bytes(target.id))).paragraphs[0]
  assert.equal(after.paragraph.firstLineIndent, 0)
  assert.equal(after.paragraph.firstLineIndentChars, undefined)
})

test('template exact spacing leaves room for displayed equations inside text paragraphs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-equation-spacing-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const store = new DocumentStore(root)
  const math = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>'
  const displayed = `<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${math}</m:oMathPara>`
  const mixed = fragment => `<w:p><w:r><w:t>The equation is defined as follows.</w:t></w:r>${fragment}</w:p>`
  const equationTable = `<w:tbl><w:tblPr/><w:tblGrid/><w:tr><w:tc><w:p>${displayed}</w:p></w:tc></w:tr></w:tbl>`
  const bytes = documentFixture(paragraph('This is a normal body paragraph.') + mixed(math) + mixed(displayed) +
    `<w:p>${displayed}</w:p>` + paragraph('Equation:') + equationTable)
  const target = await store.create('公式.docx', bytes)
  const application = {template:{schemaVersion:2, name:'公式排版', version:1,
    rules:{body:{font:{size:12}, paragraph:{lineSpacing:21}}}}, skip:[]}
  const result = await applyLayoutTemplate({store, id:target.id, revision:1, args:{scope:{kind:'document'}}, application, persist:async()=>{}})
  const saved = await inspect(await store.bytes(target.id))
  assert.deepEqual(saved.paragraphs.slice(0,3).map(p=>[p.lineSpacing.rule, p.lineSpacing.points, p.font.size]),
    [['exact',21,12],['exact',21,12],['atLeast',21,12]])
  assert.equal(saved.paragraphs[3].lineSpacing.rule, (await inspect(bytes)).paragraphs[3].lineSpacing.rule)
  assert.equal(saved.elements.equations, 4)
  assert.equal(saved.paragraphs.find(p=>p.text==='Equation:').pagination.keepNext, true)
  assert.equal(result.results.find(item=>item.id==='body').state, 'addressed')
})

test('sample formatting renders LaTeX source only on explicit request', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-latex-source-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const store = new DocumentStore(root)
  const formula = '$$x^2 = y$$'
  const bytes = documentFixture(paragraph('普通正文。') + paragraph(formula))
  const sample = {name:'样板',omitted:0,rules:{body:{font:{size:14}}}}
  for (const render of [false,true]) {
    const {id} = await store.create('公式.docx', bytes)
    const application = sampleTemplateApplication(sample, render ? '按样板排版。将 LaTeX 公式转为图片。' : '按样板排版')
    const result = await applyLayoutTemplate({store,id,revision:1,args:{},application,persist:async()=>{}})
    const saved = await inspect(await store.bytes(id,result.revision))
    assert.equal(saved.paragraphs[0].font.size,14)
    assert.equal(saved.paragraphs[1].text,render ? '' : formula)
    assert.equal(saved.elements.images,render ? 1 : 0)
    assert.equal(result.results.some(rule=>rule.id==='displayMath' && rule.state==='addressed'),render)
  }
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

test('template extraction does not arbitrate tied font pairs by paragraph order', async () => {
  const formatted = (text, eastAsia, latin) => richParagraph(text, '', `<w:rFonts w:eastAsia="${eastAsia}" w:ascii="${latin}" w:hAnsi="${latin}"/><w:sz w:val="24"/>`)
  const paragraphs = [formatted('企业正文甲。','宋体','Arial'), formatted('企业正文乙。','黑体','Calibri')]
  for (const order of [paragraphs, [...paragraphs].reverse()]) {
    const extracted = extractTemplateFromInspection(await inspect(documentFixture(order.join(''))))
    assert.equal(extracted.rules.body.font.name,undefined)
    assert.equal(extracted.rules.body.font.latinName,undefined)
    assert.equal(extracted.rules.body.font.size,12)
    assert.ok(extracted.issues.some(issue => issue.target === '正文字体' && issue.state === 'mixed'))
  }
})

test('template extraction does not replace an unresolved theme font or disagreeing Latin slots', async () => {
  for (const fonts of ['w:eastAsiaTheme="minorEastAsia" w:ascii="Arial" w:hAnsi="Arial"',
    'w:eastAsia="宋体" w:ascii="Arial" w:hAnsi="Calibri"']) {
    const input = documentFixture(richParagraph('样板正文。', '', `<w:rFonts ${fonts}/><w:sz w:val="24"/>`))
    const extracted = extractTemplateFromInspection(await inspect(input))
    assert.equal(extracted.rules.body.font.name, undefined)
    assert.equal(extracted.rules.body.font.latinName, undefined)
    assert.equal(extracted.rules.body.font.size, 12)
    assert.ok(extracted.issues.some(issue => issue.target === '正文字体' && issue.state === 'unavailable'))
  }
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
  const read = output => readOoxmlDocument(output).paragraphs[0]
  const preserved = read((await format(bytes, [{ ...operation, preserveInlineEmphasis: true }])).bytes)
  assert.deepEqual(preserved.styleEmphasis, { bold: false, italic: false })
  const emphases = p => p.runs.map(run => [run.font.bold, run.font.italic])
  assert.deepEqual(emphases(preserved), [[false, false], [true, true]])
  const replaced = read((await format(bytes, [operation])).bytes)
  assert.deepEqual(emphases(replaced), [[false, false], [false, false]])
})

test('sample extraction and template application keep bilingual abstract and keyword formats independent', async t => {
  const sample = documentFixture(paragraph('摘要') + richParagraph('摘要正文。', '', '<w:sz w:val="26"/>')
    + '<w:p><w:r><w:rPr><w:sz w:val="32"/><w:b/></w:rPr><w:t>关键词：</w:t></w:r><w:r><w:rPr><w:sz w:val="20"/></w:rPr><w:t>排版</w:t></w:r></w:p>'
    + paragraph('Abstract') + richParagraph('English summary.', '', '<w:sz w:val="24"/>')
    + richParagraph('Key words: typography', '', '<w:sz w:val="22"/>')
    + heading('第一章 绪论') + paragraph('普通正文。'))
  const extracted = extractTemplateFromInspection(await inspect(sample), '摘要样板.docx')
  assert.equal(extracted.detectedCounts.body, 1)
  assert.equal(extracted.rules.chineseAbstract.font.size, 13)
  assert.equal(extracted.rules.englishAbstract.font.size, 12)
  assert.equal(extracted.rules.chineseKeywordLabel.font.size, 16)
  assert.equal(extracted.rules.chineseKeywords.font.size, 10)
  assert.equal(extracted.rules.englishKeywords.font.size, 11)
  const openEnded = extractTemplateFromInspection(await inspect(documentFixture(paragraph('摘要') + paragraph('边界不明。'))))
  assert.equal(openEnded.rules.chineseAbstract, undefined)

  const root = await mkdtemp(join(tmpdir(), 'thesis-template-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const store = new DocumentStore(root)
  const template = await new LayoutTemplateStore(join(root,'templates')).save({name:'论文样式',rules:{
    chineseAbstract:{font:{size:13}}, englishAbstract:{font:{size:12}},
    chineseKeywordLabel:{font:{size:16,bold:true}}, chineseKeywords:{font:{size:10}},
    englishKeywordLabel:{font:{size:14,bold:true}}, englishKeywords:{font:{size:11}},
  }})
  const input = documentFixture(['摘要','中文正文。','关键词：排版','Abstract','English summary.','Key words: typography'].map(paragraph).join('') + heading('绪论') + paragraph('保留正文'))
  const doc = await store.create('合成论文.docx',input)
  const application = {template,skip:[]}
  const applied = await applyLayoutTemplate({store,id:doc.id,revision:1,args:{scope:{kind:'document'}},application,persist:async()=>{}})
  assert.ok(applied.results.every(rule=>rule.state==='addressed'), JSON.stringify(applied.results))
  assert.equal(applied.revision, 2)
  const final = await inspect(await new DocumentStore(root).bytes(doc.id))
  assert.equal(final.paragraphs[1].font.size,13)
  assert.equal(final.paragraphs[4].font.size,12)
  assert.deepEqual(final.paragraphs[2].keywordRanges.map(r=>r.fonts[0].size),[16,10])
  assert.deepEqual(final.paragraphs[5].keywordRanges.map(r=>r.fonts[0].size),[14,11])
  assert.deepEqual(final.paragraphs.map(p=>p.text),(await inspect(input)).paragraphs.map(p=>p.text))
})

test('mixed page settings wait for a decision while independent body styling is saved', async t => {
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
  const apply = (args,revision=1) => applyLayoutTemplate({ store, id: doc.id, revision, args, application, persist: async () => {} })
  const paused = await apply({ scope: { kind: 'document' } })
  assert.equal(paused.revision, 2)
  assert.equal((await store.metadata(doc.id)).revision, 2)
  const intermediate=await inspect(await store.bytes(doc.id,2))
  assert.equal(intermediate.paragraphs[1].font.size,12)
  assert.deepEqual(intermediate.sections,(await inspect(bytes)).sections)
  assert.equal(paused.results.find(rule => rule.id === 'page').state, 'needsDecision')
  assert.equal(application.pageConflict.canApply, true)
  application.pageDecision = 'skip'
  const continued = await apply({},paused.revision)
  assert.equal(continued.revision,paused.revision)
  assert.equal(continued.results.find(rule => rule.id === 'page').state, 'notApplicable')
  assert.equal(continued.results.find(rule => rule.id === 'body').state, 'addressed')
  const final = await inspect(await store.bytes(doc.id))
  assert.deepEqual(final.sections, (await inspect(bytes)).sections)
  assert.equal(final.paragraphs[1].font.size, 12)

  const second = await store.create('确认统一.docx', bytes)
  const confirmed = { template: application.template, skip: [], reviewPageLayout: true }
  const applySecond = (args,revision=1) => applyLayoutTemplate({ store, id: second.id, revision, args, application: confirmed, persist: async () => {} })
  const pending=await applySecond({ scope: { kind: 'document' } })
  confirmed.pageDecision = 'apply'
  const unified = await applySecond({},pending.revision)
  assert.equal(unified.results.find(rule => rule.id === 'page').state, 'addressed')
  assert.deepEqual((await inspect(await store.bytes(second.id))).sections.map(section => section.page.orientation), ['portrait', 'portrait'])
})

test('sample columns survive extraction, template save, and application to a new draft', async t => {
  const root=await mkdtemp(join(tmpdir(),'template-columns-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100}))
  const source=documentFixture(paragraph('原文保留。'))
  const columns={count:2,spacingTwips:0,separator:false}
  const {bytes}=await format(source,[{scope:'sections',sectionIndices:[0],columns}])
  const extracted=extractTemplateFromInspection(await inspect(bytes),'分栏样板.docx',bytes)
  assert.deepEqual(extracted.rules.page.columns,columns)
  const templates=new LayoutTemplateStore(join(root,'templates'))
  const template=await templates.save({name:'分栏',rules:{page:{columns:extracted.rules.page.columns}}})
  const store=new DocumentStore(join(root,'documents'))
  const {id}=await store.create('目标.docx',source)
  const application={template,skip:[],reviewPageLayout:true}
  const result=await applyLayoutTemplate({store,id,revision:1,args:{scope:{kind:'document'}},application,persist:async()=>{}})
  assert.equal(result.results[0].state,'addressed')
  const saved=await inspect(await store.bytes(id))
  assert.deepEqual(saved.sections[0].columns,{equalWidth:true,explicit:true,...columns})
  assert.equal(saved.paragraphs[0].text,'原文保留。')
})

test('one-off sample honors explicit overrides and refuses to guess an unbounded cover', async t => {
  const { sampleTemplateApplication } = await import('../server/document/templates/sample-template.ts')
  const root=await mkdtemp(join(tmpdir(),'sample-cover-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  const store=new DocumentStore(root)
  const sample={name:'一次性样板',omitted:0,rules:{body:{font:{size:20},paragraph:{alignment:'Centered'}},page:{margins:{top:900}}}}
  const message='按右侧样板排版，正文改为12磅，封面和分节保持原样。'
  assert.throws(()=>sampleTemplateApplication(sample,'正文改为12磅；正文改为14磅'),/冲突/u)
  assert.throws(()=>sampleTemplateApplication(sample,'只处理任意未指定章节'),/不能安全执行/u)
  const boundary='<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>'
  for (const split of [false,true]) {
    const bytes=documentFixture(paragraph('毕业论文')+paragraph('合成封面文字')+(split?boundary:'')+heading('第一章 绪论')+paragraph('合成正文。'))
    const doc=await store.create('合成稿.docx',bytes)
    const application=sampleTemplateApplication(sample,message)
    const result=await applyLayoutTemplate({store,id:doc.id,revision:1,args:{},application,persist:async()=>{}})
    if (!split) {
      assert.match(result.question,/无法可靠定位封面/u)
      assert.deepEqual(await store.bytes(doc.id,1),Buffer.from(bytes))
      continue
    }
    assert.equal(result.revision,2)
    const before=await inspect(bytes), after=await inspect(await store.bytes(doc.id,2))
    assert.deepEqual(after.sections,before.sections)
    assert.deepEqual(after.paragraphs.slice(0,3),before.paragraphs.slice(0,3))
    assert.equal(after.paragraphs.at(-1).font.size,12)
    assert.equal(readOoxmlDocument(await store.bytes(doc.id,2)).paragraphs.at(-1).alignment,'Centered')
  }
})

const thesisFront = paragraph('硕士学位论文')
  + richParagraph('论文题目：', '', '<w:sz w:val="20"/>').replace('</w:p>', '<w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t>面向示例的研究</w:t></w:r></w:p>')
  + paragraph('Title: Example research') + table([['姓名与学号']])
  + heading('目录') + richParagraph('第一章 绪论\t1', '<w:outlineLvl w:val="0"/>', '<w:sz w:val="24"/>')
  + heading('插图') + heading('图 1 示例\t2')

test('thesis template samples exclude cover metadata and lists before the real chapter', async () => {
  const bytes = documentFixture(thesisFront + heading('第一章 绪论')
    + richParagraph('实际的正文段落。', '', '<w:sz w:val="24"/>'))
  const result = extractTemplateFromInspection(await inspect(bytes), '分区样板.docx', bytes)
  assert.equal(result.detectedCounts.body, 1)
  assert.equal(result.rules.body.font.size, 12)
  assert.equal(result.detectedCounts.heading1, 1)
  assert.equal(result.detectedCounts.tableText, 0)
  assert.ok(result.unresolvedRequirements.some(item=>item.includes('目录')))
})

test('thesis template writes labelled title ranges without formatting cover metadata or accepting a missing TOC', async t => {
  const root = await mkdtemp(join(tmpdir(), 'thesis-template-ranges-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new DocumentStore(root)
  const equationTable = table([['FORMULA','（1-1）']]).replace('<w:r><w:t>FORMULA</w:t></w:r>',
    '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x=1</m:t></m:r></m:oMath>')
  const bytes = documentFixture(thesisFront + heading('第一章 绪论') + paragraph('实际的正文段落。') + table([['正文表格'],['数据']]) + equationTable)
  const doc = await store.create('分区稿.docx', bytes)
  const rules = { title:{font:{size:26}}, englishTitle:{font:{size:16}}, body:{font:{size:12}}, toc:{levels:3}, tableLayout:{threeLine:true} }
  const application = { template:{name:'规则',schemaVersion:2,sample:true,rules}, skip:[], fixedScope:{kind:'document'} }
  const result = await applyLayoutTemplate({store,id:doc.id,revision:1,args:{},application,persist:async()=>{}})
  const states = Object.fromEntries(result.results.map(r=>[r.id,r.state]))
  assert.deepEqual(states,{title:'addressed',englishTitle:'addressed',body:'addressed',toc:'needsDecision',tableLayout:'addressed'})
  assert.equal(result.results.find(r=>r.id==='tableLayout').total,1)
  const before = readOoxmlDocument(bytes).paragraphs, after = readOoxmlDocument(await store.bytes(doc.id)).paragraphs
  assert.deepEqual(after.map(p=>p.text), before.map(p=>p.text))
  assert.equal(after[1].runs.find(r=>r.text==='论文题目：').font.size,10)
  assert.equal(after[1].runs.find(r=>r.text==='面向示例的研究').font.size,26)
  assert.equal(after[2].runs.find(r=>r.text==='Example research').font.size,16)
  const evidence = p => ({text:p.text,style:p.styleId,heading:p.outlineLevel,runs:p.runs.map(r=>({text:r.text,font:r.font}))})
  assert.deepEqual(after.slice(3,9).map(evidence),before.slice(3,9).map(evidence))
  assert.equal(after.find(p=>p.text==='实际的正文段落。').font.size,12)
  const saved = await inspect(await store.bytes(doc.id)), original = await inspect(bytes)
  assert.deepEqual(saved.tables[0],original.tables[0])
  assert.equal(saved.tables[1].appearance.threeLine,true)
  assert.equal(original.tables[2].equationLayout,true)
  assert.deepEqual(saved.tables[2],original.tables[2])
})

test('one sample task binds caption list page fields only to unique source captions', async t=>{
  const {sampleTemplateApplication}=await import('../server/document/templates/sample-template.ts')
  const root=await mkdtemp(join(tmpdir(),'caption-list-template-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  const store=new DocumentStore(root)
  const caption=paragraph('图 1-1：示例结构')
  const front=heading('目录')+heading('插图')+'<w:sdt><w:sdtContent><w:p><w:r><w:t>图 1-1：示例结构</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>19</w:t></w:r></w:p></w:sdtContent></w:sdt>'
  for(const [duplicate,automatic] of [[false,false],[true,false],[false,true]]) {
    const doc=await store.create('合成稿.docx',documentFixture(front+heading('第一章 绪论')+paragraph('示例正文。')+caption+(duplicate?caption:'')))
    const frontMatterSource = automatic ? await store.saveSampleSource(documentFixture(paragraph('参考样板。'))) : undefined
    const application=sampleTemplateApplication({name:'合成样板',omitted:0,rules:{body:{font:{size:12}}},frontMatterSource},
      automatic ? '按样板排版' : '按样板排版，更新图表清单页码。')
    const run=revision=>applyLayoutTemplate({store,id:doc.id,revision,args:{},application,persist:async()=>{}})
    const result=await run(1)
    const item=result.results.find(r=>r.id==='captionListPages')
    const main=Buffer.from(unpack(await store.bytes(doc.id))['word/document.xml']).toString()
    assert.equal(item?.state,duplicate?'needsDecision':'addressed')
    if(duplicate)assert.doesNotMatch(main,/PAGEREF/u)
    else {
      assert.match(main,/PAGEREF PiCaptionPage\d+ /u)
      assert.doesNotMatch(main,/>19</u)
      assert.match(item.reason,/未核验/u)
      assert.equal((await run(result.revision)).revision,result.revision)
    }
  }
})

test('a sample restores front section headings without applying chapter styles to catalogue rows', async t => {
  const root = await mkdtemp(join(tmpdir(), 'template-front-headings-'))
  t.after(() => rm(root, {recursive:true, force:true, maxRetries:5}))
  const store = new DocumentStore(root)
  const sectionTitles = ['摘要','ABSTRACT','目录','插图','表格']
  const sectionIds = ['chineseAbstractHeading','englishAbstractHeading','contentsHeading','figureListHeading','tableListHeading']
  const following = ['摘要的正文。','Abstract text.','第一章 绪论\t1','图 1-1：示例结构\t4','表 1-1：示例数据\t5']
  const make = format => documentFixture(sectionTitles.map((title,index) =>
    format(title) + richParagraph(following[index], '', index >= 2 ? '<w:sz w:val="20"/>' : '')).join('') +
    heading('第一章 绪论') + paragraph('实际正文段落。') + heading('表格'))
  const sample = make(title => richParagraph(title, '<w:outlineLvl w:val="0"/><w:jc w:val="center"/>',
    '<w:b/><w:sz w:val="30"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="黑体"/>'))
  const extracted = extractTemplateFromInspection(await inspect(sample), '分区标题.docx', sample)
  const rules = Object.fromEntries(sectionIds.map(id => [id, extracted.rules[id]]))
  assert.ok(Object.values(rules).every(rule => rule.font.size === 15 && rule.font.bold && rule.paragraph.alignment === 'Centered'))
  const source = make(title => richParagraph(title, '', '<w:b w:val="0"/><w:sz w:val="22"/>'))
  const document = await store.create('去格式文档.docx', source)
  const application = {template:{name:'分区标题',schemaVersion:2,rules},skip:[],fixedScope:{kind:'document'}}
  const run = revision => applyLayoutTemplate({store,id:document.id,revision,args:{},application,persist:async()=>{}})
  const result = await run(1)
  assert.ok(result.results.every(rule => rule.state === 'addressed' && rule.verified === 1))
  const after = (await inspect(await store.bytes(document.id))).paragraphs
  assert.deepEqual(after.filter((_,index) => index < 10 && index % 2 === 0).map(p => [p.text,p.font.size,p.font.bold,p.paragraph.alignment,p.heading]),
    sectionTitles.map(title => [title,15,true,'Centered',0]))
  assert.deepEqual(after.filter((_,index) => index < 10 && index % 2 === 1).map(p => p.text), following)
  assert.equal(after[5].font.size,10)
  assert.equal(after[7].font.size,10)
  assert.equal(after[9].font.size,10)
  assert.notEqual(after.at(-1).font.size,15)
  assert.equal((await run(result.revision)).revision,result.revision)
})

test('ambiguous front headings and explicit missing targets keep the task open without changing other text', async t => {
  const { sampleTemplateApplication } = await import('../server/document/templates/sample-template.ts')
  const root = await mkdtemp(join(tmpdir(), 'template-missing-targets-'))
  t.after(() => rm(root, {recursive:true, force:true, maxRetries:5}))
  const store = new DocumentStore(root)
  const source = documentFixture(heading('目录') + paragraph('插图') + paragraph('图 1 标题') +
    paragraph('插图') + paragraph('图 2 标题') + heading('第一章 绪论') + paragraph('一段保留的正文。'))
  const {id} = await store.create('标题不足.docx', source)
  const application = sampleTemplateApplication({name:'测试样板',omitted:0,rules:{figureListHeading:{font:{size:15}}}},
    '按样板排版，副标题改为16磅。')
  const outcome = await applyLayoutTemplate({store,id,revision:1,args:{},application,persist:async()=>{}})
  assert.deepEqual(outcome.results.map(({id,state,total})=>[id,state,total]), [
    ['figureListHeading','needsDecision',2], ['subtitle','needsDecision',0],
  ])
  assert.equal(outcome.revision,1)
  assert.deepEqual(await store.bytes(id),Buffer.from(source))
})

test('disjoint template styles share a single commit and preserve their individual readback',async t=>{
  const root=await mkdtemp(join(tmpdir(),'template-style-batch-'))
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}))
  const store=new DocumentStore(root)
  const source=documentFixture(heading('第一章 绪论')+paragraph('正文原文。'))
  const {id}=await store.create('样式批次.docx',source)
  const application={template:{name:'样板',schemaVersion:2,rules:{heading1:{font:{size:16}},body:{font:{size:12}}}},skip:[],fixedScope:{kind:'document'}}
  const run=revision=>applyLayoutTemplate({store,id,revision,args:{},application,persist:async()=>{}})
  const result=await run(1)
  assert.equal(result.revision,2)
  assert.ok(result.results.every(rule=>rule.state==='addressed'&&rule.verified===1))
  const saved=(await inspect(await store.bytes(id,2))).paragraphs
  assert.deepEqual(saved.map(p=>[p.text,p.font.size,p.heading]),[['第一章 绪论',16,1],['正文原文。',12,0]])
  assert.ok(saved.every(p=>p.style.startsWith('PiStyle')))
  assert.notEqual(saved[0].style,saved[1].style)
  assert.equal((await run(2)).revision,2)
})

test('cancelling a staged DOCX after a successful change keeps the entire saved revision', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-candidate-cancel-'))
  t.after(() => rm(root, {recursive:true, force:true}))
  const store = new DocumentStore(root)
  const original = documentFixture(paragraph('保留原稿'))
  const {id} = await store.create('取消测试.docx',original)
  const controller = new AbortController()
  const commits = []
  store.onCommit(commit => commits.push(commit.revision))
  await assert.rejects(store.stageDocument(id,1,'套版',controller.signal,async candidate => {
    const change = await candidate.apply(id,1,[{scope:'indices',indices:[0],font:{size:20}}],controller.signal)
    assert.equal(change.document.revision,2)
    assert.deepEqual(Buffer.from(await store.bytes(id,1)),Buffer.from(original))
    controller.abort()
  }),{name:'AbortError'})
  assert.deepEqual(commits,[])
  assert.equal((await store.metadata(id)).revision,1)
  assert.deepEqual(Buffer.from(await store.bytes(id,1)),Buffer.from(original))
})

test('template reads and applies back section headings independently of bibliography text', async t => {
  const root = await mkdtemp(join(tmpdir(), 'back-section-headings-'))
  t.after(() => rm(root, { recursive:true, force:true }))
  const store = new DocumentStore(root)
  const headings = [
    ['参考文献','referencesHeading'], ['致谢','acknowledgmentsHeading'],
    ['附录','appendixHeading'], ['攻读硕士学位期间科研情况','researchRecordHeading'],
  ]
  const build = formatted => documentFixture(headings.map(([text]) => {
    const geometry = '<w:outlineLvl w:val="0"/>' + (formatted ? '<w:jc w:val="center"/>' : '')
    const font = formatted ? '<w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr>' : ''
    return `<w:p><w:pPr>${geometry}</w:pPr><w:r>${font}<w:t>${text}</w:t></w:r></w:p>${paragraph('Section content.')}`
  }).join(''))
  const sample = build(true)
  const { name, rules } = extractTemplateFromInspection(await inspect(sample), '文末标题样板.docx', sample)
  for (const [,id] of headings) {
    assert.equal(rules[id]?.font?.size, 16, id)
    assert.equal(rules[id]?.paragraph?.alignment, 'Centered', id)
  }
  assert.notEqual(rules.references?.font?.size, 16)
  const target = await store.create('待排版.docx', build(false))
  const application = {template:{schemaVersion:2,name,version:1,rules},skip:[]}
  const result = await applyLayoutTemplate({store,id:target.id,revision:1,args:{scope:{kind:'document'}},application,persist:async()=>{}})
  const saved = await inspect(await store.bytes(target.id))
  for (const [text,id] of headings) {
    const p=saved.paragraphs.find(p=>p.text===text)
    assert.equal(p.font.size,16,id)
    assert.equal(p.paragraph.alignment,'Centered',id)
    assert.equal(result.results.find(row=>row.id===id).state,'addressed',id)
  }
})
