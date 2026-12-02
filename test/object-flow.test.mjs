import test from 'node:test'
import assert from 'node:assert/strict'
import {paragraphDocument,withInlinePicture} from './helpers/docx-fixture.mjs'
import {zipSync,unzipSync} from 'fflate'
import {format,inspect} from '../server/engine.mjs'
import {xml,W,A} from '../server/document/package.mjs'
import {XMLSerializer} from '@xmldom/xmldom'
import {fitCaptionedFigures,WP} from '../server/document/objects/object-flow.mjs'
import {findMixedTocTitles} from '../server/document/directory/toc-layout.mjs'
import { floatingPictureFixture, pictureName } from './helpers/floating-picture-fixture.mjs'
import { canonical } from '../server/document/package.mjs'
import { auditPlan } from '../server/document/tasks/plan-audit.mjs'
import { auditStructures, pictureResizeTargets } from '../server/document/tasks/structural-audit.mjs'

async function fixture(mismatch=false) {
  const parts=unzipSync(paragraphDocument(['保留正文']))
  const box=text=>`<w:txbxContent><w:p><w:pPr/><w:r><w:t>${text}</w:t></w:r></w:p><w:p><w:pPr/></w:p></w:txbxContent>`
  const shape=`<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" Requires="wps"><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:wrapNone/>${box('表1 结果')}</wp:anchor></w:drawing></mc:Choice><mc:Fallback>${box(mismatch?'不同题注':'表1 结果')}</mc:Fallback></mc:AlternateContent>`
  parts['word/document.xml']=new TextEncoder().encode(new TextDecoder().decode(parts['word/document.xml']).replace('<w:body>',`<w:body><w:p><w:r>${shape}</w:r></w:p><w:tbl><w:tblPr/><w:tblGrid/><w:tr><w:tc><w:p><w:r><w:t>值</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`))
  return zipSync(parts)
}
test('floating caption moves into flow once, preserving other content and rejecting divergent fallback',async()=>{
  const source=await fixture()
  const result=await format(source,[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}])
  const data=await inspect(result.bytes)
  assert.equal(data.layoutRisks.floatingCount,0)
  assert.equal(data.paragraphs.filter(p=>p.text==='表1 结果').length,1)
  assert.ok(data.paragraphs.some(p=>p.text==='保留正文'))
  assert.equal(data.tables.length,1)
  assert.equal(data.paragraphs.length,(await inspect(source)).paragraphs.length+1)
  await assert.rejects(format(await fixture(true),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}]),/兼容分支/)
  const parts=unzipSync(source)
  parts['word/document.xml']=new TextEncoder().encode(new TextDecoder().decode(parts['word/document.xml']).replaceAll('<w:p><w:pPr/></w:p></w:txbxContent>','<w:p><w:r><w:t>表0 历史题注</w:t></w:r></w:p></w:txbxContent>'))
  await assert.rejects(format(zipSync(parts),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}]),/累积题注/)
})
test('floating picture becomes inline without changing media, extent or surrounding text',async()=>{
  const parts=unzipSync(withInlinePicture()),doc=xml(parts['word/document.xml'])
  const run=doc.getElementsByTagNameNS(W,'r')[0],text=doc.createElementNS(W,'w:t');text.textContent='校名';run.insertBefore(text,run.firstChild)
  const inline=doc.getElementsByTagNameNS(WP,'inline')[0],anchor=doc.createElementNS(WP,'wp:anchor')
  for(const child of Array.from(inline.childNodes))anchor.appendChild(child.cloneNode(true))
  inline.parentNode.replaceChild(anchor,inline)
  parts['word/document.xml']=new TextEncoder().encode(new XMLSerializer().serializeToString(doc))
  const out=await format(zipSync(parts),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'inlinePicture'}])
  const saved=unzipSync(out.bytes),after=xml(saved['word/document.xml'])
  assert.equal(after.getElementsByTagNameNS(WP,'anchor').length,0)
  assert.equal(after.getElementsByTagNameNS(WP,'inline').length,1)
  assert.equal(after.getElementsByTagNameNS(W,'t')[0].textContent,'校名')
  assert.equal(after.getElementsByTagNameNS(WP,'extent')[0].getAttribute('cx'),doc.getElementsByTagNameNS(WP,'extent')[0].getAttribute('cx'))
  assert.equal(after.getElementsByTagNameNS(A,'blip').length,1)
  for(const name of Object.keys(parts).filter(n=>n!=='word/document.xml'))assert.deepEqual(saved[name],parts[name])
})

