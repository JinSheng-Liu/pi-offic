import { nativeNumberingTool } from './document/directory/numbering-tool.mjs'
import { auditNumbering } from './document/directory/numbering-audit.mjs'
import { executeNativeToc } from './document/structure-operations.mjs'
import { sectionNumberFormats } from './document/sections/section-page-numbers.mjs'
import { hasNativeToc } from './document/directory/toc-layout.mjs'
import { updateChecklist } from './task-checklist.mjs'
import { auditPlanInspection } from './document/tasks/plan-audit.mjs'
import { executeFormatPlan, assertBatchValues } from './document/tasks/format-plan.mjs'
import { assertFormatBindings, boundFormatSteps } from './document/tasks/format-checklist.mjs'
import { auditFrontMatter } from './document/front-matter/front-matter-audit.mjs'
import { taskChecklistPage } from './task-coordinator.mjs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Type } from '@earendil-works/pi-ai'
import { problem } from './engine.mjs'
import { validateOperations } from './document/rules.mjs'
import { projectInspection } from './document/tasks/skill-routing.mjs'
import { applyLayoutTemplate, templateChecklist } from './document/templates/layout-template.mjs'
import { fullFormatRoles } from './document/tasks/full-format.mjs'
import { columnLimits } from './document/sections/section-columns.mjs'
import { noteKinds, noteFontKeys, noteParagraphKeys, noteIdPattern, noteTextLimit } from './document/objects/note-format.mjs'
import { requestAllows, assertFullRuleValues } from './document/tasks/task-intent.mjs'
import { requestsThreeLineTables } from './document/tasks/structural-audit.mjs'
import { textToolResult as textResult, wrapDocumentTool } from './document-tool-execution.mjs'
import { tableEdges, tableLineStyles } from './document/tables/native-table-borders.mjs'
import { legacyTemplateRuleLabels, templateRuleIds } from '../shared/layout-template-ranges.ts'

// 全文和单表工具共用边框与表头参数。
const borderLine = Type.Object({
  style: Type.Optional(Type.Union(tableLineStyles.map(value => Type.Literal(value)))),
  widthPt: Type.Optional(Type.Number({minimum:0.25, maximum:12, multipleOf:0.125})),
  color: Type.Optional(Type.String({pattern:'^#?[0-9a-fA-F]{6}$'})),
}, {additionalProperties:false})
const tableSelection = {
  tableIndex: Type.Integer({minimum:0}),
  appearance: Type.Object({
    preset: Type.Optional(Type.Literal('threeLine')),
    borders: Type.Optional(Type.Object(Object.fromEntries(tableEdges.map(edge => [edge, Type.Optional(borderLine)])), {additionalProperties:false, description:'全网格设置四条外边及 insideH、insideV；外框加粗用更大的 widthPt。未指定边保留。'})),
    headerFill: Type.Optional(Type.Union([Type.String({pattern:'^#?[0-9a-fA-F]{6}$'}), Type.Null()])),
    headerRows: Type.Optional(Type.Integer({minimum:1, maximum:100, description:'从首行起的表头行数，默认 1'})),
    includeMergedHeaderCells: Type.Optional(Type.Boolean({description:'用户明确要求包含完整的跨行合并表头单元格时，给这些单元格整体应用底纹。'})),
  }, {additionalProperties:false}),
}
const templateToolRuleIds = [...templateRuleIds, ...Object.keys(legacyTemplateRuleLabels)]

