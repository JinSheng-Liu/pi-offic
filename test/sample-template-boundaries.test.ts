import assert from 'node:assert/strict'
import test from 'node:test'
import {sampleTemplateApplication} from '../server/document/templates/sample-template.ts'
import {resolveChatTemplate} from '../server/chat-request.ts'
import {extractTemplateFromInspection} from '../server/document/templates/template-extract.ts'
import {inspect} from '../server/document/structure.ts'
import {documentFixture,richParagraph} from './helpers/docx-fixture.ts'

const sample={name:'样板',omitted:2,rules:{body:{font:{name:'宋体'}},heading3:{font:{name:'黑体'}}},
  unresolvedRequirements:['正文 · 字号','三级标题 · 字号','三级标题 · 字体','正文 · 文字规范冲突']}

test('removing caption screenshots requires a direct request and conflicts with preserving pictures', () => {
  const command = '移除表题附带的浮动截图'
  assert.equal(sampleTemplateApplication(sample, '按样板排版').removeTableCaptionPictures, undefined)
  assert.equal(sampleTemplateApplication(sample, `按样板排版，${command}`).removeTableCaptionPictures, true)
  assert.throws(() => sampleTemplateApplication(sample, `不要${command}`), /补充要求/u)
  assert.throws(() => sampleTemplateApplication(sample, `${command}，保留图片内容与尺寸`), /要求冲突/u)
  assert.throws(() => sampleTemplateApplication(sample, `${command}，图片位置保持原样`), /要求冲突/u)
})

test('stored templates can use explicit screenshot cleanup without applying it to a paragraph selection', async () => {
  const selection = {id:'template',version:1}
  const templates = {requireVersion:async ()=>sample}
  const message = '按模板排版，移除表题中的浮动截图'
  assert.equal((await resolveChatTemplate({message,template:selection},null,templates)).removeTableCaptionPictures,true)
  const quoted = '只参考示例“按模板排版，移除表题中的浮动截图，正文改为12磅”'
  assert.equal((await resolveChatTemplate({message:quoted,template:selection},null,templates)).removeTableCaptionPictures,undefined)
  const paragraph={index:0,text:'表 1 数据'}
  await assert.rejects(resolveChatTemplate({message,template:{...selection,paragraph}},null,templates),/清除段落选区/u)
  await assert.rejects(resolveChatTemplate({message:message+'；不要删除任何图片',template:selection},null,templates),/要求冲突/u)
})

test('sample explanation is bounded and cannot resolve a missing rule', () => {
  const input = { ...sample, requirementDetails: { '正文 · 字号': '样板出现 11.5、12 磅。' } }
  const application = sampleTemplateApplication(input, '按样板排版')
  assert.equal(application.requirementDetails['正文 · 字号'], input.requirementDetails['正文 · 字号'])
  assert.ok(application.unresolvedRequirements.includes('正文 · 字号'))
  assert.deepEqual(sampleTemplateApplication(input, '正文改为12磅').requirementDetails, {})
  assert.deepEqual(sampleTemplateApplication(input, '正文的字号采用小四'), sampleTemplateApplication(input, '正文改为12磅'))
  assert.throws(() => sampleTemplateApplication({ ...input, requirementDetails: { '正文 · 字号': 'x'.repeat(501) } }, '按样板排版'), /依据无效/)
  assert.throws(() => sampleTemplateApplication({ ...input, requirementDetails: { unknown: '依据' } }, '按样板排版'), /依据无效/)
})

test('explicit sample size resolves only that role size gap without mutating extraction',()=>{
  const before=structuredClone(sample)
  const a=sampleTemplateApplication(sample,'正文改为12磅；三级标题改为12磅')
  assert.equal(a.template.rules.body.font.size,12)
  assert.equal(a.template.rules.heading3.font.size,12)
  assert.deepEqual(a.unresolvedRequirements,['三级标题 · 字体','正文 · 文字规范冲突'])
  assert.deepEqual(sample,before)
  assert.deepEqual(sampleTemplateApplication(sample,'按样板排版').unresolvedRequirements,sample.unresolvedRequirements)
  assert.throws(()=>sampleTemplateApplication(sample,'正文改为12磅；正文改为14磅'),/冲突/u)
})

test('sample formatting accepts directory page writeback as a task requirement', () => {
  for (const request of ['重算并核对目录页码', '按 Studio 分页更新页码']) {
    const prompt = `按样板排版。正文改为12磅。${request}。`
    assert.equal(sampleTemplateApplication(sample,prompt).template.rules.body.font.size,12)
    assert.throws(() => sampleTemplateApplication(sample,prompt+'目录保持原样。'), /要求冲突/u)
  }
})

test('sample formatting rejects conversion conflicting with retaining formula source', () => {
  assert.throws(() => sampleTemplateApplication(sample,'按样板排版。将 LaTeX 公式转成图片。公式保持原样。'), /要求冲突/u)
})

test('stored templates respect a request to retain only the main directory', async () => {
  const template = {id:'test-template',version:1}
  const templates = {requireVersion:async () => ({...sample,rules:{...sample.rules,toc:{levels:3}}})}
  const application = await resolveChatTemplate({template,message:'按模板排版。保留原目录。更新图表清单页码。'},null,templates)
  assert.equal(application.preserveToc,true)
  assert.deepEqual(application.skip,['toc'])
  assert.equal(application.captionListPages,true)
  await assert.rejects(resolveChatTemplate({template,message:'保留主目录。重算目录页码。'},null,templates),/要求冲突/u)
})

test('sample extraction does not learn heading typography from Normal prose with outline levels',async()=>{
  const paragraphs=richParagraph('第一章 绪论','<w:outlineLvl w:val="0"/>')
    +richParagraph('1.1.1 命中率对比','<w:pStyle w:val="Heading3"/><w:outlineLvl w:val="2"/>','<w:rFonts w:eastAsia="黑体" w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>')
    +richParagraph('这是一段普通说明。本文进一步介绍处理过程。','<w:outlineLvl w:val="2"/>','<w:sz w:val="18"/>')
  const d=await inspect(documentFixture(paragraphs))
  const r=extractTemplateFromInspection(d)
  assert.equal(r.detectedCounts.heading3,1)
  assert.equal(r.rules.heading3.font.size,12)
  assert.ok(r.issues.some(i=>i.target==='疑似标题'&&i.state==='unavailable'))
})

test('retired rendering requests cannot be accepted as sample rules',()=>{
  for (const request of ['修复封面字段断行','最后复查全部页面']) {
    assert.throws(()=>sampleTemplateApplication(sample,'按样板排版；'+request),/已移除/u)
  }
})
