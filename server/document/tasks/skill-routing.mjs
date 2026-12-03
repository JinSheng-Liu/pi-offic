import {documentCoverage} from '../front-matter/coverage.mjs'

// This is a document-tool response budget, not the model's token limit.
export const inspectionResponseBytes = 48_000
const byteSize = value => Buffer.byteLength(JSON.stringify(value), 'utf8')

// Suggestions are evidence for skill selection, never authority to change formatting.
export function recommendSkills(data, request='') {
  const front=data.paragraphs.slice(0,160)
  const title=front.filter((p,i)=>i<3||p.heading||p.role==='title').map(p=>p.text).join('\n')
  const text=front.map(p=>p.text).join('\n')
  const candidates = [
    ['docx-academic', /毕业论文|学位论文|本科毕业|硕士论文|博士论文|\bthesis\b|\bdissertation\b/iu],
    ['docx-contract', /合同|协议书|甲方|乙方|\bcontract\b|\bagreement\b/iu],
    ['docx-report', /研究报告|工作报告|工作总结|调研报告|\b(?:annual|research|progress) report\b/iu],
    ['docx-technical', /操作手册|使用说明|技术方案|接口文档|\b(?:user manual|technical specification)\b/iu],
    ['docx-official', /发文字号|主送机关|版记|党政机关/u],
  ].flatMap(([name, pattern]) => {
    const [source,evidence]=[['task',request],['title',title],['body',text]].map(([source,content])=>[source,content.match(pattern)?.[0]]).find(([,value])=>value)??[]
    const weak=source==='body'||/^(合同|协议书|甲方|乙方|contract|agreement)$/iu.test(evidence??'')
    return evidence ? [{ name,evidence,source,weak }] : []
  })
  return {candidates,uncertain:candidates.length!==1||Boolean(candidates[0]?.weak),
    objectSkills:[(data.tables.length||data.elements.images)&&'docx-objects',
      (data.tocs?.length||data.sections?.length>1||/目录|分节|页眉|页脚|页码|\bTOC\b/iu.test(request))&&'docx-toc-sections'].filter(Boolean),
    note:'结合任务、标题和结构的参考线索；零散正文命中不能决定规范或授权。' }
}

function paragraphSummary(p) {
  return {
    index: p.index, text: p.text.slice(0, 160), textTruncated: Boolean(p.textTruncated || p.text.length > 160),
    style: p.style, styleName: p.styleName, heading: p.heading, role: p.role,
    ...(p.tableNestingLevel ? { cell: p.cell, tableNestingLevel: p.tableNestingLevel } : {}),
    ...(p.inlinePictureCount ? { inlinePictureCount: p.inlinePictureCount } : {}),
    ...(p.leadingWhitespace?.prefix ? { leadingWhitespace: p.leadingWhitespace } : {}),
    ...(p.numbering ? { numbering: p.numbering } : {}),
  }
}

function tableSummary(table) {
  const { rowDetails, cellDetails, ...summary } = table
  const omittedDetails = [rowDetails?.length && 'rowDetails', cellDetails?.length && 'cellDetails'].filter(Boolean)
  return { ...summary, ...(omittedDetails.length ? { omittedDetails } : {}) }
}

