import { zipSync } from 'fflate'
import { unpack } from '../../server/document/package.mjs'
import { richParagraph, withInlinePicture } from './docx-fixture.mjs'

export const pictureName = '目标示意图'
export const pictureRequest = `将图片“${pictureName}”移到正文右侧，设为四周型环绕。保留题注和其他图片。`

export function floatingPictureFixture() {
  const parts = unpack(withInlinePicture())
  // Valid synthetic checkerboard PNG; the legacy inline fixture is a CRC-invalid pixel.
  parts['word/media/image1.png'] = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAANElEQVR4nGPYd/srGpIKmIOGiFHDMGoQHQ0iTxummlGD6GnQ4EtHowYRNmjwpaNRgwiqAQBDUga95gl/BgAAAABJRU5ErkJggg==', 'base64')
  const source = Buffer.from(parts['word/document.xml']).toString('utf8')
  const inline = /<wp:inline[^>]*>(.*?)<\/wp:inline>/u.exec(source)[1].replaceAll('9525', '1371600')
  const anchor = (name, id) => `<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="0" simplePos="0" relativeHeight="${id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>left</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>${inline.replaceAll('Picture 1', name).replaceAll('id="1"', `id="${id}"`).replace('<wp:docPr', '<wp:wrapNone/><wp:docPr')}</wp:anchor></w:drawing></w:r>`
  const body = 'This synthetic paragraph provides enough words to wrap beside the selected diagram and continue below it. '.repeat(12)
  const target = richParagraph(body.trim()).replace('<w:p>', `<w:p>${anchor(pictureName, 1)}`)
  const blocks = target + richParagraph('图1 目标图题注') + richParagraph('\fSECOND PAGE') +
    `<w:p>${anchor('对照示意图', 2)}</w:p>` + richParagraph('图2 对照图题注')
  parts['word/document.xml'] = Buffer.from(source.replace(/(<w:body>).*?(<w:sectPr>)/u, `$1${blocks}$2`))
  return zipSync(parts)
}
