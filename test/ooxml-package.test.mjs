import test from 'node:test'
import assert from 'node:assert/strict'
import {createBlankDocument} from '../server/document/blank.mjs'
import {readOoxmlDocument} from '../server/document/ooxml-reader.mjs'
import {unpack,xml,W,canonical} from '../server/document/package.mjs'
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
