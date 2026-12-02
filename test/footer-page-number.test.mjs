import test from 'node:test'
import assert from 'node:assert/strict'
import {documentFixture,paragraph,paragraphDocument} from './helpers/docx-fixture.mjs'
import {zipSync,unzipSync} from 'fflate'
import {format,inspect} from '../server/engine.mjs'
import {xml,W} from '../server/document/package.mjs'
test('formats PAGE inside content controls, preserves fields and refuses inherited shared footer',async()=>{
  const parts=unzipSync(paragraphDocument(['正文'])),decode=n=>new TextDecoder().decode(parts[n]),encode=s=>new TextEncoder().encode(s)
  parts['word/document.xml']=encode(decode('word/document.xml').replace('<w:sectPr','<w:sectPr').replace(/(<w:sectPr[^>]*>)/,'$1<w:footerReference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="footerTest" w:type="default"/>'))
  parts['word/_rels/document.xml.rels']=encode(decode('word/_rels/document.xml.rels').replace('</Relationships>','<Relationship Id="footerTest" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footerTest.xml"/></Relationships>'))
  parts['word/footerTest.xml']=encode(`<w:ftr xmlns:w="${W}"><w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt></w:ftr>`)
  parts['[Content_Types].xml']=encode(decode('[Content_Types].xml').replace('</Types>','<Override PartName="/word/footerTest.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'))
  const op={scope:'footerPageNumber',sectionIndices:[0],alignment:'Centered',font:{name:'Times New Roman',size:10.5}}
  const result=unzipSync((await format(zipSync(parts),[op])).bytes),footer=xml(result['word/footerTest.xml'])
  assert.equal(footer.getElementsByTagNameNS(W,'jc')[0].getAttributeNS(W,'val'),'center')
  assert.equal(footer.getElementsByTagNameNS(W,'instrText')[0].textContent,'PAGE')
  assert.equal(footer.getElementsByTagNameNS(W,'sz')[0].getAttributeNS(W,'val'),'21')
  for(const n of Object.keys(parts))if(n!=='word/footerTest.xml')assert.deepEqual(result[n],parts[n])
  parts['word/document.xml']=encode(decode('word/document.xml').replace('<w:body>','<w:body><w:p><w:pPr><w:sectPr><w:footerReference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="footerTest" w:type="default"/></w:sectPr></w:pPr></w:p>'))
  await assert.rejects(format(zipSync(parts),[op]),/共享/)
})

test('thesis sections can hide, restart with Roman or decimal numbers, and continue without changing orientation', async () => {
  const boundary = '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr></w:p>'
  const parts = unzipSync(documentFixture(['封面', '摘要', '正文', '附录'].map(paragraph).join(boundary)))
  const main = 'word/document.xml'
  parts[main] = Buffer.from(Buffer.from(parts[main]).toString().replace('w:w="11906" w:h="16838"', 'w:w="16838" w:h="11906" w:orient="landscape"'))
  const source = zipSync(parts)
  const sections = [{index:0,format:'hidden'}, {index:1,format:'upperRoman',start:1}, {index:2,format:'decimal',start:1}, {index:3,format:'decimal'}]
  const { bytes, affected } = await format(source, [{scope:'sectionPageNumbers',sections}])
  const after = await inspect(bytes)
  assert.equal(affected, 4)
  assert.deepEqual(after.pageNumbers.map(s => [s.format, s.start, s.footers.flatMap(f => f.pageFields).length]),
    [['decimal',null,0], ['upperRoman','1',1], ['decimal','1',1], ['decimal',null,1]])
  assert.equal(after.sections[3].page.orientation, 'landscape')
  assert.deepEqual(after.paragraphs.map(p=>p.text), (await inspect(source)).paragraphs.map(p=>p.text))
  await assert.rejects(format(source,[{scope:'sectionPageNumbers',sections:[{index:8,format:'decimal'}]}]), /不会自动插入分节/)
  const hidden = await format(bytes,[{scope:'sectionPageNumbers',sections:[{index:1,format:'hidden'}]}])
  assert.equal((await inspect(hidden.bytes)).pageNumbers[2].footers[0].pageFields.length, 1)
})