test('table caption anchored in explanatory text moves before adjacent table without moving body text',async()=>{
  const parts=unzipSync(await fixture())
  const source=new TextDecoder().decode(parts['word/document.xml']).replace('</mc:AlternateContent></w:r></w:p>','</mc:AlternateContent></w:r><w:r><w:t>说明正文，如表1所示。</w:t></w:r></w:p>')
  parts['word/document.xml']=new TextEncoder().encode(source)
  const result=await format(zipSync(parts),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}])
  const doc=xml(unzipSync(result.bytes)['word/document.xml'])
  const blocks=Array.from(doc.getElementsByTagNameNS(W,'body')[0].childNodes).filter(n=>n.nodeType===1)
  assert.equal(blocks[0].textContent,'说明正文，如表1所示。')
  assert.equal(blocks[1].textContent,'表1 结果')
  assert.equal(blocks[2].localName,'tbl')
  parts['word/document.xml']=new TextEncoder().encode(source.replace('<w:tbl>','<w:p><w:pPr/></w:p><w:tbl>'))
  const spaced=await format(zipSync(parts),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}])
  const spacedDoc=xml(unzipSync(spaced.bytes)['word/document.xml'])
  const table=spacedDoc.getElementsByTagNameNS(W,'tbl')[0]
  assert.equal(table.previousSibling.textContent,'表1 结果')
  assert.equal(table.previousSibling.previousSibling.textContent,'')
  parts['word/document.xml']=new TextEncoder().encode(source.replace('<w:tbl>','<w:p><w:r><w:br w:type="page"/></w:r></w:p><w:tbl>'))
  await assert.rejects(format(zipSync(parts),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}]),/宿主|相邻/)
  parts['word/document.xml']=new TextEncoder().encode(source.replace('<w:tbl>','<w:p><w:r><w:t>无关正文</w:t></w:r></w:p><w:tbl>'))
  await assert.rejects(format(zipSync(parts),[{scope:'floatingObjects',objectIndices:[0],objectLayout:'captionInFlow'}]),/宿主|相邻/)
})
test('TOC title separation preserves field instructions and page tabs preserve text',async()=>{
  const parts=unzipSync(paragraphDocument(['正文']))
  parts['word/document.xml']=new TextEncoder().encode(new TextDecoder().decode(parts['word/document.xml']).replace('<w:body>','<w:body><w:sdt><w:sdtPr/><w:sdtContent><w:p><w:pPr/><w:r><w:t>目录</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>TOC \\o "1-3"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p><w:p><w:r><w:t>第一章</w:t><w:tab/><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>'))
  const source=zipSync(parts),out=await format(source,[{scope:'tocTitle',indices:[0]}])
  assert.deepEqual(findMixedTocTitles(xml(unzipSync(source)['word/document.xml'])),[0])
  assert.deepEqual(findMixedTocTitles(xml(unzipSync(out.bytes)['word/document.xml'])),[])
  const doc=xml(unzipSync(out.bytes)['word/document.xml'])
  const first=Array.from(doc.getElementsByTagNameNS(W,'body')[0].childNodes).find(n=>n.nodeType===1)
  assert.equal(first.localName,'p')
  assert.equal(first.getElementsByTagNameNS(W,'t')[0].textContent,'目录')
  assert.equal(doc.getElementsByTagNameNS(W,'instrText')[0].textContent,'TOC \\o "1-3"')
  assert.equal(doc.getElementsByTagNameNS(W,'fldChar').length,3)
  const data=await inspect(out.bytes),entry=data.paragraphs.find(p=>p.text==='第一章\t1')
  const tabs=await format(out.bytes,[{scope:'indices',indices:[entry.index],paragraph:{tocPageTabPosition:400}}])
  const after=await inspect(tabs.bytes)
  assert.deepEqual(after.paragraphs.map(p=>p.text),data.paragraphs.map(p=>p.text))
  assert.deepEqual(after.paragraphs[entry.index].tabStops.direct,[{positionTwips:8000,alignment:'right',leader:'dot'}])
  await assert.rejects(format(out.bytes,[{scope:'tocTitle',indices:[0]}]),/内容控件/)
})

