import assert from 'node:assert/strict'
import test from 'node:test'
import {zipSync} from 'fflate'
import {floatingPictureFixture,pictureName} from './helpers/floating-picture-fixture.mjs'
import {sampleTemplateApplication} from '../server/document/templates/sample-template.mjs'
import {normalizeTemplatePagination} from '../server/document/templates/template-pagination-flow.mjs'
import {splitPictureCaptions} from '../server/document/objects/picture-caption-flow.mjs'
import {unpack,xml,W,digest} from '../server/document/package.mjs'
import {paragraphNodes,readOoxmlDocument} from '../server/document/ooxml-reader.mjs'
import {encodeXml} from '../server/document/word-parts.mjs'
import {WP} from '../server/document/objects/object-flow.mjs'
import {richParagraph,withInlinePicture} from './helpers/docx-fixture.mjs'

function standaloneFigure(caption='图 1-1：内嵌示例') {
  const main = 'word/document.xml'
  const parts = unpack(withInlinePicture('',richParagraph(caption)))
  const doc = xml(parts[main])
  const [picture] = paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0])
  const children = [...picture.childNodes].filter(n => n.nodeType === 1)
  for (const node of children) if (node.localName === 'r' && !node.getElementsByTagNameNS(WP,'inline').length) node.parentNode.removeChild(node)
  const properties = picture.getElementsByTagNameNS(W,'pPr')[0] ??
    picture.insertBefore(doc.createElementNS(W,'w:pPr'),picture.firstChild)
  const spacing = doc.createElementNS(W,'w:spacing')
  spacing.setAttributeNS(W,'w:line','260')
  spacing.setAttributeNS(W,'w:lineRule','exact')
  properties.appendChild(spacing)
  parts[main] = encodeXml(doc)
  return zipSync(parts)
}

test('sample layout gives a fixed-line inline picture space and keeps its caption next', () => {
  const main = 'word/document.xml'
  const source = standaloneFigure()
  const parts = unpack(source)
  const result = normalizeTemplatePagination(source,0)
  assert.equal(result.affected,1)
  const saved = unpack(result.bytes)
  const [changed,caption] = paragraphNodes(xml(saved[main]).getElementsByTagNameNS(W,'body')[0])
  assert.equal(changed.getElementsByTagNameNS(W,'spacing')[0].getAttributeNS(W,'lineRule'),'atLeast')
  assert.equal(changed.getElementsByTagNameNS(W,'keepNext').length,1)
  assert.equal(caption.getElementsByTagNameNS(W,'t')[0].textContent,'图 1-1：内嵌示例')
  for (const key of Object.keys(parts)) if (key !== main) assert.equal(digest(saved[key]),digest(parts[key]))
  assert.equal(normalizeTemplatePagination(result.bytes,0).bytes,result.bytes)
  assert.equal(normalizeTemplatePagination(source,0,undefined,{preservePictureLayout:true}).bytes,source)
})

test('a general document template can keep an inline figure with its English caption', async t => {
  const {mkdtemp,rm}=await import('node:fs/promises')
  const {join}=await import('node:path')
  const {tmpdir}=await import('node:os')
  const {DocumentStore}=await import('../server/store.mjs')
  const {applyLayoutTemplate}=await import('../server/document/templates/layout-template.mjs')
  const folder=await mkdtemp(join(tmpdir(),'template-inline-figure-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const store=new DocumentStore(folder)
  for (const makeDocument of [standaloneFigure,mixedInlineFigure]) {
    const {id}=await store.create('report.docx',makeDocument('Figure 1: Structure'))
    const application=sampleTemplateApplication({name:'报告样板',omitted:0,
      rules:{figureCaption:{font:{size:10}}}},'按样板排版')
    const result=await applyLayoutTemplate({store,id,revision:1,args:{},application,persist:async()=>{}})
    const bytes=await store.bytes(id,result.revision)
    const [picture]=paragraphNodes(xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W,'body')[0])
    assert.equal(picture.getElementsByTagNameNS(W,'spacing')[0].getAttributeNS(W,'lineRule'),'atLeast')
    assert.equal(readOoxmlDocument(bytes).paragraphs[1].font.size,10)
  }
})

function fixture(change=()=>{}) {
  const parts=unpack(floatingPictureFixture()),doc=xml(parts['word/document.xml'])
  const p=paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0])[0]
  for(const r of [...p.childNodes])if(r.nodeType===1&&r.localName==='r'&&!r.getElementsByTagNameNS(W,'drawing').length)p.removeChild(r)
  const start=doc.createElementNS(W,'w:bookmarkStart');start.setAttributeNS(W,'w:id','42');start.setAttributeNS(W,'w:name','Caption42')
  p.insertBefore(start,p.firstChild)
  const run=doc.createElementNS(W,'w:r'),text=doc.createElementNS(W,'w:t')
  text.appendChild(doc.createTextNode('图 1-1：测试架构'));run.appendChild(text);p.appendChild(run)
  const end=doc.createElementNS(W,'w:bookmarkEnd');end.setAttributeNS(W,'w:id','42');p.appendChild(end)
  change(doc,p)
  parts['word/document.xml']=encodeXml(doc)
  return zipSync(parts)
}
const target={index:0,title:pictureName}

