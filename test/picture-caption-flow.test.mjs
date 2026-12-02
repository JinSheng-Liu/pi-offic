import assert from 'node:assert/strict'
import test from 'node:test'
import {zipSync} from 'fflate'
import {floatingPictureFixture,pictureName} from './helpers/floating-picture-fixture.mjs'
import {splitPictureCaptions} from '../server/document/objects/picture-caption-flow.mjs'
import {unpack,xml,W,digest} from '../server/document/package.mjs'
import {paragraphNodes} from '../server/document/ooxml-reader.mjs'
import {encodeXml} from '../server/document/word-parts.mjs'
import {WP} from '../server/document/objects/object-flow.mjs'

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
