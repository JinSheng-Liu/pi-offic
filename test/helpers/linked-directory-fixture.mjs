import {richParagraph} from './docx-fixture.mjs'

export function linkedDirectoryFixture(headingProperties = '<w:outlineLvl w:val="0"/>') {
 const heading=richParagraph('第一章 绪论',headingProperties).replace('<w:r>','<w:bookmarkStart w:id="12" w:name="_Toc12_WPSOffice_Level1"/><w:r>').replace('</w:p>','<w:bookmarkEnd w:id="12"/></w:p>')
 const linked='<w:sdt><w:sdtPr/><w:sdtContent>'+richParagraph('目录')+
   '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK \\l _Toc12_WPSOffice_Level1</w:instrText></w:r>'+
   '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:sdt><w:sdtContent><w:r><w:t>第一章 绪论</w:t></w:r></w:sdtContent></w:sdt>'+
   '<w:r><w:tab/></w:r><w:bookmarkStart w:id="13" w:name="_Toc12_WPSOffice_Level1Page"/><w:r><w:t>987</w:t></w:r><w:bookmarkEnd w:id="13"/><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>'
 return { heading, linked }
}