test('picture caption split preserves text, bookmarks, media and provides new indices',()=>{
  const source=fixture(),result=splitPictureCaptions(source,[target])
  const a=unpack(source),b=unpack(result.bytes),doc=xml(b['word/document.xml'])
  const p=paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0])
  assert.equal(p[0].getElementsByTagNameNS(WP,'inline').length,1)
  assert.equal(p[0].getElementsByTagNameNS(W,'t').length,0)
  assert.equal(p[1].getElementsByTagNameNS(W,'bookmarkStart')[0].getAttributeNS(W,'name'),'Caption42')
  assert.equal(p[1].getElementsByTagNameNS(W,'t')[0].textContent,'图 1-1：测试架构')
  assert.deepEqual(result.pictures,[{oldIndex:0,index:0,captionIndex:1}])
  assert.deepEqual(result.paragraphMap,result.paragraphMap.map((_,i)=>i+1))
  assert.deepEqual(Object.keys(a).sort(),Object.keys(b).sort())
  for(const key of Object.keys(a))if(key!=='word/document.xml')assert.equal(digest(a[key]),digest(b[key]))
})

test('picture caption split rejects stale names, duplicates, body text and page boundaries',()=>{
  const source=fixture()
  assert.throws(()=>splitPictureCaptions(source,[{...target,title:'wrong'}]),/不能安全拆分/u)
  assert.throws(()=>splitPictureCaptions(source,[target,target]),/不能安全拆分/u)
  assert.throws(()=>splitPictureCaptions(floatingPictureFixture(),[target]),/不能安全拆分/u)
  const boundary=fixture((doc,p)=>{const br=doc.createElementNS(W,'w:br');br.setAttributeNS(W,'w:type','page');p.lastChild.previousSibling.appendChild(br)})
  assert.throws(()=>splitPictureCaptions(boundary,[target]),/不能安全拆分/u)
  assert.throws(()=>splitPictureCaptions(source,[target],AbortSignal.abort()),{name:'AbortError'})
})

test('picture caption split maps multiple unsorted targets without changing captions',()=>{
  const source=fixture((doc,p)=>{
    const copy=p.cloneNode(true)
    copy.getElementsByTagNameNS(WP,'docPr')[0].setAttribute('name','第二目标')
    copy.getElementsByTagNameNS(WP,'docPr')[0].setAttribute('id','99')
    copy.getElementsByTagNameNS(W,'bookmarkStart')[0].setAttributeNS(W,'w:id','99')
    copy.getElementsByTagNameNS(W,'bookmarkStart')[0].setAttributeNS(W,'w:name','Caption99')
    copy.getElementsByTagNameNS(W,'bookmarkEnd')[0].setAttributeNS(W,'w:id','99')
    copy.getElementsByTagNameNS(W,'t')[0].textContent='图 1-2：第二架构'
    p.parentNode.insertBefore(copy,p.nextSibling)
  })
  const result=splitPictureCaptions(source,[{index:1,title:'第二目标'},target])
  assert.deepEqual(result.pictures,[{oldIndex:0,index:0,captionIndex:1},{oldIndex:1,index:2,captionIndex:3}])
  assert.deepEqual(result.paragraphMap.slice(0,3),[1,3,4])
  const p=paragraphNodes(xml(unpack(result.bytes)['word/document.xml']).getElementsByTagNameNS(W,'body')[0])
  assert.equal(p[1].getElementsByTagNameNS(W,'t')[0].textContent,'图 1-1：测试架构')
  assert.equal(p[3].getElementsByTagNameNS(W,'t')[0].textContent,'图 1-2：第二架构')
  const duplicate=fixture((doc)=>doc.getElementsByTagNameNS(WP,'docPr')[1].setAttribute('name',pictureName))
  assert.throws(()=>splitPictureCaptions(duplicate,[target]),/不能安全拆分/u)
})


