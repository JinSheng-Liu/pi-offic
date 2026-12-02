import { readTabContext, singleColumnWidthAt } from '../sections/tab-context.mjs'

// Reuse the existing native paragraph formatting boundary; never manufacture page numbers.
export async function formatTocEntries(bytes,signal,formatParagraphs){
  const {ps,body,reader}=readTabContext(bytes)
  const operations=[]
  for(const [index,p] of reader.paragraphs.entries()){
    if(!(p.generatedToc||/^TOC\d+$/i.test(p.styleId||''))||p.tableNestingLevel||!p.text.trim())continue
    if(!/^[^\t]+\t[0-9IVXLCDMivxlcdm]+\s*$/.test(p.text))continue
    const position=singleColumnWidthAt(ps[index],body)/20
    operations.push({scope:'indices',indices:[index],paragraph:{tocPageTabPosition:position,alignment:'Left',firstLineIndent:0,rightIndent:0}})
  }
  if(!operations.length)return {bytes,affected:0,validation:{status:'unverified',checks:['未找到可安全格式化的原生目录页码条目'],limitations:['未重算目录页码；非标准条目须单独检查']}}
  let result={bytes,affected:0}
  for(let start=0;start<operations.length;start+=30){
    const next=await formatParagraphs(result.bytes,operations.slice(start,start+30),signal)
    result={...next,affected:result.affected+next.affected}
  }
  result.validation.limitations.push('目录页码未重算；实际分页需页面验收')
  return result
}
