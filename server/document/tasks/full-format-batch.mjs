import {format} from '../format.mjs'
import {inspect} from '../structure.mjs'
import {auditFullFormat,compareFullFormat,fullFormatPackageHash} from './full-format.mjs'
import {auditPlanInspection} from './plan-audit.mjs'
import {computeTocRefresh} from '../structure-operations.mjs'
import {digest,problem,sameDocumentParts,unpack,xml,W} from '../package.mjs'
import {applySectionOperations} from '../sections/ooxml-sections.mjs'
import {formatSectionPageNumbers} from '../sections/section-page-numbers.mjs'
import {splitInlineAbstracts} from '../front-matter/inline-abstracts.mjs'
import {splitSection} from '../sections/section-split.mjs'
import {signatureBlocks} from '../front-matter/front-matter-roles.mjs'
import {paragraphNodes} from '../ooxml-reader.mjs'

const structureLabels={page:'指定分节的页面设置','page-numbers':'分节页码设置',toc:'目录域与链接','split-section':'新增正文分节'}
const signatureLabel = '签署栏同页'

async function keepSignatureBlocksTogether(bytes, signal) {
  const data = await inspect(bytes)
  const blocks = signatureBlocks(data.paragraphs)
  if (!blocks.length) throw problem('没有找到边界明确的签署栏', 422)
  const body = xml(unpack(bytes)['word/document.xml']).getElementsByTagNameNS(W, 'body')[0]
  const nodes = paragraphNodes(body)
  const operations = []
  for (const { indices } of blocks) {
    for (const [offset, index] of indices.entries()) {
      const node = nodes[index]
      const hasBreak = node && [...node.getElementsByTagNameNS(W, 'br')]
        .some(br => ['page', 'column'].includes(br.getAttributeNS(W, 'type')))
      if (!node || node.parentNode !== body || node.getElementsByTagNameNS(W, 'sectPr').length ||
        hasBreak || (offset > 0 && data.paragraphs[index].pagination?.pageBreakBefore)) {
        throw problem('签署栏含表格、分页符或复杂结构，无法安全连接段落', 422)
      }
    }
    if (indices.length > 1) operations.push({
      scope: 'indices', indices: indices.slice(0, -1), paragraph: { keepNext: true, keepLines: true },
    })
    operations.push({
      scope: 'indices', indices: indices.slice(-1), paragraph: { keepNext: false, keepLines: true },
    })
  }
  const audit = input => auditPlanInspection(input, [{ label: signatureLabel, operations }])
  const before = audit(data)
  const output = before.planTargetsVerified ? bytes : (await format(bytes, operations, signal)).bytes
  const verification = output === bytes ? before : audit(await inspect(output))
  if (!verification.planTargetsVerified) throw problem('签署栏分页属性回读失败', 422)
  return {
    bytes: output,
    reason: blocks.length + ' 处签署栏已回读确认段落同页属性。实际分页仍由目标编辑器决定。',
    validation: { checks: [signatureLabel], limitations: [], verifiedTargets: verification.verifiedTargets },
  }
}

export async function preflightFullStructure(bytes,{page,pageNumbers,tocLevels,splitSection:boundary}) {
  const results=[]
  const check=async (role,run)=>{
    try {await run();results.push({role,label:structureLabels[role],state:'pending',reason:'结构预检通过，待写入和回读。'})}
    catch(error) {
      if(error.status!==422)throw error
      results.push({role,label:structureLabels[role],state:'blocked',reason:error.message})
    }
  }
  if(boundary)await check('split-section',()=>splitSection(bytes,boundary,undefined,{preflight:true}))
  if(page)await check('page',()=>applySectionOperations(bytes,[page],{preflight:true}))
  if(pageNumbers)await check('page-numbers',()=>formatSectionPageNumbers(bytes,{scope:'sectionPageNumbers',sections:pageNumbers},undefined,{preflight:true}))
  if(tocLevels)await check('toc',()=>computeTocRefresh(bytes,{mode:'refresh',levels:tocLevels}))
  return results
}

