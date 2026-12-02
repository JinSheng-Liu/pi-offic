import { zipSync } from 'fflate'
import { documentFixture } from './docx-fixture.mjs'
import { unpack, W } from '../../server/document/package.mjs'
import { openWordParts } from '../../server/document/word-parts.mjs'

export function noteFixture({ complex = false, second = false } = {}) {
  const extraReference=second?'<w:r><w:footnoteReference w:id="7"/></w:r>':''
  const parts=unpack(documentFixture(`<w:p><w:r><w:t>正文</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r>${extraReference}</w:p>`))
  const manifest=openWordParts(parts)
  for(const kind of ['footnote','endnote']) {
    const path=`word/${kind}s.xml`
    manifest.register(path,`${kind}s`)
    const field=complex&&kind==='footnote'?'<w:fldSimple w:instr="DATE"><w:r><w:t>cached</w:t></w:r></w:fldSimple>':''
    const extra=second&&kind==='footnote'?'<w:footnote w:id="7"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>adjacent note</w:t></w:r></w:p></w:footnote>':''
    parts[path]=Buffer.from(`<w:${kind}s xmlns:w="${W}"><w:${kind} w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}><w:${kind} w:id="1"><w:p><w:pPr><w:spacing w:after="100"/></w:pPr><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Ref/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>${kind} content</w:t></w:r>${field}</w:p></w:${kind}>${extra}</w:${kind}s>`)
  }
  manifest.save()
  return zipSync(parts)
}