test('right square wrap changes only the named floating picture, and readback detects the wrong target', async () => {
  const source = floatingPictureFixture()
  const op = {scope:'floatingObjects',objectIndices:[0],objectLayout:'rightSquare',expectedName:pictureName}
  const audit = bytes => auditPlan(bytes,[{label:'定点图片环绕',operations:[op]}])
  const {bytes,validation} = await format(source,[op])
  assert.deepEqual(validation.verifiedTargets,['object:0.positionH','object:0.wrap'])
  const before = unzipSync(source), after = unzipSync(bytes)
  const original = xml(before['word/document.xml']), saved = xml(after['word/document.xml'])
  const [target,neighbor] = saved.getElementsByTagNameNS(WP,'anchor')
  const [oldTarget,oldNeighbor] = original.getElementsByTagNameNS(WP,'anchor')
  const h = target.getElementsByTagNameNS(WP,'positionH')[0]
  assert.equal(h.getAttribute('relativeFrom'),'column')
  assert.equal(h.textContent,'right')
  const wrap = target.getElementsByTagNameNS(WP,'wrapSquare')[0]
  assert.equal(wrap.getAttribute('wrapText'),'bothSides')
  assert.equal(canonical(neighbor),canonical(oldNeighbor))
  assert.equal((await audit(source)).planTargetsVerified,false)
  assert.equal((await audit(bytes)).planTargetsVerified,true)
  target.replaceChild(oldTarget.getElementsByTagNameNS(WP,'positionH')[0].cloneNode(true),h)
  target.replaceChild(oldTarget.getElementsByTagNameNS(WP,'wrapNone')[0].cloneNode(true),wrap)
  assert.equal(canonical(saved.documentElement),canonical(original.documentElement))
  for (const name of Object.keys(before).filter(name=>name!=='word/document.xml')) assert.deepEqual(after[name],before[name])
  await assert.rejects(format(source,[{...op,objectIndices:[1]}]),/名称|目标/u)
  assert.deepEqual((await format(bytes,[op])).bytes,bytes)
})

test('ambiguous, locked or oversize floating pictures remain untouched', async () => {
  const op = {scope:'floatingObjects',objectIndices:[0],objectLayout:'rightSquare',expectedName:pictureName}
  const parts = unzipSync(floatingPictureFixture())
  const source = Buffer.from(parts['word/document.xml']).toString('utf8')
  for (const [mutate, reason] of [
    [s=>s.replace('name="对照示意图"',`name="${pictureName}"`), /名称.*不唯一/u],
    [s=>s.replace('locked="0"','locked="1"'), /复杂定位/u],
    [s=>s.replace('cx="1371600"','cx="6500000"'), /版心|宽度/u],
    [s=>s.replace('<wp:wrapNone/>','<wp:wrapTopAndBottom/>'), /复杂定位/u],
  ]) {
    const bytes = zipSync({...parts,'word/document.xml':Buffer.from(mutate(source))})
    await assert.rejects(format(bytes,[op]),reason)
  }
})

test('fit a verified top-bottom figure without changing the neighbouring picture or media', () => {
  const parts = unzipSync(floatingPictureFixture())
  const main = 'word/document.xml'
  parts[main] = Buffer.from(Buffer.from(parts[main]).toString('utf8')
    .replaceAll('<wp:wrapNone/>','<wp:wrapTopAndBottom/>')
    .replace('relativeHeight="2" behindDoc="0" locked="0"','relativeHeight="2" behindDoc="0" locked="1"'))
  const source = zipSync(parts)
  const maxHeightEmu = 1234440
  const result = fitCaptionedFigures(source, [{id:1,maxHeightEmu},{id:2,maxHeightEmu}])
  assert.deepEqual(result.ids,[1])
  const saved = unzipSync(result.bytes)
  const anchors = bytes => xml(bytes).getElementsByTagNameNS(WP,'anchor')
  assert.equal(anchors(saved[main])[0].getElementsByTagNameNS(WP,'extent')[0].getAttribute('cy'),String(maxHeightEmu))
  assert.equal(canonical(anchors(saved[main])[1]),canonical(anchors(parts[main])[1]))
  for (const name of Object.keys(parts).filter(name => name !== main)) assert.deepEqual(saved[name],parts[name])
  assert.deepEqual(fitCaptionedFigures(source,[{id:1,maxHeightEmu:1}]).bytes,source)
})