function mixedInlineFigure(text) {
  const main = 'word/document.xml'
  const parts = unpack(standaloneFigure(text))
  const doc = xml(parts[main])
  const [picture,caption] = paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0])
  const mark = doc.createElementNS(W,'w:bookmarkStart')
  mark.setAttributeNS(W,'w:id','78'); mark.setAttributeNS(W,'w:name','InlineCaption')
  picture.appendChild(mark)
  picture.appendChild(caption.getElementsByTagNameNS(W,'r')[0])
  const end = doc.createElementNS(W,'w:bookmarkEnd')
  end.setAttributeNS(W,'w:id','78'); picture.appendChild(end)
  caption.parentNode.removeChild(caption)
  parts[main] = encodeXml(doc)
  return zipSync(parts)
}

test('sample layout separates an existing inline image from a caption in the same paragraph', () => {
  const main = 'word/document.xml'
  const source = mixedInlineFigure()
  const parts = unpack(source)
  const result = normalizeTemplatePagination(source,0,undefined,{inlineOnly:true,pictureLineTwips:500})
  assert.equal(result.affected,1)
  const saved = unpack(result.bytes)
  const [image,label] = paragraphNodes(xml(saved[main]).getElementsByTagNameNS(W,'body')[0])
  assert.equal(image.getElementsByTagNameNS(WP,'inline').length,1)
  assert.equal(image.getElementsByTagNameNS(W,'t').length,0)
  assert.equal(image.getElementsByTagNameNS(W,'keepNext').length,1)
  assert.equal(label.getElementsByTagNameNS(W,'bookmarkStart')[0].getAttributeNS(W,'name'),'InlineCaption')
  assert.equal(label.getElementsByTagNameNS(W,'t')[0].textContent,'图 1-1：内嵌示例')
  for(const key of Object.keys(parts)) if(key!==main) assert.equal(digest(saved[key]),digest(parts[key]))
  assert.equal(normalizeTemplatePagination(result.bytes,0,undefined,{inlineOnly:true}).affected,0)
})

test('sample layout keeps an adjacent floating picture with its numbered figure caption', () => {
  const parts = unpack(floatingPictureFixture())
  const main = 'word/document.xml'
  parts[main] = Buffer.from(Buffer.from(parts[main]).toString('utf8')
    .replace('<wp:wrapNone/>','<wp:wrapTopAndBottom/>')
    .replace('图1 目标图题注','图 1-1：目标图题注'))
  const source = zipSync(parts)
  const locked = sampleTemplateApplication({name:'样板',omitted:0,rules:{body:{font:{size:12}}}},
    '按样板排版，图片位置保持原样。')
  assert.equal(normalizeTemplatePagination(source, 0, undefined, locked).bytes, source)
  const result = normalizeTemplatePagination(source, 0)
  assert.equal(result.affected, 1)
  const saved = unpack(result.bytes)
  const doc = xml(saved[main])
  const paragraphs = paragraphNodes(doc.getElementsByTagNameNS(W,'body')[0])
  assert.equal(paragraphs[0].getElementsByTagNameNS(W,'drawing').length, 0)
  assert.equal(paragraphs[1].getElementsByTagNameNS(WP,'inline').length, 1)
  assert.equal(paragraphs[1].getElementsByTagNameNS(W,'keepNext').length, 1)
  assert.equal(paragraphs[2].getElementsByTagNameNS(W,'t')[0].textContent,'图 1-1：目标图题注')
  assert.equal(doc.getElementsByTagNameNS(WP,'anchor').length,1)
  for (const key of Object.keys(parts)) if (key !== main) assert.equal(digest(saved[key]),digest(parts[key]))
  assert.equal(normalizeTemplatePagination(result.bytes, 0).affected, 0)
})
