import { statementRole } from './front-matter-roles.mjs'

const regionsByTitle = [
  ['cover', /^(?:本科毕业论文[（(]设计[）)]|毕业论文|硕士学位论文|博士学位论文)$/u],
  ['abstract', /^摘要$/u], ['englishAbstract', /^ABSTRACT$/iu],
  ['toc', /^(?:目录|TableofContents)$/iu], ['references', /^参考文献$/u],
  ['acknowledgments', /^致谢$/u], ['appendix', /^附录(?:[A-Z一二三四五六七八九十\d]+)?$/u],
]
const regionOrder = ['cover', 'authorization', 'declaration', ...regionsByTitle.slice(1).map(([region]) => region)]

// Evidence inventory, not inferred execution history or visual approval.
export function documentCoverage(data){
  const paragraphs=data.paragraphs||[]
  const eligible=paragraphs.filter(p=>!p.tableNestingLevel&&!p.linkedDirectoryEntry&&!/^TOC/i.test(p.style||''))
  const classified = eligible.map(p => {
    const text = p.text.replace(/\s/g, '')
    const region = statementRole(text) ?? regionsByTitle.find(([, pattern]) => pattern.test(text))?.[0]
    return { p, region }
  })
  const regions=regionOrder.map(region=>{
    const matches=classified.filter(item=>item.region===region).map(item=>item.p)
    return {region,status:matches.length===1?'identified':matches.length?'ambiguous':'not-identified',headingIndices:matches.map(p=>p.index),requirementsVerified:false,visualVerified:false}
  })
  const headings=classified.filter(({p,region})=>p.heading>0&&!region).map(({p})=>p)
  regions.push({region:'body',status:headings.length?'candidate':'not-identified',headingIndices:headings.map(p=>p.index),requirementsVerified:false,visualVerified:false})
  const objects=[{region:'tables',count:data.tables?.length||0},{region:'images',count:data.elements?.images||0},{region:'captions',count:data.captions?.length||0}].map(item=>({...item,status:item.count?'present-unverified':'not-detected',requirementsVerified:false,visualVerified:false}))
  const blockers=(data.floatingObjects||[]).filter(o=>o.textBoxCount&&o.flowCapability?.supported===false).map(o=>({objectIndex:o.objectIndex,reason:o.flowCapability.reason}))
  return {regions,objects,blockedTextboxes:blockers,requirementsVerified:false,visualVerified:false,note:'清单只提供识别证据，不是任务完成记录；未识别不等于缺失，候选标题不确定区域结束边界。按用户范围逐项核对，不能用成功操作数代表全文完成。'}
}