export function createDocumentToolFactory({
  store,
  taskChecklists,
  summary,
  taskPlans,
  planListeners
}) {
  function makeTools(id, skills, readInspection) {
    const documentTools = [
      nativeNumberingTool(store, id),
      { name: 'audit_numbering', label: '检查编号', description: '只读检查当前文档标题的手工/原生编号、图表题注与公式状态；不创建版本，不代表显示验收。标题与正文混排的条款仍须用inspect_document定点读取。',
        parameters: Type.Object({}, { additionalProperties: false }),
        execute: async () => {
          const meta = await store.metadata(id)
          return textResult(auditNumbering(await readInspection(await store.bytes(id, meta.revision)), meta.revision))
        } },
      {name:'audit_reference_front_matter',label:'检查前置页参考差异',description:'只读检查本次已绑定参考稿的授权区域。',parameters:Type.Object({},{additionalProperties:false}),execute:async(_call,args)=>{
        const {revision,bytes}=await store.readSnapshot(id)
        const audit=auditFrontMatter(bytes,await store.bytes(args.referenceId,args.referenceRevision))
        return textResult({revision,...audit,regions:audit.regions.filter(region=>taskChecklists.get(id)?.reference?.regions.includes(region.region))})
      }},
      ...Object.entries({cover:'封面',authorization:'授权书',declaration:'原创性声明'}).map(([region,label])=>({
        name:`restore_reference_${region}`,label:`按参考稿调整${label}`,description:'只使用本次绑定参考稿；文字、样式和图片依赖须兼容。保存后重新定位。',executionMode:'sequential',
        parameters:Type.Object({revision:Type.Integer({minimum:1})},{additionalProperties:false}),
        execute:async(_call,args,signal)=>{const kind=`reference${region[0].toUpperCase()}${region.slice(1)}`
          const result=await store.workflow.execute(id,args.revision,{kind,referenceId:args.referenceId,referenceRevision:args.referenceRevision},signal)
          return textResult({revision:result.document.revision,validation:result.validation,writeOutcome:result.hasChanges?'saved':'unchanged'})}
      })),
      { name: 'load_document_skill', label: '加载排版技能', description: '读取已注册的中文排版技能。传 section=cases 按需读取对应操作案例。',
        parameters: Type.Object({ name: Type.String(), section: Type.Optional(Type.Literal('cases')) }, { additionalProperties: false }), execute: async (_call, args) => {
          const skill = skills.find(s => s.name === args.name)
          if (!skill) throw problem('未知技能，请使用系统提示中的技能名称')
          if (args.section === 'cases') {
            try {
              const content = await readFile(join(skill.baseDir, 'references', 'cases.md'), 'utf8')
              return textResult({name:skill.name,section:'cases',content})
            } catch (error) {
              if (error.code !== 'ENOENT') throw error
              throw problem('该技能暂无独立案例，请读取技能正文的案例与失败边界。', 404)
            }
          }
          if(['docx-formatting','docx-validation'].includes(skill.name))return textResult({name:skill.name,alreadyInSystemPrompt:true,note:'该公共技能已常驻系统指令，无需重复加载。'})
          return textResult({ name: skill.name, content: await readFile(join(skill.baseDir, 'SKILL.md'), 'utf8') })
        } },
      { name: 'inspect_document', label: '读取文档结构', description: '按条数和字节分页。summary 返回统计与技能建议；paragraphs 返回段落索引，indices 定点读取格式。tables 是表格摘要；tableRows/tableCells 需要 tableIndex，返回行/单元格属性；cells 返回单元格文本与段落索引。pageNumbers 可独立分页。按 nextOffset 或 remainingIndices 继续读取，不把裁剪结果当完整格式。',
        parameters: Type.Object({
          detail: Type.Optional(Type.Union([Type.Literal('structure'), Type.Literal('formatting')])),
          view: Type.Optional(Type.Union(['summary','paragraphs','tables','tableRows','tableCells','cells','floatingObjects','sections','pageNumbers','captions','figures','captionTables','notes'].map(v => Type.Literal(v)))),
          tableIndex: Type.Optional(Type.Integer({ minimum: 0 })),
          offset: Type.Optional(Type.Integer({ minimum: 0 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 80 })),
          indices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { minItems: 1, maxItems: 80 })),
        }, { additionalProperties: false }), execute: async (_call, args) => {
          const meta = await store.metadata(id), bytes = await store.bytes(id,meta.revision)
          return textResult({ revision: meta.revision, name: meta.name, ...projectInspection(await readInspection(bytes), {...args,request:taskChecklists.get(id)?.authorizationText}) })
        } },
      { name: 'analyze_formatting', label: '分析格式', description: '比较指定正文、标题或全文的格式一致性。',
        parameters: Type.Object({ scope: Type.Union([Type.Literal('body'), Type.Literal('headings'), Type.Literal('all')]),
          heading: Type.Optional(Type.Integer({ minimum: 1, maximum: 9 })) }), execute: async (_call, args) => {
          const data = await readInspection(await store.bytes(id))
          const ps = data.paragraphs.filter(p => args.scope === 'all' || (args.scope === 'body' ? p.role === 'unclassified-text' : p.heading > 0 && (!args.heading || p.heading === args.heading)))
          return textResult({ revision: (await store.metadata(id)).revision, count: ps.length,
            styles: summary(ps.map(p => p.style)), fonts: summary(ps.map(p => JSON.stringify(p.font))),
            alignments: summary(ps.map(p => p.paragraph.alignment)), example: ps.slice(0, 8), limitations: data.limitations })
        } },
      { name: 'add_captions', label: '添加图表题注', description: '为 inspect_document 返回的正文顶层嵌入式图片或表格添加 Word 原生 Caption 段落与 SEQ 编号域。图题放图后，表题放表前。targetIndex 必须使用 captionTargets.figures/tables 对应条目的 index 属性，不是数组序号。只支持章节号可从前置 Heading1 的“第X章”可靠识别，拒绝浮动图、重复题注及插入到已有题注中间。插入后重新读取结构再设置字体等格式，旧段落索引已失效。', executionMode: 'sequential',
        parameters: Type.Object({ revision: Type.Integer({minimum:1}), captions: Type.Array(Type.Object({
          kind: Type.Union([Type.Literal('figure'),Type.Literal('table')]),
          targetIndex: Type.Integer({minimum:0}), text: Type.String({minLength:1,maxLength:300}),
        }, {additionalProperties:false}), {minItems:1,maxItems:20}) }), execute: async (_call,args,signal) => {
          const result=await store.addCaptions(id,args.revision,args.captions,signal)
          return textResult({revision:result.document.revision,affected:result.affected,captions:result.captions,validation:result.validation})
        } },
      { name: 'apply_formatting', label: '应用格式', description: '对明确匹配的段落、段内文字或分节执行经过校验的格式操作。namedStyle独立提交indices、styleName与font/paragraph，定义并应用真实命名样式，其他属性和非目标段落保持；同名不同定义显示短后缀区分。convertCaptions必须单独提交indices，完整选择从1连续递增的同一图/表编号组，将普通手工编号原位转成SEQ域；保留原文，不自动验证对象关联，章节前缀仍为静态文字。scope=sections 用 sectionIndices 与 page、margins、columns 中至少一种；不得含 font、paragraph、style。scope=text 需要单个 indices、准确 text 和 font，支持普通段落，不支持域或其他复杂内联结构。页面尺寸、边距、栏距以 twips 为单位；字号以 pt 为单位；font.color 为 #RRGGBB。', executionMode: 'sequential',
        parameters: Type.Object({ revision: Type.Integer({ minimum: 1 }), operations: Type.Array(Type.Object({
          scope: Type.Union([Type.Literal('all'), Type.Literal('body'), Type.Literal('tableText'), Type.Literal('inlinePictures'), Type.Literal('headings'), Type.Literal('indices'), Type.Literal('sections'), Type.Literal('text'),Type.Literal('tableRows'),Type.Literal('tableCells'),Type.Literal('floatingObjects'),Type.Literal('tocTitle'),Type.Literal('footerPageNumber'),Type.Literal('convertCaptions'),Type.Literal('coverLayout'),Type.Literal('namedStyle'),Type.Literal('characterStyle'),Type.Literal('fitTableWidth'),Type.Literal('ensurePageNumbers'),Type.Literal('numberEquations')]),
          format: Type.Optional(Type.Union(['arabic','upperRoman','lowerRoman','upperLetter','lowerLetter'].map(value => Type.Literal(value)), {description:'仅numberEquations：公式编号格式'})),
          prefix: Type.Optional(Type.String({maxLength:20,description:'仅numberEquations：编号前缀，默认左括号'})),
          suffix: Type.Optional(Type.String({maxLength:20,description:'仅numberEquations：编号后缀，默认右括号'})),
          cover: Type.Optional(Type.Object({widthPt:Type.Number({minimum:200,maximum:500}),labelWidthPt:Type.Number({minimum:40})},{additionalProperties:false,description:'仅coverLayout：明确授权封面结构重排；indices按顺序指定连续普通题名/信息段落，合并题名续段、清理定位空白，保留其他文字，生成无边框两列；完成后重读所有索引'})),
          alignment: Type.Optional(Type.Union(['Left','Centered','Right'].map(v=>Type.Literal(v)),{description:'仅footerPageNumber：独立提交，sectionIndices明确指定已有独立PAGE页码的分节；font只支持name和size，不能更改编号或目录页码'})),
          objectIndices: Type.Optional(Type.Array(Type.Integer({minimum:0}),{minItems:1,maxItems:150})),
          objectLayout: Type.Optional(Type.Union([Type.Literal('inlinePicture'),Type.Literal('captionInFlow')],{description:'对象进入文档流：只能独立提交一个操作，从floatingObjects读取可转换对象；完成后所有段落和对象索引必须重读'})),
          tableIndex: Type.Optional(Type.Integer({minimum:0})),
          rowIndices: Type.Optional(Type.Array(Type.Integer({minimum:0}),{minItems:1,maxItems:100})),
          cellTargets: Type.Optional(Type.Array(Type.Object({rowIndex:Type.Integer({minimum:0}),cellIndex:Type.Integer({minimum:0})},{additionalProperties:false}),{minItems:1,maxItems:100})),
          table: Type.Optional(Type.Object({repeatHeader:Type.Optional(Type.Boolean()),cantSplit:Type.Optional(Type.Boolean()),autoHeight:Type.Optional(Type.Boolean()),verticalAlignment:Type.Optional(Type.Union([Type.Literal('Top'),Type.Literal('Center'),Type.Literal('Bottom')]))},{additionalProperties:false})),
          indices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
          text: Type.Optional(Type.String({minLength:1,maxLength:1000,description:'scope=text 时准确原文，仅修改该文字的字体'})),
          occurrence: Type.Optional(Type.Integer({minimum:0,description:'同段重复匹配的序号，从0开始；唯一匹配时可省略'})),
          heading: Type.Optional(Type.Integer({ minimum: 1, maximum: 9 })),
          sectionIndices: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }))),
          page: Type.Optional(Type.Object({ widthTwips: Type.Optional(Type.Integer({ minimum: 1000, maximum: 31680 })),
            heightTwips: Type.Optional(Type.Integer({ minimum: 1000, maximum: 31680 })), orientation: Type.Optional(Type.Union([Type.Literal('portrait'), Type.Literal('landscape')])) })),
          margins: Type.Optional(Type.Object({ top: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
            right: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })), bottom: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })),
            left: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })), gutter: Type.Optional(Type.Integer({ minimum: 0, maximum: 31680 })) })),
          columns: Type.Optional(Type.Object({
            count: Type.Optional(Type.Integer({minimum:1,maximum:columnLimits.count})),
            spacingTwips: Type.Optional(Type.Integer({minimum:0,maximum:columnLimits.spacingTwips})),
            separator: Type.Optional(Type.Boolean()),
            items: Type.Optional(Type.Array(Type.Object({
              widthTwips:Type.Integer({minimum:1,maximum:columnLimits.spacingTwips}),
              spacingTwips:Type.Optional(Type.Integer({minimum:0,maximum:columnLimits.spacingTwips})),
            },{additionalProperties:false}),{minItems:2,maxItems:columnLimits.count,description:'不等宽的完整逐栏尺寸；非末栏必传栏后间距，末栏不传。不得与 count/统一 spacingTwips 同传。'})),
          },{additionalProperties:false,minProperties:1,description:'现有节或授权拆节后的新节分栏；单位 twips。等宽用 count/spacingTwips，不等宽用 items；separator 可独立修改。'})),
          styleName: Type.Optional(Type.String({description:'scope=namedStyle或characterStyle时必填，例如公文·标题、论文·正文。单独提交，使用indices与font/paragraph定义可复用段落样式；只清理本次规定的格式，其他强调保留。'})),
          style: Type.Optional(Type.String()), font: Type.Optional(Type.Object({
            name: Type.Optional(Type.String({description:'统一字体；同时设置latinName时，西文使用latinName'})), latinName: Type.Optional(Type.String({description:'仅西文字体，保留中文字体；英文要求Time New Roman时使用实际名称Times New Roman'})), size: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: '字号单位 pt：二号22，三号16' })),
            color: Type.Optional(Type.String({ pattern: '^#?[0-9a-fA-F]{6}$', description: '红色 #FF0000，黑色 #000000' })),
            bold: Type.Optional(Type.Boolean()), italic: Type.Optional(Type.Boolean()),
            underline: Type.Optional(Type.Union(['None','Single','Double','Dotted','Dash','Wave'].map(value => Type.Literal(value)))),
            strikeThrough: Type.Optional(Type.Boolean()), doubleStrikeThrough: Type.Optional(Type.Boolean()),
            subscript: Type.Optional(Type.Boolean()), superscript: Type.Optional(Type.Boolean()),
          }, { additionalProperties: false })),
          paragraph: Type.Optional(Type.Object({
            keepNext: Type.Optional(Type.Boolean({description:'与下一段同页，适用于独立标题'})),
            keepLines: Type.Optional(Type.Boolean({description:'段中不分页；避免对全部长正文开启'})),
            widowControl: Type.Optional(Type.Boolean({description:'孤行控制'})),
            pageBreakBefore: Type.Optional(Type.Boolean({description:'段前分页；仅在确定需要时设置或清除'})),
            outlineLevel: Type.Optional(Type.Integer({ minimum: 1, maximum: 10, description: '导航标题层级：1–9；10为正文。仅修改语义层级，不更改字体字号。' })),
            alignment: Type.Optional(Type.Union(['Left','Centered','Right','Justified'].map(value => Type.Literal(value)), { description: '居中 Centered；两端对齐 Justified' })),
            tocPageTabPosition: Type.Optional(Type.Number({exclusiveMinimum:0,maximum:720,description:'目录条目右对齐点引导制表位，pt；明确indices且原段无制表位、单Tab后为页码；不重算页码'})),
            leadingTabPosition: Type.Optional(Type.Number({exclusiveMinimum:0,maximum:720,description:'仅明确indices、单前导Tab、无已有制表位/缩进/列表的普通段落可用；设Tab后文字起点pt，保留Tab，不能与缩进或style同操作，不等于firstLineIndent'})),
            leftIndent: Type.Optional(Type.Number()), rightIndent: Type.Optional(Type.Number()), firstLineIndent: Type.Optional(Type.Number()),
            firstLineIndentChars: Type.Optional(Type.Number({description:'按字符数设置首行缩进，和磅值 firstLineIndent 二选一'})),
            spaceBefore: Type.Optional(Type.Number()), spaceAfter: Type.Optional(Type.Number()), lineSpacing: Type.Optional(Type.Number({exclusiveMinimum:0,maximum:720,description:'固定行距，单位pt，必须大于0；不可用0表示单倍'})),
            lineSpacingMultiple: Type.Optional(Type.Number({minimum:1,maximum:10,description:'单倍填1，1.5倍填1.5，双倍填2；不能与固定行距同时设置'})),
            lineSpacingAtLeast: Type.Optional(Type.Number({exclusiveMinimum:0,maximum:720,description:'最小行距（磅），与固定值或倍数三选一'})),
          }, { additionalProperties: false, description: '缩进和间距单位均为 pt' })),
        }), { minItems: 1, maxItems: 30 }) }), execute: async (_call, args, signal) => {
          const meta = await store.metadata(id)
          if (meta.revision !== args.revision) throw problem('文档版本已变化，请重新读取；不能自动换版本重试', 409)
          try { validateOperations(args.operations) } catch (error) {
            return { ...textResult({ code: 'INVALID_FORMAT_ARGUMENTS', committed: false, retryable: true,
              revision: meta.revision, correction: error.message }), isError: true }
          }
          if(args.operations.every(op=>op.scope==='indices'&&!op.style&&(!op.font||Object.keys(op.font).every(key=>['size','bold','italic','color'].includes(key)))&&Object.keys(op.paragraph??{}).every(key=>['alignment','spaceBefore','spaceAfter','lineSpacing','lineSpacingMultiple','lineSpacingAtLeast'].includes(key)))) {
            const data=await readInspection(await store.bytes(id,args.revision))
            const audit=auditPlanInspection(data,[{label:'当前稿属性回读',operations:args.operations}])
            if(audit.planTargetsVerified)return textResult({revision:meta.revision,affected:0,writeOutcome:'already-satisfied',audit})
          }
          const result = await store.apply(id, args.revision, args.operations, signal)
          return textResult({ revision: result.document.revision, affected: result.affected, validation: result.validation, writeOutcome:result.hasChanges?'saved':'unchanged' })
        } },
    ]
    const formatting=documentTools.find(tool=>tool.name==='apply_formatting')
    formatting.parameters.properties.batches=Type.Optional(Type.Array(Type.Object({end:Type.Integer({minimum:1}),label:Type.String({minLength:1,maxLength:160}),itemId:Type.Optional(Type.String({minLength:1,maxLength:80}))},{additionalProperties:false}),{minItems:1,maxItems:30,description:'按 operations 累计结束位置分批，最后一个 end 等于操作总数。普通待办在相应批次传已登记的 itemId，宿主按当前稿回读结案；不要重复写已通过的批次。'}))
    const baseOp=formatting.parameters.properties.operations.items.properties
    const splitBoundary={paragraphIndex:Type.Integer({minimum:1}),expectedText:Type.String({minLength:1,maxLength:500}),columns:baseOp.columns}
    const sectionNumberRules=Type.Array(Type.Object({index:Type.Integer({minimum:0}),
      format:Type.Union(sectionNumberFormats.map(value=>Type.Literal(value))),
      start:Type.Optional(Type.Integer({minimum:1,maximum:32767})),alignment:Type.Optional(Type.Literal('center')),
    },{additionalProperties:false}),{minItems:1,maxItems:100})
    documentTools.push({name:'apply_full_format',label:'全文格式校排',executionMode:'sequential',
      description:'一次提交用户明确要求的角色格式与已有结构操作。段落不传索引；宿主固定范围、只写差异并回读。页面/页码使用从 0 开始的现有分节索引；只用 sections 视图确认边界，不能猜。tocLevels 仅刷新现有原生目录。请求明确允许单分节时保持原设置，传 singleSectionFallback 标记对应条件。未指定范围保留；不支持的明确需求传 unresolved；归类不明时仅按用户授权传 skipUncertain。已锁定计划仅传 revision。',
      parameters:Type.Object({revision:Type.Integer({minimum:1}),rules:Type.Optional(Type.Array(Type.Object({
        role:Type.Union(fullFormatRoles.map(role=>Type.Literal(role))),font:baseOp.font,paragraph:baseOp.paragraph,
      },{additionalProperties:false}),{minItems:1,maxItems:fullFormatRoles.length})),skipUncertain:Type.Optional(Type.Boolean()),
      splitInlineAbstracts:Type.Optional(Type.Boolean({description:'仅当宿主确认用户明确授权时，将同段摘要标题与正文拆成两个段落，保留原字词和标点。'})),
      structure:Type.Optional(Type.Object({tocLevels:Type.Optional(Type.Integer({minimum:1,maximum:4})),
        page:Type.Optional(Type.Object({sectionIndices:Type.Array(Type.Integer({minimum:0}),{minItems:1}),page:baseOp.page,margins:baseOp.margins,columns:baseOp.columns},{additionalProperties:false})),
        splitSection:Type.Optional(Type.Object(splitBoundary,{additionalProperties:false,description:'仅用户明确许可在所引完整段落前插入下一页分节符；不能与现有节页面或页码规则同批。'})),
        pageNumbers:Type.Optional(sectionNumberRules),singleSectionFallback:Type.Optional(Type.Array(Type.Union([Type.Literal('page'),Type.Literal('page-numbers')]),{minItems:1,maxItems:2,uniqueItems:true})),
        tables:Type.Optional(Type.Array(Type.Object(tableSelection,{additionalProperties:false}),{minItems:1,maxItems:32,description:'指定表格边框及表头底纹。索引从当前 tables 视图获得。'})),
      },{additionalProperties:false})),
      unresolved:Type.Optional(Type.Array(Type.String({minLength:1,maxLength:250}),{maxItems:12}))},{additionalProperties:false}),
      execute:async (_call,args)=>{
        const full=taskChecklists.get(id)?.full
        if(!full)throw problem('当前不是明确的全文格式任务',409)
        if(!full.state.manifest)assertFullRuleValues(taskChecklists.get(id).authorizationText,args.rules)
        return textResult(await full.execute(args))
      },
    })
    const generalOperation=formatting.parameters.properties.operations.items
    generalOperation.properties.scope=Type.Union(generalOperation.properties.scope.anyOf.filter(value=>!['ensurePageNumbers','fitTableWidth'].includes(value.const)))
    formatting.parameters.properties.operations.items=Type.Union([generalOperation,Type.Object({scope:Type.Literal('ensurePageNumbers')},{additionalProperties:false}),Type.Object({scope:Type.Literal('fitTableWidth'),tableIndex:Type.Integer({minimum:0}),columnRatios:Type.Optional(Type.Array(Type.Number({exclusiveMinimum:0,maximum:100}),{minItems:2,maxItems:20}))},{additionalProperties:false})])
    formatting.parameters.properties.operations.items.anyOf.push(Type.Object({scope:Type.Literal('tableAppearance'),...tableSelection},{additionalProperties:false,description:'独立提交目标表格的边框与表头底纹。tableIndex 取当前 inspect_document.tables 的索引。'}))
    formatting.parameters.properties.operations.items.anyOf.push(Type.Object({scope:Type.Literal('splitSection'),...splitBoundary},{additionalProperties:false,description:'在明确授权的段落前插入下一页分节，独立提交；保留原节前半段及相邻节设置。'}))
    formatting.parameters.properties.operations.items.anyOf.push(Type.Object({scope:Type.Literal('notes'),
      kind:Type.Union(noteKinds.map(kind=>Type.Literal(kind))),
      noteId:Type.Optional(Type.String({pattern:noteIdPattern,description:'从当前 notes 视图读取的内部 ID；不能与 noteText 同传。'})),
      noteText:Type.Optional(Type.String({minLength:1,maxLength:noteTextLimit,description:'用户引用的单行原文片段，按字面匹配唯一一条注释；不能与 noteId 同传。'})),
      font:Type.Optional(Type.Pick(baseOp.font,noteFontKeys,{additionalProperties:false,minProperties:1})),
      paragraph:Type.Optional(Type.Pick(baseOp.paragraph,noteParagraphKeys,{additionalProperties:false,minProperties:1})),
    },{additionalProperties:false,description:'独立格式化指定类型的普通注释正文；noteId 或 noteText 仅选一条，两者均省略才是整类。保留编号、引用和分隔线。'}))
    formatting.parameters.properties.operations.items.anyOf.push(Type.Object({scope:Type.Literal('floatingObjects'),
      objectIndices:Type.Array(Type.Integer({minimum:0}),{minItems:1,maxItems:1}),objectLayout:Type.Literal('rightSquare'),
      expectedName:Type.String({minLength:1,maxLength:160}),
    },{additionalProperties:false,description:'指定正文浮动图片在版心右侧四周环绕；单独提交，名称必须与当前 floatingObjects 中的原名一致。'}))
    formatting.parameters.properties.operations.items.anyOf.push(Type.Object({scope:Type.Literal('floatingObjects'),
      objectIndices:Type.Array(Type.Integer({minimum:0}),{minItems:1,maxItems:1}),objectLayout:Type.Literal('resizeToWidth'),
      expectedName:Type.String({minLength:1,maxLength:160}),widthEmu:Type.Integer({minimum:1,maximum:2147483647}),
    },{additionalProperties:false,description:'已在正文右侧且四周型环绕的具名浮动图片；按指定宽度等比缩放，1 厘米 = 360000 EMU，不修改定位和环绕。'}))
    formatting.parameters.properties.operations.items.anyOf.push(Type.Object({scope:Type.Literal('floatingObjects'),
      objectIndices:Type.Array(Type.Integer({minimum:0}),{minItems:1,maxItems:1}),objectLayout:Type.Literal('topBottom'),
      expectedName:Type.String({minLength:1,maxLength:160}),
    },{additionalProperties:false,description:'具名浮动图片的上下型环绕；只改环绕，保留锚点、定位和尺寸。'}))
    documentTools.push({ name:'apply_local_format',label:'应用指定局部格式',description:'只应用宿主按本次用户原文锁定的对象和格式。已符合时只回读，不修改。',executionMode:'sequential',
      parameters:Type.Object({revision:Type.Integer({minimum:1})},{additionalProperties:false}),
      async execute(_call,{revision},signal){
        const active=taskChecklists.get(id), requirement=active?.local
        if(!requirement?.operation || active.resumeReadOnly) throw problem('局部目标或格式未获授权，未修改。',422)
        const before=await active.verifyLocal(revision)
        if(before.passed) return textResult({revision,affected:0,writeOutcome:'already-satisfied',proof:before})
        signal?.throwIfAborted()
        const result=await store.apply(id,revision,[requirement.operation],signal)
        const proof=await active.verifyLocal(result.document.revision)
        return textResult({revision:result.document.revision,affected:result.affected,writeOutcome:result.hasChanges?'saved':proof.passed?'already-satisfied':'unchanged',proof,validation:result.validation})
      }})
    documentTools.push({
      name: 'verify_formatting', label: '回读指定格式',
      description:'按当前任务的清单 ID 回读工作稿，不写文档。普通待办需要提交时的批次关联；未关联只报告缺证据。省略 IDs 查询当前清单。',
      parameters:Type.Object({revision:Type.Integer({minimum:1}),ids:Type.Optional(Type.Array(Type.String({minLength:1,maxLength:80}),{minItems:1,maxItems:60}))},{additionalProperties:false}),
      async execute(_call,{revision,ids}){
        const active=taskChecklists.get(id)
        if(!active || (await store.metadata(id)).revision!==revision)throw problem('当前稿版本已变化，请重新读取。',409)
        const ordinary=await active.verifyRequirements(revision)
        const structural=await active.readAudit(revision)
        if(ids?.some(id=>!active.checklist.items.some(item=>item.id===id))) throw problem('要求 ID 不在当前任务清单中，请先读取清单。',422)
        const batches=await active.readFormatChecklist(revision)
        const proofs=[...ordinary.map(p=>({...p,id:p.requirementId})),...structural,...batches]
        const reported=new Set(proofs.map(p=>p.id))
        for(const item of active.checklist.items) if(!reported.has(item.id)) proofs.push({id:item.id,revision,passed:false,
          reason:item.host?(item.reason || '当前稿没有此项的可用属性证据。'):'此待办没有在提交时关联格式批次，不能用其他操作的回执结案。'})
        const selected=ids?proofs.filter(proof=>ids.includes(proof.id)):proofs
        const plans=await active.readSavedPlans(revision)
        return textResult({revision,proofs:selected,proofSummary:selected.map(({id,passed,checks,checked,reason})=>({id,passed,checked:checked??checks?.length,reason})),
          savedBatchChecks:plans.slice(-12).map(plan=>({revision:plan.verifiedRevision??plan.currentRevision,passed:plan.audit?.planTargetsVerified===true,
            checked:plan.audit?.checked??0,steps:plan.steps.slice(0,30).map(({label,state,itemId})=>({label,state,itemId}))})),visualVerified:false})
      },
    })
    documentTools.push({
      name: 'set_header_footer', label: '设置页眉页脚', executionMode: 'sequential',
      description: '设置页眉页脚。编辑内容需提供sectionIndices、kind、variant，分节索引从0开始。仅在用户要求替换时传单行text，复杂内容请仅调整格式。可单独或同时设置titlePage（首页不同）、evenAndOddHeaders（整份文档奇偶页不同）、headerDistanceTwips和footerDistanceTwips（以twips计，20 twips等于1磅）。写入首页或偶数页内容不会自动打开开关，用户明确要求显示时应同时设为true。先用inspect_document的sections视图核对目标。最终页面效果需验收。',
      parameters: Type.Object({
        revision: Type.Integer({minimum:1}),
        sectionIndices: Type.Array(Type.Integer({minimum:0}), {minItems:1}),
        kind: Type.Optional(Type.Union([Type.Literal('header'), Type.Literal('footer')])),
        variant: Type.Optional(Type.Union(['default','first','even'].map(v=>Type.Literal(v)))),
        titlePage: Type.Optional(Type.Boolean()),
        evenAndOddHeaders: Type.Optional(Type.Boolean()),
        headerDistanceTwips: Type.Optional(Type.Integer({minimum:0,maximum:31680})),
        footerDistanceTwips: Type.Optional(Type.Integer({minimum:0,maximum:31680})),
        text: Type.Optional(Type.String({minLength:1,maxLength:2000})),
        alignment: Type.Optional(Type.Union(['Left','Centered','Right'].map(v=>Type.Literal(v)))),
        font: Type.Optional(Type.Object({
          name: Type.Optional(Type.String({minLength:1})),
          size: Type.Optional(Type.Number({minimum:1,maximum:200})),
          bold: Type.Optional(Type.Boolean()), italic: Type.Optional(Type.Boolean()),
        }, {additionalProperties:false})),
      }, {additionalProperties:false}),
      async execute(_call, {revision,...args}, signal) {
        const result = await store.apply(id, revision, [{scope:'headerFooter',...args}], signal)
        return textResult({revision:result.document.revision,affected:result.affected,validation:result.validation,visualVerified:false})
      },
    })
    documentTools.push({
      name: 'set_section_page_numbers', label: '设置分节页码', executionMode: 'sequential',
      description: '设置明确的现有分节。先用 sections 视图定位，index 从0开始；hidden 隐藏原生页脚页码，decimal/upperRoman/lowerRoman 选择数字格式，start 可指定起点，省略表示续编，alignment=center 居中独立 PAGE 域。不会新增分节，也不核验实际页码。',
      parameters: Type.Object({revision:Type.Integer({minimum:1}),sections:sectionNumberRules},{additionalProperties:false}),
      async execute(_call, {revision, sections}, signal) {
        const locked = taskChecklists.get(id)?.pageRules ?? []
        const rules = sections.map(rule=>locked.some(item=>item.index===rule.index&&item.startOnly) ? {...rule,startOnly:true} : rule)
        const result = await store.apply(id, revision, [{scope:'sectionPageNumbers', sections:rules}], signal)
        return textResult({ revision: result.document.revision, affected: result.affected, validation: result.validation, visualVerified: false })
      },
    })
    const executeBatches=async(args,signal)=>{
        if(args.steps.some(step=>step.operations.some(op=>op.scope==='splitSection')))throw problem('新增分节请独立调用 apply_formatting，保存后重读分节索引',422)
        if(args.steps.some(step=>step.operations.some(op=>op.scope==='notes')))throw problem('注释格式请按脚注或尾注独立调用 apply_formatting',422)
        const reports=taskPlans.get(id)||[];taskPlans.set(id,reports)
        const slot=reports.length
        let checkpointRevision
        const report=await executeFormatPlan(store,id,args.revision,args.steps,signal,async(progress,operations)=>{
          reports[slot]={...structuredClone(progress),operations}
          const boundCommit=progress.steps.some(step=>step.itemId&&step.state==='committed'&&step.revision===progress.currentRevision)
          if (progress.state==='running' && checkpointRevision!==progress.currentRevision && (boundCommit || progress.currentRevision===args.revision && progress.steps[0].state==='running')) {
            await taskChecklists.get(id)?.persist()
            checkpointRevision=progress.currentRevision
          }
          const audit=progress.audit
          planListeners.get(id)?.({planIndex:slot,...progress,audit:audit && {...audit,checks:audit.checks?.slice(0,30),verifiedTargets:audit.verifiedTargets?.slice(0,30),failures:audit.failures?.slice(0,30),failedTargets:audit.failedTargets?.slice(0,30),unsupported:audit.unsupported?.slice(0,30)}})
        })
        await taskChecklists.get(id)?.persist()
        return {...textResult(report),auditSteps:reports[slot].operations,...(report.state==='partial'?{isError:true}:{})}
    }
    const applyOnce=formatting.execute
    formatting.execute=async(call,args,signal)=>{
      if(!args.batches)return applyOnce(call,args,signal)
      let start=0
      const steps=args.batches.map(({end,label,itemId})=>{
        if(end<=start||end>args.operations.length)throw problem('分批结束位置必须严格递增且不超出操作数量。',422)
        const operations=args.operations.slice(start,end);start=end;return {label,operations,itemId}
      })
      if(start!==args.operations.length)throw problem('分批范围必须覆盖全部操作。',422)
      assertBatchValues(steps)
      assertFormatBindings(steps,taskChecklists.get(id)?.checklist,taskPlans.get(id))
      return executeBatches({revision:args.revision,steps},signal)
    }
    documentTools.push({name:'normalize_caption_layout',label:'规范已有题注布局',description:'用户要求已有图表题注规范排版时使用。只将结构与关联明确的浮动题注移入正文流，保留受阻对象；重读后按指定字体居中格式化独立题注候选。不新增题名、不改编号，不保证自动编号域。返回未处理对象，不能称全部题注完成。',
      parameters:Type.Object({revision:Type.Integer({minimum:1}),numbering:Type.Optional(Type.Union([Type.Literal('preserve'),Type.Literal('sequence')],{description:'仅用户要求真实自动编号时使用sequence；保留当前编号，断档或冲突拒绝。默认保留现有编号。'})),font:Type.Object({name:Type.String({minLength:1,maxLength:100}),latinName:Type.Optional(Type.String({minLength:1,maxLength:100})),size:Type.Number({minimum:1,maximum:200})},{additionalProperties:false})},{additionalProperties:false}),
      execute:async(_call,args,signal)=>{
        let revision=args.revision
        if((await store.metadata(id)).revision!==revision)throw problem('文档版本已变化',409)
        let data=await readInspection(await store.bytes(id,revision))
        const move=requestAllows(taskChecklists.get(id)?.authorizationText??'',/(?:题注.*移入|将.*题注.*移入).*(?:正文流|文档流)/u)
        const safe=move?data.floatingObjects.filter(o=>o.textBoxCount&&o.flowCapability.supported&&o.flowCapability.mode==='captionInFlow'):[]
        if(safe.length){const result=await store.apply(id,revision,[{scope:'floatingObjects',objectIndices:safe.map(o=>o.objectIndex),objectLayout:'captionInFlow'}],signal);revision=result.document.revision;data=await readInspection(await store.bytes(id,revision))}
        const eligible=data.captions.filter(c=>c.kind!=='unknown'&&(c.associationVerified||c.style==='Caption'||c.numbering==='sequence-field'))
        const indices=eligible.map(c=>c.index)
        if(indices.length){
          const operations=['figure','table'].map(kind=>({kind,indices:eligible.filter(c=>c.kind===kind).map(c=>c.index)})).filter(group=>group.indices.length).map(group=>({scope:'indices',indices:group.indices,font:args.font,paragraph:{alignment:'Centered',firstLineIndent:0,leftIndent:0,rightIndent:0,keepLines:true,keepNext:group.kind==='table'}}))
          if(operations.length){const result=await store.apply(id,revision,operations,signal);revision=result.document.revision}
        }
        let numberingResult='preserved'
        if(args.numbering==='sequence'&&requestAllows(taskChecklists.get(id)?.authorizationText??'',/自动编号|SEQ/iu)){
          const manual=eligible.filter(c=>c.numbering!=='sequence-field').map(c=>c.index)
          if(manual.length){
            try{const result=await store.apply(id,revision,[{scope:'convertCaptions',indices:manual}],signal);revision=result.document.revision;numberingResult='converted'}
            catch(error){if(error.status!==422)throw error;numberingResult=error.message}
          }
        }
        return textResult({revision,numberingResult,unconfirmedCandidates:data.captions.filter(c=>!indices.includes(c.index)).map(c=>({index:c.index,text:c.text})),converted:safe.length,formatted:indices.length,blocked:data.floatingObjects.filter(o=>o.textBoxCount&&!o.flowCapability.supported).map(o=>({objectIndex:o.objectIndex,reason:o.flowCapability.reason})),requirementsVerified:false,visualVerified:false})
      }})
    documentTools.push({name:'update_native_toc',label:'生成或更新目录',description:'先完成正文标题和布局。已有原生 TOC 或可核实的 WPS 链接目录用 refresh；后者绑定页码域，并在指定较低级数时仅移除可安全识别的超出级数条目，不补造条目。手工目录用 replace 并提供连续条目 indices（不含标题）；没有目录用 insert 和 paragraphIndex。保存后重新读取段落索引。域结构通过不代表页码准确。',
      parameters:Type.Object({revision:Type.Integer({minimum:1}),mode:Type.Union([Type.Literal('insert'),Type.Literal('replace'),Type.Literal('refresh')]),levels:Type.Optional(Type.Integer({minimum:1,maximum:4,description:'明确要求四级目录时传 4；刷新不传则保留已有级数'})),indices:Type.Optional(Type.Array(Type.Integer({minimum:0}),{minItems:1,maxItems:100})),paragraphIndex:Type.Optional(Type.Integer({minimum:0}))},{additionalProperties:false}),
      async execute(_call,args,signal) {
        const result = await executeNativeToc(store,id,args,signal)
        const task = taskChecklists.get(id)
        if (task && args.mode==='refresh') await task.recordTocRefresh(result.revision)
        return textResult(result)
      }})
    documentTools.push({name:'normalize_toc_layout',label:'规范目录布局',description:'分离混合目录标题并按指定字体居中；按所在分节版心设置原生目录条目右对齐页码和点引导线。保留目录域和文字，不重算页码；非标准条目需检查。',
      parameters:Type.Object({revision:Type.Integer({minimum:1}),font:Type.Object({name:Type.String({minLength:1,maxLength:100}),size:Type.Number({minimum:1,maximum:200}),bold:Type.Optional(Type.Boolean())},{additionalProperties:false})},{additionalProperties:false}),
      execute:async(_call,args,signal)=>{
        let revision=args.revision
        if((await store.metadata(id)).revision!==revision)throw problem('文档版本已变化',409)
        const tocBytes=await store.bytes(id,revision)
        if(!hasNativeToc(tocBytes))throw problem('未找到真实 TOC 目录域；请调用 update_native_toc 生成目录，或把手工条目转换为正式目录。',422)
        let data=await readInspection(tocBytes)
        const mixed=requestAllows(taskChecklists.get(id)?.authorizationText??'',/(?:拆分|分离).*(?:目录标题)|目录标题.*(?:拆分|分离)/u)?data.layoutRisks.mixedTocTitleIndices||[]:[]
        if(mixed.length){
          const result=await store.apply(id,revision,[{scope:'tocTitle',indices:mixed}],signal)
          revision=result.document.revision
          data=await readInspection(await store.bytes(id,revision))
        }
        const indices=data.paragraphs.filter(p=>p.tableNestingLevel===0&&/^(目录|目\s+录|contents|table of contents)$/i.test(p.text.trim())).map(p=>p.index)
        if(indices.length){
          const result=await store.apply(id,revision,[{scope:'indices',indices,font:args.font,paragraph:{alignment:'Centered',firstLineIndent:0,leftIndent:0,rightIndent:0,keepNext:true,keepLines:true}}],signal)
          revision=result.document.revision
        }
        const entries=await store.apply(id,revision,[{scope:'tocEntries'}],signal)
        revision=entries.document.revision
        return textResult({revision,separated:mixed.length,formatted:indices.length,formattedEntries:entries.affected,validation:entries.validation,pageNumbersRecalculated:false,visualVerified:false,requirementsVerified:false})
      }})
    documentTools.push({name:'convert_tabular_text',label:'将分列文字转为表格',description:'用户要求整理全文/排版且已确认连续Tab段落表达同一张表时使用；明确禁止结构变化或含义不明时不得转换。2–100个连续顶层纯文字段落、每行2–8列且列数相同；保留文字和字符格式，转为真实表格，各列独立换行；识别出的分析表、指标表会在同一次提交中完成分类排版。拒绝目录、域、书签、图片等复杂内容。完成后重新读取段落索引。',
      parameters:Type.Object({revision:Type.Integer({minimum:1}),indices:Type.Array(Type.Integer({minimum:0}),{minItems:2,maxItems:100})},{additionalProperties:false}),
      execute:async(_call,args,signal)=>{
        const threeLine=requestsThreeLineTables(taskChecklists.get(id)?.authorizationText??'')
        const result=await store.apply(id,args.revision,[{scope:'tabularText',indices:args.indices,...(threeLine&&{threeLine})}],signal)
        return textResult({revision:result.document.revision,affected:result.affected,validation:result.validation,requiresReread:true,visualVerified:false})
      }})
    documentTools.push({name:'update_task_checklist',label:'补充待办或问题',description:'只登记用户原文中的未覆盖要求、阻塞或待确认问题。宿主独立结案。',
      parameters:Type.Object({items:Type.Optional(Type.Array(Type.Object({id:Type.String({minLength:1,maxLength:80}),label:Type.String({minLength:1,maxLength:160}),state:Type.Union(['pending','awaitingVerification','addressed','blocked','needsDecision','notApplicable'].map(v=>Type.Literal(v))),revision:Type.Optional(Type.Integer({minimum:1})),reason:Type.Optional(Type.String({maxLength:2000})),evidenceId:Type.Optional(Type.String({maxLength:160})),target:Type.Optional(Type.String({maxLength:300})),question:Type.Optional(Type.String({maxLength:500}))},{additionalProperties:false}),{minItems:1,maxItems:60}))},{additionalProperties:false}),
      execute:async(_call,args)=>{
        const active=taskChecklists.get(id)
        if(!active)throw problem('没有运行中的任务',409)
        const revision=(await store.metadata(id)).revision
        if(args.items) {
          await active.verifyRequirements(revision)
          const structural=await active.readAudit(revision)
          const bound=new Set(boundFormatSteps(taskPlans.get(id)||[]).map(step=>step.itemId))
          const updates=args.items.filter(item=>{
            const existing=active.checklist.items.find(entry=>entry.id===item.id)
            if(bound.has(item.id)) return false
            const owned=existing?.host&&existing
            if(owned && (owned.proof?.passed || structural.some(check=>check.id===item.id&&check.passed)))return false
            if(owned || ['addressed','notApplicable'].includes(item.state)) throw problem('只有宿主当前稿回读可关闭任务项；模型只能补充待办或报告原因。',422)
            return true
          })
          if(updates.length) updateChecklist(active.checklist,updates,revision,active.evidence)
        }
        await active.persist()
        return textResult({revision,...active.checklist, requestCount:active.requests.length,
          items:active.checklist.items.map(({evidence,...item})=>item),
          toolFailures:active.evidence.filter(entry=>entry.isError),
          toolEvidence:active.evidence.filter(entry=>!entry.isError && entry.revision===revision).map(({auditSteps,auditTargetHash,targets,...entry})=>({...entry,targets:targets.slice(0,30),targetCount:targets.length})),
          requirementsVerified:false,visualVerified:false})
      }})
    documentTools.push({
      name: 'apply_layout_template',
      label: '应用排版模板',
      description: '选用模板时使用。先读取文档，全文用 document，只排某章用 chapter 和该章一级标题索引。宿主已锁定范围时不传 scope。skip 仅用于用户明确要求跳过的规则。uncertain 可暂缓正文候选中疑似标题或封面的段落。范围歧义或格式值冲突时传具体 question。格式按任务快照执行。',
      executionMode: 'sequential',
      parameters: Type.Object({
        revision: Type.Integer({ minimum: 1 }),
        scope: Type.Optional(Type.Union([
          Type.Object({ kind: Type.Literal('document') }, { additionalProperties: false }),
          Type.Object({ kind: Type.Literal('chapter'), index: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
        ])),
        skip: Type.Optional(Type.Array(Type.Union(templateToolRuleIds.map(key => Type.Literal(key))), {
          maxItems: templateToolRuleIds.length, uniqueItems: true,
        })),
        uncertain: Type.Optional(Type.Array(Type.Integer({ minimum: 0 }), { maxItems: 200, uniqueItems: true })),
        question: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
      }, { additionalProperties: false }),
      execute: async (_call, args, signal) => {
        const active = taskChecklists.get(id)
        if (!active?.template) throw problem('当前任务没有选用模板', 409)
        return textResult(await applyLayoutTemplate({
          store, id, revision: args.revision, args, signal, application: active.template,
          persist: async () => {
            templateChecklist(active.template, active.checklist, (await store.metadata(id)).revision)
            await active.persist()
          },
          progress: report => planListeners.get(id)?.(report),
        }))
      },
    })
    documentTools.push({
      name:'read_task_report', label:'分页读取任务报告', description:'读取超出单次预算的报告。用 reportId 和 nextOffset 续读；不会重新核验或修改文档。',
      parameters:Type.Object({reportId:Type.String({maxLength:36}),offset:Type.Optional(Type.Integer({minimum:0}))},{additionalProperties:false}),
      execute:async (_call,{reportId,offset})=>{
        const active=taskChecklists.get(id)
        if (!active) throw problem('没有运行中的任务',409)
        return textResult(active.pages.read(reportId,offset))
      },
    }, {
      name:'read_task_request', label:'读取任务要求与清单', description:'传 index 读取本任务原文或补充（0 是原始要求）。不传 index 则按 offset 分页读取宿主任务清单。本工具只读。',
      parameters:Type.Object({index:Type.Optional(Type.Integer({minimum:0})),offset:Type.Optional(Type.Integer({minimum:0}))},{additionalProperties:false}),
      execute:async (_call,{index,offset=0})=>{
        const active=taskChecklists.get(id)
        if (!active) throw problem('没有运行中的任务',409)
        const {requests,checklist,currentRevision:revision}=active
        if (index!==undefined) {
          if (index>=requests.length) throw problem('任务要求索引无效',422)
          return textResult({index,requestCount:requests.length,request:requests[index]})
        }
        const items=taskChecklistPage(checklist,offset)
        return textResult({revision,requestCount:requests.length,total:checklist.items.length,offset,items,
          nextOffset:items.length && offset+items.length<checklist.items.length ? offset+items.length : null})
      },
    })
    return documentTools.map(tool => wrapDocumentTool(tool, {store,id,readInspection,getTask:()=>taskChecklists.get(id)}))
  }

  return makeTools
}
