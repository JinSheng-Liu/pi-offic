import { layoutTemplateSchema, validateTemplate } from '../../layout-templates.ts'
import { documentCoverage } from '../front-matter/coverage.ts'
import { problem } from '../package.ts'
import { fontSizeLiteral, parseFontSizeLiteral } from './specification/template-spec-parser.ts'
import { isDirectoryPageCommand } from '../../task-checklist.ts'

export const directoryRuleGap = '目录 · 缺少可验证的原生目录规则'

const roleIds = { 正文:'body', 标题:'title', 副标题:'subtitle', 一级标题:'heading1', 二级标题:'heading2', 三级标题:'heading3', 四级标题:'heading4', 表格文字:'tableText', 图题:'figureCaption', 表题:'tableCaption', 参考文献:'references' }
const sizeOverride = new RegExp(String.raw`^(?:把|将)?\s*(${Object.keys(roleIds).sort((a,b)=>b.length-a.length).join('|')})(?:的?字号)?\s*[:：]?\s*(?:设为|改为|改成|设置为|调整为|采用|使用|用|为)?\s*(${fontSizeLiteral.source})$`, 'iu')
const preserve = '(?:保持(?:原样|不变)|保留原样|不改|不变|不动)'
const page = '(?:分节(?:设置)?|页面(?:设置)?|纸张(?:设置)?|页边距|分栏)'
const cover = new RegExp(`^(?:保留(?:原文)?封面(?:原样)?|封面${preserve}|(?:不改|不动)封面)$`, 'u')
const preservePage = new RegExp(`^(?:保留(?:原文|原有|原)?${page}(?:原样)?|${page}${preserve}|(?:不改|不动)${page})$`, 'u')

const coverFieldsRequest = /^(?:请\s*)?(?:(?:并且?|另外)\s*)?(?:修复|修正)封面字段断行$/u
const captionListRequest=/^(?:请\s*)?(?:(?:并且?|另外)\s*)?更新图表清单页码$/u
const removeTableCaptionPicturesRequest = /^(?:移除|删除)表题(?:中的?|附带的?)浮动截图$/u
const keepPictureContent = /^(?:保留图片内容与尺寸|不删除、替换或缩放图片)$/u
const keepPictureLayout = /^图片(?:位置|环绕|布局)保持原样$/u
const keepDirectory = /^(?:保留(?:原有|原)?(?:主)?目录(?:原样)?|(?:不改|不要更新)(?:主)?目录|(?:主)?目录(?:保持原样|保持不变|不变))$/u
const renderFormulaSource = /^(?:把|将)?\s*LaTeX\s*公式(?:转为|转换为|转成|转换成|渲染为|渲染成)图片$/iu

function templateRequestClauses(message) {
  return message.normalize('NFKC').split(/[。；;，,！？!\r\n]+/u)
    .map(clause => clause.trim().replace(/^请\s*/u,'').replace(/^(?:并且?|另外|但)\s*/u,''))
    .filter(Boolean)
}

export function preservesTemplateDirectory(message) {
  const clauses = templateRequestClauses(message)
  const preserve = clauses.some(clause => keepDirectory.test(clause))
  if (preserve && clauses.some(isDirectoryPageCommand)) throw problem('保留目录和重算目录页码的要求冲突。',422)
  return preserve
}

export function wantsTableCaptionPictureRemoval(message) {
  const clauses = templateRequestClauses(message.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu,''))
  if (!clauses.some(clause => removeTableCaptionPicturesRequest.test(clause))) return false
  if (clauses.some(clause => keepPictureContent.test(clause) || keepPictureLayout.test(clause) ||
      /^(?:不要|不可|不)\s*(?:移除|删除)(?:任何|所有)?(?:图片|截图|表题.*截图)$/u.test(clause))) {
    throw problem('移除表题截图与保留图片的要求冲突，请明确保留或移除。',422)
  }
  return true
}
export function wantsFormulaSourceRendering(message) {
  const clauses = templateRequestClauses(message)
  if (!clauses.some(clause => renderFormulaSource.test(clause))) return false
  if (clauses.some(clause => /^(?:保留(?:原有|原始)?(?:LaTeX\s*)?(?:公式|源码)|(?:LaTeX\s*)?(?:公式|源码)(?:保持原样|保持不变|不改|不转换)|(?:不|不要|禁止)(?:改|修改|转换|渲染)(?:LaTeX\s*)?公式)/iu.test(clause))) {
    throw problem('转换 LaTeX 公式与保留公式的要求冲突。',422)
  }
  return true
}
export const wantsCaptionListPages=message=>message.normalize('NFKC').replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'').split(/[。；;，,!\r\n]+/u).some(c=>captionListRequest.test(c.trim())) && !/(?:保留|不改|不更新|不要更新)[^。；，\n]*图表清单|图表清单[^。；，\n]*(?:不变|原样)/u.test(message)

export const retiredSampleRequestMessage = '当前版本已移除逐页检查和自动修复封面字段断行。可继续应用样板规则。'
export const retiredSampleRequest=message=>message.normalize('NFKC').split(/[。；;，,！？!\r\n]+/u)
  .some(clause=>coverFieldsRequest.test(clause.trim()) ||
    /^(?:最后)?(?:逐页)?(?:复查|检查|复核|核验)(?:全部页面|版面|分页)$/u.test(clause.trim()))

