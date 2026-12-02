import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { runDocumentJob } from '../server/document/document-jobs.mjs'
import { inspect } from '../server/document/structure.mjs'
import { canonical, digest, unpack, W, xml } from '../server/document/package.mjs'

// User documents are opt-in and local. No HTTP, model configuration or live workspace.
if (!process.argv[2]) throw Error('用法：node scripts/check-local-thesis-compatibility.mjs <三份清样所在目录>')
const input = resolve(process.argv[2])
const outRoot = resolve('output/user-thesis-test')
await mkdir(outRoot, { recursive:true })
const out = await mkdtemp(join(outRoot, 'compatibility-'))
console.log(`报告目录：${out}`)

const rules = [
  {role:'body',font:{name:'宋体',latinName:'Times New Roman',size:12},paragraph:{alignment:'Justified',firstLineIndent:24,lineSpacingMultiple:1.5,spaceBefore:0,spaceAfter:6}},
  ...[18,14,12].map((size,i)=>({role:`heading${i+1}`,font:{size,bold:true},paragraph:{spaceBefore:12,spaceAfter:6,keepNext:true}})),
  {role:'abstractTitle',font:{size:16,bold:true},paragraph:{alignment:'Centered'}},
  {role:'chineseAbstract',font:{name:'宋体',size:12},paragraph:{lineSpacingMultiple:1.5}},
  {role:'foreignAbstract',font:{latinName:'Times New Roman',size:12},paragraph:{lineSpacingMultiple:1.5}},
  ...['chineseKeywordLabel','foreignKeywordLabel'].map(role=>({role,font:{bold:true}})),
  {role:'caption',font:{size:10.5},paragraph:{alignment:'Centered'}},
  {role:'references',font:{size:10.5},paragraph:{lineSpacingMultiple:1.25}},
  {role:'tableText',font:{size:10.5}},
]
const fixtures = [
  {id:'01',hash:'96f7fae8c880bfe52a686d0fbfba34d0a1be76d6851301f1b5d4b592ed07edc7',body:1,sections:3,links:76,refs:31,total:828},
  {id:'02',hash:'0744e413ec72905d2b37a7b3c16248c64b10dcfac29bdb2e70e12aedf92670d1',body:5,sections:6,links:38,refs:17,total:755},
  {id:'03',hash:'c2c6765d4b1c73831d893d4ec8765af9887373edb75f415ba8b480cab56d6491',body:1,sections:2,links:25,refs:15,total:516,splits:[180,186]},
]
const page = {widthTwips:11906,heightTwips:16838,orientation:'portrait'}
const margins = {left:1701,right:1417,top:1417,bottom:1417}
const visible = (index,format,start)=>({index,format,...(start===undefined?{}:{start}),alignment:'center'})
const hidden = index=>({index,format:'hidden'})
const pagePlans = {
  '01':[visible(1,'decimal',1),visible(2,'decimal')],
  '02':[hidden(0),hidden(1),visible(2,'lowerRoman',1),visible(3,'lowerRoman'),visible(4,'lowerRoman'),visible(5,'decimal',1)],
  '03':[visible(1,'decimal',1)],
}
const nodes = (node,name)=>[...node.getElementsByTagNameNS(W,name)]
const signature = (node,name)=>nodes(node,name).map(n=>canonical(n))
function directoryAnchors(doc) {
  const field=nodes(doc,'instrText').find(n=>/^\s*TOC\s/u.test(n.textContent))
  assert.ok(field,'没有可核验的原生目录域')
  let row=field.parentNode.parentNode, depth=0
  const anchors=[]
  do {
    for(const marker of nodes(row,'fldChar')) {
      const kind=marker.getAttributeNS(W,'fldCharType')
      if(kind==='begin')depth++
      else if(kind==='end')depth--
    }
    anchors.push(...nodes(row,'hyperlink').map(n=>n.getAttributeNS(W,'anchor')))
    row=row.nextSibling
    while(row&&row.nodeType!==1)row=row.nextSibling
  } while(row&&depth>0&&row.namespaceURI===W&&row.localName==='p')
  assert.equal(depth,0,'目录域未闭合')
  return anchors
}
const rows=[]
for (const fixture of fixtures) {
  const {id,body}=fixture
  const source=join(input,`sample-${id}-clean.docx`)
  const began=performance.now()
  try {
    const bytes=await readFile(source)
    assert.equal(digest(bytes),fixture.hash,`${id}：不是锁定的清样，请勿用其他文件替代`)
    const structure={page:{sectionIndices:[body],page,margins},pageNumbers:pagePlans[id],tocLevels:3}
    const manifest=await runDocumentJob('full-freeze',{bytes,rules,revision:1,options:{atomic:true,structure,skipUncertain:true,splitInlineAbstracts:Boolean(fixture.splits)}})
    const {result}=await runDocumentJob('batch',{source:bytes,batch:{kind:'full-format',manifest},revision:1})
    const verification=result.verification
    const [before,after]=await Promise.all([inspect(bytes),inspect(result.bytes)])
    const parts=[bytes,result.bytes].map(unpack)
    const [first,last]=parts.map(p=>xml(p['word/document.xml']))
    assert.ok(verification.preservation.passed)
    assert.equal(verification.total,fixture.total)
    assert.equal(verification.passed,fixture.total)
    assert.equal(verification.coveragePassed,true)
    assert.deepEqual(manifest.splits?.map(s=>s.index).sort((a,b)=>a-b)??[],fixture.splits??[])
    for(const index of fixture.splits??[]) {
      const original=before.paragraphs[index].text
      const end=original.search(/[:：]/u)+1
      const label=original.slice(0,end), content=original.slice(end)
      const found=after.paragraphs.filter((p,i)=>p.text===label&&after.paragraphs[i+1]?.text===content)
      assert.equal(found.length,1)
      assert.equal(found[0].font.size,16)
      assert.equal(found[0].font.bold,true)
      assert.equal(found[0].paragraph.alignment,'Centered')
      const body=after.paragraphs[found[0].index+1]
      assert.equal(body.font.size,12)
      assert.equal(body.lineSpacing.rawValue,360)
    }
    assert.equal(verification.groups.find(g=>g.role==='references').passed,fixture.refs)
    assert.equal(verification.groups.filter(g=>g.role.endsWith('KeywordLabel')).reduce((total,g)=>total+g.passed,0),2)
    assert.equal(after.sections.length,fixture.sections)
    for (const [index,section] of after.sections.entries()) {
      if(index===body) {
        for(const [key,value] of Object.entries(page))assert.equal(section.page[key],value)
        for(const [key,value] of Object.entries(margins))assert.equal(section.margins[key],value)
      } else {
        assert.deepEqual(section.page,before.sections[index].page)
        assert.deepEqual(section.margins,before.sections[index].margins)
      }
    }
    const pageState='addressed'
    assert.equal(manifest.structurePreflight.find(x=>x.role==='page-numbers').state,'pending')
    assert.equal(verification.structures.find(x=>x.role==='page-numbers').state,pageState)
    for (const rule of pagePlans[id]) {
      const actual=after.pageNumbers[rule.index]
      const fields=actual.footers.flatMap(f=>f.pageFields)
      if(rule.format==='hidden')assert.equal(fields.length,0)
      else {
        assert.equal(actual.format,rule.format)
        assert.equal(actual.start,rule.start===undefined?null:String(rule.start))
        assert.ok(fields.length&&fields.every(f=>f.alignment==='center'))
      }
    }
    assert.equal(after.tocs.length,1)
    assert.equal(after.tocs[0].outlineEnd,3)
    const markNames=new Set(nodes(first,'bookmarkStart').map(n=>n.getAttributeNS(W,'name')))
    const finalNames=new Set(nodes(last,'bookmarkStart').map(n=>n.getAttributeNS(W,'name')))
    assert.ok([...markNames].every(name=>finalNames.has(name)))
    const tocLinks=directoryAnchors(last)
    assert.equal(tocLinks.length,fixture.links,`${id}：目录跳转链接数量`)
    assert.ok(tocLinks.every(name=>name&&finalNames.has(name)),`${id}：目录链接缺少目标书签`)
    const title=d=>nodes(d,'p').filter(p=>nodes(p,'t').map(t=>t.textContent).join('').replace(/\s+/gu,'')==='目录').map(canonical)
    assert.deepEqual(title(last),title(first)); assert.equal(title(last).length,1)
    for (const tag of ['drawing','pict','object']) assert.deepEqual(signature(last,tag),signature(first,tag),`${id}：${tag} 保真`)
    for(const [name,part] of Object.entries(parts[0])) {
      if(name.endsWith('/')||['word/document.xml','word/_rels/document.xml.rels','[Content_Types].xml'].includes(name))continue
      assert.ok(parts[1][name] && digest(parts[1][name])===digest(part),`${id}：${name} 改变`)
    }
    assert.equal(digest(await readFile(source)),fixture.hash)
    const output=`sample-${id}-${verification.coveragePassed?'verified':'partial'}.docx`
    await writeFile(join(out,output),result.bytes,{flag:'wx'})
    const row={id,output,sourceHash:fixture.hash,outputHash:digest(result.bytes),ms:Math.round(performance.now()-began),
      total:verification.total,passed:verification.passed,preservation:verification.preservation.passed,structures:verification.structures,
      preflight:manifest.structurePreflight,tocEntries:tocLinks.length,groups:verification.groups.map(({role,total,passed,remaining,blocked})=>({role,total,passed,remaining,blocked})),
      splitIndices:manifest.splits?.map(x=>x.index)??[],
      uncertain:manifest.uncertain.map(({index,reason})=>({index,reason})),visualVerified:false}
    rows.push(row)
    console.log(`${id}: ${row.passed}/${row.total}，目录 ${row.tocEntries} 条，页码 ${pageState}，${row.ms} ms`)
  } catch (error) {
    const at=error.stack?.match(/check-local-thesis-compatibility\.mjs:(\d+):\d+/u)?.[1]
    const counts=[error.actual,error.expected].every(v=>typeof v==='number'||typeof v==='boolean')?`（实际 ${error.actual}，预期 ${error.expected}）`:''
    const message=`${error.message.split('\n')[0]}${counts}${at?` [第 ${at} 行]`:''}`
    rows.push({id,error:message});console.error(`${id}: ${message}`);process.exitCode=1
  }
}
await writeFile(join(out,'compatibility.json'),JSON.stringify({mode:'offline-worker',rules,pagePlans,rows},null,2),'utf8')
await writeFile(join(out,'system-test.json'),JSON.stringify(rows.map(({id,output})=>({id,output})),null,2),'utf8')