test('changing one section isolates the inherited footer and rejects a mixed PAGE paragraph', async () => {
  const ref = '<w:footerReference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="footerTest" w:type="default"/>'
  const parts = unzipSync(documentFixture(paragraph('封面') + `<w:p><w:pPr><w:sectPr>${ref}</w:sectPr></w:pPr></w:p>` + paragraph('正文')))
  const footer = 'word/footerTest.xml'
  const rels = 'word/_rels/document.xml.rels'
  const types = '[Content_Types].xml'
  parts[rels] = Buffer.from(Buffer.from(parts[rels]).toString().replace('</Relationships>','<Relationship Id="footerTest" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footerTest.xml"/></Relationships>'))
  parts[types] = Buffer.from(Buffer.from(parts[types]).toString().replace('</Types>','<Override PartName="/word/footerTest.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>'))
  const page = '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>'
  const text = '<w:r><w:t>保留页脚文字</w:t></w:r>'
  parts[footer] = Buffer.from(`<w:ftr xmlns:w="${W}"><w:p>${text}</w:p><w:p>${page}</w:p></w:ftr>`)
  const op = {scope:'sectionPageNumbers',sections:[{index:0,format:'hidden'}]}
  const {bytes} = await format(zipSync(parts),[op])
  const after = await inspect(bytes)
  assert.deepEqual(after.pageNumbers.map(section=>section.footers[0].pageFields.length),[0,1])
  assert.equal(after.pageNumbers[1].footers[0].path,footer)
  const saved = unzipSync(bytes)
  assert.deepEqual(saved[footer],new Uint8Array(parts[footer]))
  assert.match(Buffer.from(saved[after.pageNumbers[0].footers[0].path]).toString(),/保留页脚文字/)
  const centered=await format(zipSync(parts),[{scope:'sectionPageNumbers',sections:[{index:1,format:'decimal',start:1,alignment:'center'}]}])
  const centeredRead=await inspect(centered.bytes)
  assert.equal(centeredRead.pageNumbers[0].footers[0].path,footer)
  assert.equal(centeredRead.pageNumbers[0].footers[0].pageFields[0].alignment,null)
  assert.equal(centeredRead.pageNumbers[1].footers[0].pageFields[0].alignment,'center')
  const centeredParts=unzipSync(centered.bytes)
  assert.deepEqual(centeredParts[footer],new Uint8Array(parts[footer]))
  assert.match(Buffer.from(centeredParts[centeredRead.pageNumbers[1].footers[0].path]).toString(),/保留页脚文字/)
  parts[footer] = Buffer.from(`<w:ftr xmlns:w="${W}"><w:sdt><w:sdtPr/><w:sdtContent><w:p>${text}</w:p><w:p>${page}</w:p></w:sdtContent></w:sdt></w:ftr>`)
  const nested = await format(zipSync(parts), [op])
  const nestedData = await inspect(nested.bytes)
  assert.deepEqual(nestedData.pageNumbers.map(s=>s.footers[0].pageFields.length),[0,1])
  const nestedParts = unzipSync(nested.bytes)
  const hiddenStory = Buffer.from(nestedParts[nestedData.pageNumbers[0].footers[0].path]).toString()
  assert.match(hiddenStory,/<w:sdtContent>.*保留页脚文字/su)
  assert.deepEqual(nestedParts[footer],new Uint8Array(parts[footer]))
  const nestedCentered = await format(zipSync(parts), [{scope:'sectionPageNumbers',sections:[{index:1,format:'lowerRoman',start:1,alignment:'center'}]}])
  const nestedPages = (await inspect(nestedCentered.bytes)).pageNumbers
  assert.equal(nestedPages[0].footers[0].pageFields[0].alignment,null)
  assert.equal(nestedPages[1].footers[0].pageFields[0].alignment,'center')
  const floating = `<w:ftr xmlns:w="${W}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:v="urn:schemas-microsoft-com:vml"><w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${page}</w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape style="mso-position-horizontal:center;mso-position-horizontal-relative:margin"><v:textbox><w:txbxContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${page}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p></w:ftr>`
  parts[footer] = Buffer.from(floating)
  const floated=await format(zipSync(parts), [{scope:'sectionPageNumbers',sections:[{index:1,format:'lowerRoman',start:1,alignment:'center'}]}])
  assert.deepEqual(unzipSync(floated.bytes)[footer],new Uint8Array(parts[footer]))
  assert.equal((await inspect(floated.bytes)).pageNumbers[1].format,'lowerRoman')
  await assert.rejects(format(zipSync(parts),[op]), /浮动文本框/)
  const unset = floating.replaceAll('<w:pPr><w:jc w:val="center"/></w:pPr>', '')
    .replaceAll(page, '<w:r><w:t>— </w:t></w:r>'+page+'<w:r><w:t> —</w:t></w:r>')
  parts[footer]=Buffer.from(unset)
  const standalone = {scope:'footerPageNumber',sectionIndices:[0,1],alignment:'Centered'}
  const adjusted = await format(zipSync(parts),[standalone])
  const updated = (await inspect(adjusted.bytes)).pageNumbers[1].footers[0].pageFields
  assert.deepEqual(updated.map(field=>field.alignment),['center','center'])
  const repeated = await format(adjusted.bytes,[standalone])
  assert.deepEqual(unzipSync(repeated.bytes)[footer],unzipSync(adjusted.bytes)[footer])
  const footerXml = xml(unzipSync(adjusted.bytes)[footer])
  assert.deepEqual([...footerXml.getElementsByTagNameNS(W,'t')].map(node=>node.textContent),['— ','1',' —','— ','1',' —'])
  parts[footer]=Buffer.from(unset.replace('>center</wp:align>','>right</wp:align>'))
  await assert.rejects(format(zipSync(parts),[standalone]),/浮动文本框|复杂页脚/)
  parts[footer]=Buffer.from(unset.replace('— ','保留文字 '))
  await assert.rejects(format(zipSync(parts),[standalone]),/浮动文本框|复杂页脚/)
  parts[footer]=Buffer.from(floating.replace('>center</wp:align>','>right</wp:align>'))
  await assert.rejects(format(zipSync(parts),[{scope:'sectionPageNumbers',sections:[{index:1,format:'decimal',alignment:'center'}]}]),/浮动文本框/)
  parts[footer] = Buffer.from(`<w:ftr xmlns:w="${W}"><w:p>${text}${page}</w:p></w:ftr>`)
  await assert.rejects(format(zipSync(parts),[op]), /混排/)
  parts[footer] = Buffer.from(`<w:ftr xmlns:w="${W}"><w:p><w:r><w:t>2026</w:t></w:r>${page}</w:p></w:ftr>`)
  await assert.rejects(format(zipSync(parts),[op]), /混排/)
})
