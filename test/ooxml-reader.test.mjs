import test from 'node:test'
import assert from 'node:assert/strict'
import {zipSync} from 'fflate'
import {createBlankDocument} from '../server/document/blank.mjs'
import {readOoxmlDocument} from '../server/document/ooxml-reader.mjs'
import {paragraphRole} from '../server/document/styles/paragraph-role.mjs'
import {format} from '../server/document/format.mjs'
import {unpack,xml,W,canonical} from '../server/document/package.mjs'

function fixture(body) {
  const parts=unpack(createBlankDocument())
  parts['word/document.xml']=new TextEncoder().encode(`<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`)
  return zipSync(parts)
}
test('reader preserves symbol codes and special text without inventing a glyph',async()=>{
  const source=fixture('<w:p><w:r><w:t>A</w:t><w:sym w:font="Wingdings 2" w:char="00A3"/><w:noBreakHyphen/><w:softHyphen/><w:tab/><w:br/><w:t>B</w:t></w:r></w:p>')
  assert.equal(readOoxmlDocument(source).paragraphs[0].text,'A\u00a3\u2011\u00ad\t\u000bB')
  const result=await format(source,[{scope:'all',paragraph:{lineSpacingMultiple:1.5}}])
  const symbol=bytes=>xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W,'sym')[0]
  assert.equal(canonical(symbol(source)),canonical(symbol(result.bytes)))
  await assert.rejects(format(source,[{scope:'text',indices:[0],text:'A',font:{bold:true}}]),/复杂结构/)
})
test('OOXML formatting preserves unrelated indentation and spacing attributes',async()=>{
  const source=fixture('<w:p><w:pPr><w:ind w:left="480" w:firstLineChars="200"/><w:spacing w:before="120" w:after="80" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:t>正文 English</w:t></w:r></w:p>')
  const result=await format(source,[{scope:'all',font:{name:'宋体',latinName:'Times New Roman'},paragraph:{firstLineIndent:-24,lineSpacing:18}}])
  const p=readOoxmlDocument(result.bytes).paragraphs[0]
  assert.equal(p.leftIndent,24)
  assert.equal(p.firstLineIndent,-24)
  assert.equal(p.spaceBefore,6)
  assert.equal(p.spaceAfter,4)
  assert.equal(p.p.pPr.ind.firstLineChars,undefined)
  assert.equal(p.p.pPr.ind.hangingChars,0)
  assert.equal(p.p.pPr.spacing.line,360)
  assert.equal(p.p.pPr.spacing.lineRule,'exact')
  assert.equal(p.runs[0].value.rPr.rFonts.eastAsia,'宋体')
  assert.equal(p.runs[0].value.rPr.rFonts.ascii,'Times New Roman')
})

test('point indent explicitly cancels inherited character indentation on selected paragraphs',async()=>{
  const reference='<w:pPr><w:pStyle w:val="InheritedIndent"/></w:pPr>'
  const direct='<w:pPr><w:pStyle w:val="InheritedIndent"/><w:ind w:firstLine="240"/></w:pPr>'
  const parts=unpack(fixture(['Context','Selected','Neighbor'].map((text,i)=>
    '<w:p>'+[direct,reference,reference][i]+'<w:r><w:t>'+text+'</w:t></w:r></w:p>').join('')))
  parts['word/styles.xml']=Buffer.from('<w:styles xmlns:w="'+W+'">'+
    '<w:style w:type="paragraph" w:styleId="BaseIndent"><w:pPr><w:ind w:firstLineChars="200"/></w:pPr></w:style>'+
    '<w:style w:type="paragraph" w:styleId="InheritedIndent"><w:basedOn w:val="BaseIndent"/></w:style></w:styles>')
  const bytes=zipSync(parts)
  const before=readOoxmlDocument(bytes).paragraphs
  assert.equal(before[0].firstLineIndentChars,2)
  const result=await format(bytes,[{scope:'indices',indices:[0],paragraph:{firstLineIndent:12}},
    {scope:'indices',indices:[1],paragraph:{firstLineIndent:-12}}])
  const after=readOoxmlDocument(result.bytes).paragraphs
  assert.deepEqual(after.slice(0,2).map(p=>[p.firstLineIndent,p.firstLineIndentChars]),[[12,undefined],[-12,undefined]])
  assert.equal(after[0].p.pPr.ind.firstLineChars,0)
  assert.equal(after[1].p.pPr.ind.hangingChars,0)
  assert.equal(after[2].firstLineIndentChars,2)
  assert.deepEqual(unpack(result.bytes)['word/styles.xml'],unpack(bytes)['word/styles.xml'])
  const again=await format(result.bytes,[{scope:'indices',indices:[0],paragraph:{firstLineIndentChars:0}}])
  const zero=readOoxmlDocument(again.bytes).paragraphs[0]
  assert.equal(zero.firstLineIndentChars,0)
  assert.equal(zero.firstLineIndent,0)
})

test('generated TOC paragraphs are excluded from body formatting without TOC styles',async()=>{
  const source=fixture('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p><w:p><w:r><w:t>第一章 1</w:t></w:r></w:p><w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p><w:p><w:r><w:t>实际正文</w:t></w:r></w:p>')
  const before=readOoxmlDocument(source)
  assert.equal(paragraphRole(before.paragraphs[1]),'toc')
  const result=await format(source,[{scope:'body',font:{size:16}}])
  assert.equal(result.affected,1)
  const after=readOoxmlDocument(result.bytes)
  assert.equal(after.paragraphs[3].font.size,16)
  assert.equal(after.paragraphs[1].font.size,before.paragraphs[1].font.size)
})
