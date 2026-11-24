import fs from 'node:fs'
import {paragraphDocument} from '../test/helpers/docx-fixture.mjs'
import {format} from '../server/engine.mjs'
const out='output/live-format-probe'
fs.mkdirSync(out,{recursive:true})
const source=process.argv[2]?fs.readFileSync(process.argv[2]):paragraphDocument(Array.from({length:45},(_,i)=>`第${i+1}段：测试中英文格式 English 123，观察实际行距、字号和缩进变化。`))
const formatted=await format(source,[{scope:process.argv[3]||'all',font:{name:'宋体',latinName:'Times New Roman',size:14},paragraph:{lineSpacingMultiple:2,firstLineIndent:28}}])
fs.writeFileSync(`${out}/source.docx`,source)
fs.writeFileSync(`${out}/expected.docx`,formatted.bytes)
console.log({paragraphs:formatted.affected,validation:formatted.validation})