export function projectInspection(data, { offset = 0, limit = 40, indices, view = 'paragraphs', detail = indices ? 'formatting' : 'structure', tableIndex, request, query } = {}) {
  if (!['structure', 'formatting'].includes(detail)) throw new Error('未知详细程度')
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 80) throw new Error('分页参数无效')
  const collections = { paragraphs: data.paragraphs, tables: data.tables, cells: data.cells || [], floatingObjects: data.floatingObjects || [], sections: data.sections,
    captions: data.captions, figures: data.captionTargets.figures, captionTables: data.captionTargets.tables, pageNumbers: data.pageNumbers || [], notes:data.notes || [] }
  const tableDetail = view === 'tableRows' || view === 'tableCells'
  if (!tableDetail && view !== 'summary' && !Object.hasOwn(collections, view)) throw new Error('未知结构视图')
  if (tableDetail ? !Number.isSafeInteger(tableIndex) || tableIndex < 0 || tableIndex >= data.tables.length : tableIndex !== undefined) throw new Error('表格明细视图需要有效的 tableIndex')
  if (indices && (view !== 'paragraphs' || !Array.isArray(indices) || !indices.length || indices.length > 80 || indices.some(i => !Number.isInteger(i) || i < 0 || i >= data.paragraphs.length))) throw new Error('段落索引无效')
  if (query !== undefined && (view !== 'paragraphs' || indices || !query.trim())) throw new Error('请输入段落关键词，且不要同时传入段落索引')
  const keyword = query?.trim().toLowerCase()
  if (keyword) collections.paragraphs = data.paragraphs.filter(paragraph => paragraph.text.toLowerCase().includes(keyword))
  const targets = indices && [...new Set(indices)]
  const source = tableDetail ? data.tables[tableIndex][view === 'tableRows' ? 'rowDetails' : 'cellDetails'] || []
    : view === 'summary' ? [] : collections[view]
  const selected = targets ? targets.map(i => data.paragraphs[i]) : source.slice(offset, offset + limit)
  const result = { hash: data.hash, view, detail, ...(tableDetail ? {tableIndex} : {}), items: [],
    readingHint: '只依据实际返回的目标修改。按 nextOffset 或 remainingIndices 续读；摘要、textTruncated 或 detailsOmitted 项不是完整格式证据。表格行和单元格属性用 tableRows/tableCells 加 tableIndex 读取。' }

  if (view === 'summary' && detail === 'structure' || view === 'floatingObjects') {
    Object.assign(result, { partCount:data.partCount, elements:data.elements,
      totals: Object.fromEntries(Object.entries(collections).map(([name, values]) => [name, values.length])),
      recommendations: recommendSkills(data,request), limitations:data.limitations })
    const contextOmitted = []
    const context = { pageNumbers:data.pageNumbers, layoutRisks:data.layoutRisks, coverage:documentCoverage(data) }
    for (const [name, value] of Object.entries(context)) {
      if (value === undefined) continue
      if (byteSize(value) <= 3_000) result[name] = value
      else {
        contextOmitted.push(name)
        if (name === 'coverage') result.coverage = {
          regions: value.regions.map(({region,status,headingIndices}) => ({region,status,count:headingIndices.length,headingIndices:headingIndices.slice(0, 2)})),
          objects:value.objects, blockedTextboxCount:value.blockedTextboxes.length,
        }
        if (name === 'layoutRisks') {
          const {floatingCount, floatingTextBoxCount, noWrapCount, tocInstructions, mixedTocTitleIndices, warnings} = value
          result.layoutRisks = {floatingCount, floatingTextBoxCount, noWrapCount, tocInstructions, visualVerified:false,
            mixedTocTitleIndices: mixedTocTitleIndices?.slice(0, 12), mixedTocTitleCount: mixedTocTitleIndices?.length,
            ...(warnings && byteSize(warnings) <= 3_000 ? {warnings} : {warningCount:warnings?.length})}
        }
      }
    }
    if (contextOmitted.length) result.contextOmitted = contextOmitted
  }

  // Reserve space for the continuation and API envelope. Large indivisible items
  // still return an identifier, but must never masquerade as a complete read.
  const budget = inspectionResponseBytes - byteSize(result) - 2_000
  let used = 0
  for (const [position, entry] of selected.entries()) {
    let item = view === 'paragraphs' && detail === 'structure' ? paragraphSummary(entry)
      : view === 'tables' ? tableSummary(entry)
      : view === 'floatingObjects' && detail === 'structure'
        ? {objectIndex:entry.objectIndex,readOnly:entry.readOnly,text:entry.text,textTruncated:entry.textTruncated,flowCapability:entry.flowCapability,textBoxCount:entry.textBoxCount,pictureName:entry.pictureName,placement:entry.placement}
        : entry
    let size = byteSize(item) + 1
    if (size > budget && !result.items.length) {
      const identity = Object.fromEntries(['index','objectIndex','rowIndex','cellIndex'].filter(key=>Number.isSafeInteger(entry[key])).map(key=>[key,entry[key]]))
      item = { ...identity, sourceOffset:targets ? undefined : offset + position, detailsOmitted:true,
        ...(typeof entry.text === 'string' ? {text:entry.text.slice(0,160),textTruncated:entry.text.length > 160 || Boolean(entry.textTruncated)} : {}) }
      size = byteSize(item) + 1
    }
    if (used + size > budget) break
    result.items.push(item)
    used += size
  }
  const returned = result.items.length
  const total = targets?.length ?? source.length
  result.pagination = { offset:targets ? null : offset, returned, total,
    nextOffset:!targets && offset + returned < total ? offset + returned : null,
    ...(targets && returned < total ? {remainingIndices:targets.slice(returned)} : {}),
    complete:view !== 'summary' && (Boolean(targets) || offset === 0) && returned === total && !result.items.some(item=>item.detailsOmitted),
  }
  return result
}
