import test from 'node:test'
import assert from 'node:assert/strict'
import { formatHeaderFooter } from '../server/document/sections/header-footer.mjs'
import { createBlankDocument } from '../server/document/blank.mjs'
import { openWordParts, internalStoryPath, R } from '../server/document/word-parts.mjs'
import { zipSync } from 'fflate'
import { unpack, xml, W } from '../server/document/package.mjs'
import { inspect } from '../server/document/structure.mjs'

const encode = text => new TextEncoder().encode(text)
const decode = bytes => new TextDecoder().decode(bytes)
function resolve(bytes, kind) {
  const parts = unpack(bytes), {rels} = openWordParts(parts)
  const document = xml(parts['word/document.xml'])
  let inherited
  return [...document.getElementsByTagNameNS(W, 'sectPr')].map(section => {
    const ref = [...section.getElementsByTagNameNS(W, `${kind}Reference`)].find(node => node.getAttributeNS(W,'type') === 'default')
    if (ref) inherited = internalStoryPath(rels, ref.getAttributeNS(R,'id'), kind)
    return inherited
  })
}
const operation = { scope:'headerFooter', kind:'header', variant:'default' }

function threeSections() {
  const parts = unpack(createBlankDocument())
  const path = 'word/document.xml'
  const breakParagraph = '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>'
  parts[path] = encode(decode(parts[path]).replace(/<w:sectPr\b/u, breakParagraph.repeat(2) + '<w:sectPr'))
  return zipSync(parts)
}

test('native furniture creates header text and persists formatting after reopen', () => {
  const result = formatHeaderFooter(createBlankDocument(), {
    scope:'headerFooter',sectionIndices:[0],kind:'header',variant:'default',
    text:'研究报告',font:{name:'宋体',size:10.5,bold:true},alignment:'Centered',
  })
  const reopened = xml(unpack(result.bytes)[resolve(result.bytes,'header')[0]])
  assert.equal(reopened.getElementsByTagNameNS(W,'t')[0].textContent,'研究报告')
  assert.equal(reopened.getElementsByTagNameNS(W,'jc')[0].getAttributeNS(W,'val'),'center')
  assert.equal(reopened.getElementsByTagNameNS(W,'b')[0].getAttributeNS(W,'val'),'1')
})

test('furniture rejects empty updates and invalid section without publishing', () => {
  const bytes=createBlankDocument()
  assert.throws(()=>formatHeaderFooter(bytes,{scope:'headerFooter',sectionIndices:[9],kind:'footer',variant:'default',text:'测试'}),/超出/)
  assert.throws(()=>formatHeaderFooter(bytes,{scope:'headerFooter',sectionIndices:[0],kind:'footer',variant:'default'}),/未指定/)
})

test('local editing preserves earlier and later inherited content, including blank stories', () => {
  const empty = threeSections()
  const before = formatHeaderFooter(empty, { ...operation, sectionIndices:[0, 1, 2], text:'原页眉' }).bytes
  const readHeaders = bytes => {
    const parts = unpack(bytes)
    return resolve(bytes, 'header').map(path => {
      return path ? xml(parts[path]).documentElement.textContent : ''
    })
  }
  const changed = formatHeaderFooter(before, { ...operation, sectionIndices:[1], text:'第二节页眉' }).bytes
  assert.deepEqual(readHeaders(changed), ['原页眉', '第二节页眉', '原页眉'])
  const fromBlank = formatHeaderFooter(empty, { ...operation, sectionIndices:[0, 2], text:'选中节' }).bytes
  assert.deepEqual(readHeaders(fromBlank), ['选中节', '', '选中节'])
})

test('layout options persist with per-section first page and document-wide odd/even', async () => {
  const written = formatHeaderFooter(threeSections(), {
    ...operation, variant:'even', sectionIndices:[1], text:'偶数页',
    titlePage:true, evenAndOddHeaders:true, headerDistanceTwips:300, footerDistanceTwips:360,
  }).bytes
  const inspection = await inspect(written)
  assert.deepEqual(inspection.sections.map(s => s.titlePage), [false, true, false])
  assert.deepEqual(inspection.sections.map(s => s.evenAndOddHeaders), [true, true, true])
  assert.equal(inspection.sections[1].margins.header, 300)
  assert.equal(inspection.sections[1].margins.footer, 360)
  const disabled = formatHeaderFooter(written, {
    scope:'headerFooter', sectionIndices:[1], titlePage:false, evenAndOddHeaders:false, footerDistanceTwips:0,
  }).bytes
  const reread = await inspect(disabled)
  assert.deepEqual(reread.sections.map(s => s.titlePage), [false, false, false])
  assert.deepEqual(reread.sections.map(s => s.evenAndOddHeaders), [false, false, false])
  assert.equal(reread.sections[1].margins.footer, 0)
})

test('a PAGE field blocks only text replacement in its own story and survives formatting', () => {
  const footer = { ...operation, kind:'footer', sectionIndices:[0] }
  const before = formatHeaderFooter(createBlankDocument(), { ...footer, text:'1' }).bytes
  const path = resolve(before, 'footer')[0]
  const parts = unpack(before)
  parts[path] = encode(decode(parts[path]).replace(/(<w:r(?:\s[^>]*)?>.*?<\/w:r>)/su,
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>$1<w:r><w:fldChar w:fldCharType="end"/></w:r>'))
  assert.match(decode(parts[path]), /instrText>PAGE/)
  const bytes = zipSync(parts)
  assert.throws(() => formatHeaderFooter(bytes, { ...footer, text:'覆盖' }), /复杂内容/)
  const styled = unpack(formatHeaderFooter(bytes, { ...footer, alignment:'Centered', font:{size:10.5} }).bytes)
  assert.equal(xml(styled[path]).getElementsByTagNameNS(W, 'instrText')[0].textContent, 'PAGE')
  assert.equal(xml(styled[path]).getElementsByTagNameNS(W, 'jc')[0].getAttributeNS(W, 'val'), 'center')
  assert.equal(xml(styled[path]).getElementsByTagNameNS(W, 'sz')[0].getAttributeNS(W, 'val'), '21')
  for (const name of Object.keys(parts)) if (name !== path) assert.deepEqual(styled[name], parts[name])
  const another = formatHeaderFooter(bytes, { ...footer, variant:'first', text:'首页页脚' }).bytes
  assert.deepEqual(unpack(another)[path], parts[path])
})