// Structure adapters validate each delta against their input. The TOC runs last:
// its cache may change paragraph indices, but cannot change previously checked content.
export async function computeFullFormat(source, manifest, signal, {previous,revision=manifest.startRevision}={}) {
  let bytes=source, groups, checks, visualTargets=[]
  let tocParagraphIndices = previous?.tocParagraphIndices
  if(!previous&&manifest.splits) {
    if(fullFormatPackageHash(source)!==manifest.startHash)throw problem('摘要拆分起点已变化，未提交',409)
    bytes=splitInlineAbstracts(source,manifest.splits)
  }
  const baseline=bytes
  let data=await inspect(baseline)
  if(previous) {
    if(previous.revision!==revision || previous.preservation?.passed!==true
      || (previous.hash!==undefined ? previous.hash!==digest(source) : previous.packageHash!==fullFormatPackageHash(source))) {
      throw problem('当前稿与全文验收凭证不一致，不重试结构操作',409)
    }
    groups=previous.groups
    checks=[...previous.preservation.checks]
  } else {
    const before=auditFullFormat(data,manifest)
    const operations=before.flatMap(group=>group.steps)
    const paragraphs=operations.filter(op=>op.scope!=='text')
    if(paragraphs.length) bytes=(await format(bytes,paragraphs,signal)).bytes
    for(const op of operations.filter(op=>op.scope==='text')) bytes=(await format(bytes,[op],signal)).bytes
    if(bytes!==baseline)data=await inspect(bytes)
    const preservation=compareFullFormat(baseline,bytes,manifest.splits?{...manifest,startHash:manifest.splitHash}:manifest)
    if(!preservation.passed)throw problem(`全文候选稿保真失败：${preservation.reason}，未提交`,422)
    groups=auditFullFormat(data,manifest).map(({steps,...group},i)=>({...group,
      already:before[i].passed,improved:group.passed-before[i].passed}))
    for (const role of ['caption','figureCaption','tableCaption','heading1','body','tableText']) {
      const index=before.find(g=>g.role===role)?.steps[0]?.indices?.[0]
      if(Number.isInteger(index))visualTargets.push({kind:'paragraph',index})
    }
    checks=[...preservation.checks]
    if(manifest.splits)checks.push(`${manifest.splits.length} 处经授权的摘要已拆分，原字词及标点保持`)
  }
  const limitations=[...(previous?.limitations||[])],structures=[]
  const apply=async (role,label,operation,run) => {
    const saved=previous?.structures.find(item=>item.role===role)
    if(previous && saved?.state!=='blocked') {
      if(!saved)throw problem('全文验收凭证缺少结构项，不能续做',409)
      structures.push(saved)
      return
    }
    const preflight=!previous && manifest.structurePreflight?.find(item=>item.role===role&&item.state==='blocked')
    if(preflight){structures.push(preflight);return}
    try {
      signal?.throwIfAborted()
      const result=await run()
      // No bytes are adopted until the adapter and readback both succeed.
      if(operation?.scope==='sections'&&!auditPlanInspection(await inspect(result.bytes),[{label,operations:[operation]}]).planTargetsVerified) {
        throw problem('指定分节页面属性回读不匹配',422)
      }
      bytes=result.bytes
      checks.push(...result.validation.checks)
      limitations.push(...result.validation.limitations)
      structures.push({role,label,state:'addressed',reason:result.reason,...(result.validation.directory?{directory:result.validation.directory}:{}),...(result.validation.verifiedTargets?{verifiedTargets:result.validation.verifiedTargets}:{})})
    } catch(error) {
      if(error.status!==422)throw error
      structures.push({role,label,state:'blocked',reason:error.message})
    }
  }
  const {page,pageNumbers,tocLevels,tables,splitSection:boundary,keepSignaturesTogether}=manifest.structure||{}
  if(boundary)await apply('split-section',structureLabels['split-section'],null,async()=>{
    const savedToc = previous?.structures.some(item => item.role === 'toc' && item.state === 'addressed')
    const paragraphIndex = savedToc ? tocParagraphIndices?.[boundary.paragraphIndex] : boundary.paragraphIndex
    if (!Number.isSafeInteger(paragraphIndex)) throw problem('目录已刷新，当前稿缺少新分节的段落位置凭证',422)
    const result=splitSection(bytes,{...boundary,paragraphIndex},signal)
    visualTargets.unshift({kind:'paragraph',index:paragraphIndex})
    return {...result,reason:'新节起点和分栏已回读；未核验实际分页。'}
  })
  for(const role of manifest.structure?.singleSectionFallback||[])structures.push({role,label:role==='page'?'正文分节页面':'分节页码设置',
    state:'notApplicable',reason:'只有一个现有分节，按保留条件未改页面或页码。'})
  if(page) {
    const operation={...page,scope:'sections'}
    await apply('page',structureLabels.page,operation,()=>format(bytes,[operation],signal))
  }
  if(pageNumbers)await apply('page-numbers','分节页码设置',null,()=>format(bytes,[{scope:'sectionPageNumbers',sections:pageNumbers}],signal))
  for(const table of tables||[]) {
    const operation={...table,scope:'tableAppearance'}
    await apply(`table-${table.tableIndex}`,`表格 ${table.tableIndex} 的边框与底纹`,null,async()=>{
      const result=await format(bytes,[operation],signal)
      if(result.bytes!==bytes && visualTargets.length<6)visualTargets.unshift({kind:'table',index:table.tableIndex})
      return {...result,reason:`${result.validation.verifiedTargets.length} 项边框或底纹属性已回读。`}
    })
  }
  if (keepSignaturesTogether) {
    await apply('signature-layout', signatureLabel, null, () => keepSignatureBlocksTogether(bytes, signal))
  }
  if(tocLevels)await apply('toc',structureLabels.toc,null,async()=>{
    const indices = manifest.groups.flatMap(group => group.targets.map(target => target.index))
    if (boundary) indices.push(boundary.paragraphIndex)
    const {bytes:output,validation,paragraphIndices}=await computeTocRefresh(bytes,{mode:'refresh',levels:tocLevels},signal,indices)
    tocParagraphIndices = paragraphIndices
    const {nativeField,resolvedLinks,pageFields,cachedPageNumbers}=validation.directory
    const scope=nativeField?`目录域覆盖 1–${tocLevels} 级`:'保持现有目录条目与级别'
    return {bytes:output,validation,
      reason:`${scope}，${resolvedLinks} 条跳转、${pageFields} 个页码域、${cachedPageNumbers} 条旧缓存；预览显示未复核，实际页码未核验。`}
  })
  if(data.hash!==digest(bytes))data=await inspect(bytes)
  // A refreshed TOC can shift all subsequent paragraph indices.
  if(structures.some(s=>s.role==='toc'&&s.state==='addressed'))visualTargets=[{kind:'toc'}]
  const total=groups.reduce((n,g)=>n+g.total,0), passed=groups.reduce((n,g)=>n+g.passed,0)
  const coveragePassed=(total>0||structures.some(s=>s.state==='addressed'))&&total===passed&&structures.every(s=>s.state!=='blocked')
  const hasChanges=!sameDocumentParts(source,bytes)
  if(!hasChanges)bytes=source
  const verification={revision:revision+Number(hasChanges),hash:digest(bytes),packageHash:fullFormatPackageHash(bytes),coveragePassed,
    preservation:{passed:true,checks:[...new Set(checks)]},total,passed,groups,structures,visualTargets,visualVerified:false,limitations:[...new Set(limitations)],...(tocParagraphIndices && {tocParagraphIndices})}
  return {bytes,data,affected:previous?structures.filter(item=>item.state==='addressed'&&previous.structures.some(old=>old.role===item.role&&old.state==='blocked')).length
    :groups.reduce((n,g)=>n+Math.max(0,g.improved),0),hasChanges,verification,
    validation:{status:'passed',checks:verification.preservation.checks,limitations:[...new Set(limitations)]}}
}
