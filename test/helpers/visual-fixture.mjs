import {zipSync} from 'fflate'
import {unpack} from '../../server/document/package.mjs'
import {documentFixture,richParagraph,table} from './docx-fixture.mjs'
import {floatingPictureFixture} from './floating-picture-fixture.mjs'

const spacing=n=>`<w:spacing w:before="0" w:after="0" w:line="${n}" w:lineRule="exact"/>`
export const visualTitle=n=>`Section ${n}: Fictional Transit Findings`
export function visualFixture(sections=8,defects=[2,5],complex=false,captions=false) {
  const blocks=Array.from({length:sections},(_,i)=>{
    const n=i+1, start=richParagraph(`SYNTHETIC-SECTION-${n}`, (i?'<w:pageBreakBefore/>':'')+spacing(480))
    if(!defects.includes(n))return start+richParagraph('Fictional observation for a layout test.',spacing(400))+(n===3?table([['Station','Measurement'],['A','15 fictional units']]):'')
    return start+Array.from({length:26},(_,k)=>richParagraph(`${k+1}. Fictional field observation; no real survey data.`,spacing(490))).join('')+
      (captions?richParagraph(`表 ${n}-1 实验结果`,'<w:keepNext w:val="0"/>'+spacing(560))+
        '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr/>'+richParagraph('实验数据',spacing(1120))+'</w:tc></w:tr></w:tbl>':
      richParagraph(visualTitle(n),'<w:keepNext w:val="0"/>'+spacing(560)+'<w:outlineLvl w:val="0"/>','<w:b/><w:sz w:val="44"/>')+
      richParagraph(`Fictional body starts here for section ${n}.`,spacing(1120)))
  }).join('')
  if(!complex)return documentFixture(blocks)
  const parts=unpack(floatingPictureFixture())
  const source=Buffer.from(parts['word/document.xml']).toString('utf8')
  const longTable=table([['Simulated station','Simulated measurement'],...Array.from({length:85},(_,i)=>[`Station ${i+1}`,'Synthetic observation'])])
  const extra=richParagraph('Table 1 Fictional measurements','<w:pageBreakBefore/>')+longTable
  const normal=richParagraph('Normal explicit page boundary','<w:outlineLvl w:val="0"/>','<w:sz w:val="44"/>')+
    richParagraph('An intentional new page: synthetic control.', '<w:pageBreakBefore/>')
  parts['word/document.xml']=Buffer.from(source.replace('<w:body>',`<w:body>${blocks}${extra}`).replace('<w:sectPr',`${normal}<w:sectPr`))
  return zipSync(parts)
}