export function sampleTemplateApplication(input, message) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key=>!['name','rules','omitted','unresolvedRequirements','requirementDetails','coverBoundaryEvidence','coverPagination','unusableLinkedDirectory','frontMatterSource'].includes(key)) ||
      !Number.isSafeInteger(input.omitted) || input.omitted < 0 || input.omitted > 10000) throw problem('本次样板规则无效，请重新提取',422)
  if (retiredSampleRequest(message)) throw problem(retiredSampleRequestMessage,422)
  let unresolvedRequirements = input.unresolvedRequirements ?? []
  if (!Array.isArray(unresolvedRequirements) || unresolvedRequirements.length > 16 || unresolvedRequirements.some(label => typeof label !== 'string' || !label.trim() || label.length > 120 || /[\u0000-\u001f]/u.test(label)))
    throw problem('本次样板未决要求无效，请重新提取',422)
  const { coverBoundaryEvidence: _legacyEvidence, requirementDetails = {}, coverPagination: _legacyPagination, unusableLinkedDirectory, frontMatterSource, ...styleInput } = input
  if (frontMatterSource !== undefined && (typeof frontMatterSource !== 'string' || !/^[a-f0-9]{64}$/u.test(frontMatterSource)))
    throw problem('样板版式来源无效，请重新上传',422)
  if (!requirementDetails || typeof requirementDetails !== 'object' || Array.isArray(requirementDetails)
      || Object.entries(requirementDetails).some(([key, value]) => !unresolvedRequirements.includes(key)
        || typeof value !== 'string' || value.length > 500 || /[\u0000-\u001f]/u.test(value))) {
    throw problem('样板未决要求依据无效，请重新提取', 422)
  }
  const template = { ...validateTemplate(styleInput), schemaVersion:layoutTemplateSchema, version:1, sample:true }
  if (unusableLinkedDirectory !== undefined && (unusableLinkedDirectory !== true ||
      !unresolvedRequirements.includes(directoryRuleGap) || template.rules.toc)) {
    throw problem('样板目录依据无效，请重新提取样板', 422)
  }
  let preserveCover = false, preservePageLayout = false, preservePictureLayout = false
  const preserveToc = preservesTemplateDirectory(message)
  const removeTableCaptionPictures = wantsTableCaptionPictureRemoval(message)
  const renderSource = wantsFormulaSourceRendering(message)
  const captionListPages=wantsCaptionListPages(message)
  const seen = new Map()
  for (const clause of templateRequestClauses(message)) {
    if (/^(?:按(?:照)?(?:右侧)?(?:样板|模板|样本文档)(?:排版|校排)|全文(?:排版|校排))$/u.test(clause)) continue
    if (keepPictureContent.test(clause)) continue
    if (keepPictureLayout.test(clause)) { preservePictureLayout = true; continue }
    if (removeTableCaptionPicturesRequest.test(clause)) continue
    if (captionListRequest.test(clause)) continue
    if (renderFormulaSource.test(clause)) continue
    if (isDirectoryPageCommand(clause) || keepDirectory.test(clause)) continue
    if (cover.test(clause)) { preserveCover = true; continue }
    if (preservePage.test(clause)) { preservePageLayout = true; continue }
    if (new RegExp(`^封面(?:和|与|及)${page}${preserve}$`,'u').test(clause)) {
      preserveCover = preservePageLayout = true; continue
    }
    const match = sizeOverride.exec(clause)
    if (!match) throw problem('样板任务暂不能安全执行这条补充要求。可填写「正文改为12磅」「封面不改」「分节保持原样」，或打开文稿后单独校排。',422)
    const id = roleIds[match[1]], size = parseFontSizeLiteral(match[2])
    if (seen.has(id) && seen.get(id)!==size) throw problem(`${match[1]}的字号要求有冲突，请明确一个值`,422)
    seen.set(id,size)
    const rule = template.rules[id] ||= {}
    rule.font = { ...rule.font,size }
  }
  validateTemplate(template)
  const resolvedSizes=new Set(Object.entries(roleIds).filter(([,id])=>seen.has(id)).map(([label])=>`${label} · 字号`))
  unresolvedRequirements=unresolvedRequirements.filter(label=>!resolvedSizes.has(label))
  if (!Object.keys(template.rules).length) throw problem('样板没有可应用的规则，请换一份样板',422)
  const skip = new Set()
  if (preservePageLayout || preserveCover) for (const id of ['page','furniture','pageNumbers','tableLayout']) skip.add(id)
  if (preserveCover) for (const id of ['numbering','toc']) skip.add(id)
  if (preserveToc) skip.add('toc')
  return {template, omitted:input.omitted, unresolvedRequirements,
    requirementDetails:Object.fromEntries(Object.entries(requirementDetails).filter(([key])=>unresolvedRequirements.includes(key))),
    unusableLinkedDirectory, frontMatterSource, preserveCover, preservePageLayout, preservePictureLayout, preserveToc, captionListPages,
    ...(removeTableCaptionPictures && {removeTableCaptionPictures:true}),
    ...(renderSource && {renderFormulaSource:true}),
    requiredRoles:[...seen.keys()], skip:[...skip].filter(id=>Object.hasOwn(template.rules,id)), fixedScope:{kind:'document'}, reviewPageLayout:true}
}

export function sampleCoverBoundary(data) {
  const identified=documentCoverage(data).regions.find(item=>item.region==='cover')
  if (identified?.status!=='identified') return null
  const coverIndex=identified.headingIndices[0]
  const {first,last}=data.sections?.[0]?.paragraphRange ?? {}
  if (first!==0 || !Number.isInteger(last) || coverIndex>last || data.sections.length<2) return null
  const next=data.paragraphs.find(p=>p.index>last && !p.tableNestingLevel && p.role==='heading' && p.heading===1)
  return next?.index ?? null
}