test('resize a named right-wrapped picture by width without changing anything but its two extents', async () => {
  const parts=unzipSync(floatingPictureFixture())
  parts['word/document.xml']=Buffer.from(Buffer.from(parts['word/document.xml']).toString('utf8').replaceAll('cy="1371600"','cy="685800"'))
  const placement={scope:'floatingObjects',objectIndices:[0],objectLayout:'rightSquare',expectedName:pictureName}
  const {bytes:baseline}=await format(zipSync(parts),[placement])
  const resize={...placement,objectLayout:'resizeToWidth',widthEmu:2160000}
  const {bytes,affected}=await format(baseline,[resize])
  assert.equal(affected,1)
  const targets=await pictureResizeTargets(()=>baseline,`请将图片“${pictureName}”的宽度调整为6厘米，高度等比变化。`)
  assert.equal(targets.length,1)
  assert.equal((await auditStructures(bytes,targets))[0].passed,true)
  const distorted=unzipSync(bytes)
  distorted['word/document.xml']=Buffer.from(Buffer.from(distorted['word/document.xml']).toString('utf8').replaceAll('cy="1080000"','cy="1150000"'))
  assert.equal((await auditStructures(zipSync(distorted),targets))[0].passed,false)
  const inconsistent=unzipSync(baseline)
  inconsistent['word/document.xml']=Buffer.from(Buffer.from(inconsistent['word/document.xml']).toString('utf8').replace('cy="685800"','cy="685801"'))
  await assert.rejects(format(zipSync(inconsistent),[resize]),/尺寸记录不一致/u)
  const before=unzipSync(baseline), after=unzipSync(bytes)
  const saved=xml(after['word/document.xml']), anchor=saved.getElementsByTagNameNS(WP,'anchor')[0]
  for (const node of [anchor.getElementsByTagNameNS(WP,'extent')[0],anchor.getElementsByTagNameNS(A,'ext')[0]]) {
    assert.deepEqual(['cx','cy'].map(key=>node.getAttribute(key)),['2160000','1080000'])
    node.setAttribute('cx','1371600');node.setAttribute('cy','685800')
  }
  assert.equal(canonical(saved.documentElement),canonical(xml(before['word/document.xml']).documentElement))
  for (const name of Object.keys(before).filter(name=>name!=='word/document.xml'))assert.deepEqual(after[name],before[name])
  assert.deepEqual((await format(bytes,[resize])).bytes,bytes)
  await assert.rejects(format(baseline,[{...resize,widthEmu:7000000}]),/版心|宽度/u)
  await assert.rejects(format(zipSync(parts),[resize]),/右侧|环绕/u)
})

test('top and bottom wrap changes only the selected wrap node and keeps vertical clearance', async () => {
  const place={scope:'floatingObjects',objectIndices:[0],objectLayout:'rightSquare',expectedName:pictureName}
  const {bytes:placed}=await format(floatingPictureFixture(),[place])
  const parts=unzipSync(placed)
  parts['word/document.xml']=Buffer.from(Buffer.from(parts['word/document.xml']).toString('utf8')
    .replace('<wp:wrapSquare ', '<wp:wrapSquare distT="127000" distB="63500" '))
  const baseline=zipSync(parts), op={...place,objectLayout:'topBottom'}
  const {bytes,validation}=await format(baseline,[op])
  assert.deepEqual(validation.verifiedTargets,['object:0.wrap'])
  const saved=xml(unzipSync(bytes)['word/document.xml']), original=xml(parts['word/document.xml'])
  const anchor=saved.getElementsByTagNameNS(WP,'anchor')[0], wrap=anchor.getElementsByTagNameNS(WP,'wrapTopAndBottom')[0]
  assert.deepEqual([...Array.from(wrap.attributes)].map(a=>a.localName).filter(name=>name!=='wp').sort(),['distB','distT'])
  assert.deepEqual(['distT','distB'].map(key=>wrap.getAttribute(key)),['127000','63500'])
  const audit=bytes=>auditPlan(bytes,[{label:'只改上下型环绕',operations:[op]}])
  assert.equal((await audit(baseline)).planTargetsVerified,false)
  assert.equal((await audit(bytes)).planTargetsVerified,true)
  anchor.replaceChild(original.getElementsByTagNameNS(WP,'wrapSquare')[0].cloneNode(true),wrap)
  assert.equal(canonical(saved.documentElement),canonical(original.documentElement))
  for(const name of Object.keys(parts).filter(name=>name!=='word/document.xml'))assert.deepEqual(unzipSync(bytes)[name],parts[name])
  assert.equal((await format(bytes,[op])).hasChanges,false)
  await assert.rejects(format(baseline,[{...op,objectIndices:[1]}]),/名称/u)
})
