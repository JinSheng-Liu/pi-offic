import test from 'node:test'
import assert from 'node:assert/strict'
import {createBlankDocument} from '../server/document/blank.mjs'
import {readOoxmlDocument} from '../server/document/ooxml-reader.mjs'
import {zipSync} from 'fflate'
import {unpack,xml,W,canonical,sameDocumentParts} from '../server/document/package.mjs'
test('blank document is A4 after save and reopen',()=>{
  const bytes=createBlankDocument()
  const size=xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W,'pgSz')[0]
  assert.equal(Number(size.getAttributeNS(W,'w')),11906)
  assert.equal(Number(size.getAttributeNS(W,'h')),16838)
  assert.deepEqual(readOoxmlDocument(bytes).paragraphs.map(p => p.text), [''])
})


test('Ignorable prefix order is equivalent but namespace changes remain protected',()=>{
  const parse=text=>xml(new TextEncoder().encode(text)).documentElement
  const before=parse('<root xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a="urn:a" xmlns:b="urn:b" mc:Ignorable="a b"/>')
  const reordered=parse('<root xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a="urn:a" xmlns:b="urn:b" mc:Ignorable="b a"/>')
  const changed=parse('<root xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a="urn:changed" xmlns:b="urn:b" mc:Ignorable="b a"/>')
  assert.equal(canonical(before),canonical(reordered))
  assert.notEqual(canonical(before),canonical(changed))
})

test('ZIP repacking is not a change, but changed XML parts are',()=>{
  const parts=unpack(createBlankDocument())
  const a=zipSync(parts,{mtime:new Date('2020-01-01T00:00:00Z'),level:0})
  const b=zipSync(parts,{mtime:new Date('2022-01-01T00:00:00Z'),level:6})
  assert.notDeepEqual(a,b)
  assert.equal(sameDocumentParts(a,b),true)
  const main=Buffer.from(parts['word/document.xml']).toString('utf8')
  parts['word/document.xml']=Buffer.from(main.replace('11906','11600'))
  assert.equal(sameDocumentParts(a,zipSync(parts)),false)
})
