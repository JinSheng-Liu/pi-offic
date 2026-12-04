import { format, formatTemplateStyles, formatTemplateText } from './format.ts'
import { insertCaptions } from './objects/ooxml-captions.ts'
import { inspect } from './structure.ts'
import { problem, sameDocumentParts } from './package.ts'
import { qualityReport } from './quality-report.ts'
import { restoreReferenceCover } from './front-matter/reference-cover.ts'
import { applySampleFrontMatter } from './front-matter/sample-front-matter.ts'
import {computeFullFormat} from './tasks/full-format-batch.ts'
import { updateStyle } from './styles/update-style.ts'
import { readOoxmlDocument } from './ooxml-reader.ts'
import {bindCaptionListPages} from './objects/caption-list-pages.ts'
import { swapPictureMedia } from './objects/swap-picture-media.ts'
import { readStructure } from './structure-read.ts'
import { keepCaptionedTableOpenings } from './tables/table-layout.ts'
import { fitTableWidths } from './tables/table-width.ts'
import { normalizeTemplatePagination } from './templates/template-pagination-flow.ts'
import { normalizeLegacyObjectFlow } from './objects/template-legacy-flow.ts'
import { restoreDisplayMath } from './objects/display-math.ts'
import { repairNativeMath } from './objects/native-matrix.ts'

// 纯文档计算：不包含存储读写或提交副作用。
export async function computeBatch({source, reference, batch, revision}, signal) {
  let result, summary
  if (batch.kind === 'format') {
    if (batch.expectedParagraph) {
      const { index, text } = batch.expectedParagraph
      const paragraphs = readOoxmlDocument(source).paragraphs
      if (paragraphs[index]?.text !== text || paragraphs.filter(paragraph => paragraph.text === text).length !== 1) {
        throw problem('已保存工作稿中的目标段落无法唯一确认，未创建样式',409)
      }
    }
    result = await format(source, batch.operations, signal)
    summary = `格式调整：${batch.operations.length} 项操作`
  } else if(batch.kind==='template-styles') {
    result=await formatTemplateStyles(source,batch.operations,signal)
    summary='应用模板命名样式'
  } else if (batch.kind === 'template-text') {
    result = await formatTemplateText(source,batch.operations,signal)
    summary = '应用模板字符格式'
  } else if (batch.kind === 'captions') {
    result = insertCaptions(source, batch.captions, signal)
    summary = `添加${result.affected}个图表题注`
  } else if (['referenceCover','referenceAuthorization','referenceDeclaration'].includes(batch.kind)) {
    result=restoreReferenceCover(source,reference,signal,batch.kind==='referenceDeclaration'?'declaration':batch.kind==='referenceAuthorization'?'authorization':'cover')
    summary=batch.kind==='referenceDeclaration'?'按参考文档恢复原创性声明样式':batch.kind==='referenceAuthorization'?'按参考文档恢复授权书样式':'按参考文档恢复封面样式'
  } else if (batch.kind === 'sample-front-matter') {
    result = applySampleFrontMatter(source,reference,signal,{preserveCover:batch.preserveCover})
    summary = '按样板恢复前置页版式'
  } else if(batch.kind==='full-format') {
    result=await computeFullFormat(source,batch.manifest,signal,{previous:batch.previous,revision})
    summary=batch.previous?'续做受阻的全文结构项':'全文排版：固定目标与结构回读'
  } else if (batch.kind === 'swap-picture-media') {
    result = swapPictureMedia(source, batch, signal)
    summary = '按明确授权纠正两张图片的对应关系'
  } else if(batch.kind==='caption-list-pages') {
    result=await bindCaptionListPages(source,signal,{optional:batch.optional})
    summary='绑定图表清单页码域'
  } else if (batch.kind === 'template-table-widths') {
    result = fitTableWidths(source, batch.operations, signal)
    summary = '适配正文表格版心'
  } else if (batch.kind === 'table-caption-pagination') {
    const {data, mainDocument} = readStructure(source)
    const bytes = keepCaptionedTableOpenings(source, data, mainDocument, signal)
    result = {bytes, affected:bytes === source ? 0 : 1, validation:{checks:['仅在可定位的表题和表头写入与下段同页']}}
    summary = '设置表题和表头同页约束'
  } else if (batch.kind === 'template-legacy-object-flow') {
    result = normalizeLegacyObjectFlow(source, batch.firstIndex, signal, batch)
    summary = '整理浮动题注和表格图片'
  } else if (batch.kind === 'template-pagination-flow') {
    result = normalizeTemplatePagination(source, batch.firstIndex, signal, batch)
    summary = '整理正文标题分页与图题位置'
  } else if (batch.kind === 'template-display-math') {
    const native = batch.hasNativeMath ? repairNativeMath(source, signal, batch) : {bytes:source,count:0}
    result = batch.renderFormulaSource ? await restoreDisplayMath(native.bytes, signal, batch) : {
      bytes:native.bytes, affected:0, verification:{converted:0,remaining:0}, validation:{status:'passed',checks:[]},
    }
    if (native.count) {
      result.affected += native.count
      result.verification.nativeMath = native.count
      result.validation.checks.push(`已回读 ${native.count} 处原生公式结构修复`)
    }
    summary = '整理文档中的数学公式'
  } else if (batch.kind === 'update-style') {
    result = updateStyle(source,batch,revision)
    summary = `更新段落样式：${result.affected} 处引用`
  } else throw problem('未知文档操作批次')
  if (batch.kind!=='full-format' && result.hasChanges!==false && sameDocumentParts(source,result.bytes)) {
    result={...result,bytes:source,hasChanges:false,affected:0}
  }
  // 两类适配器在提交前都必须产出可被读取器正常解析的文档。
  const inspected = result.data || await inspect(result.bytes)
  delete result.data
  signal?.throwIfAborted()
  const validation = qualityReport(inspected, result.validation)
  const formatting=['format','template-styles','template-text'].includes(batch.kind)
  validation.operationReceipt = {inputRevision:revision,kind:formatting?'format':batch.kind,
    operations:formatting?batch.operations:['referenceCover','referenceAuthorization','referenceDeclaration'].includes(batch.kind)?[{referenceId:batch.referenceId,referenceRevision:batch.referenceRevision}]:batch.captions,
    affected:result.affected,batchChecks:result.validation.checks,
    requirementsVerified:false,visualVerified:false}
  if(batch.kind==='full-format') validation.fullFormatReceipt={startHash:batch.manifest.startHash,verification:result.verification}
  return {result, summary, validation, ...(batch.returnInspection && {inspection:inspected})}
}
