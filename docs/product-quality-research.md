# Pi DOCX Studio 产品质量调研与改造结论

整理日期为 2026 年 11 月 29 日。

## 一、结论

Pi DOCX Studio 的目标是做成**通用 DOCX 格式处理工具**。用户可以指定局部修改，也可以对报告、合同、论文等整篇套用样板。交付标准是下载的文件符合明确要求、保留原有内容和结构，并能在目标编辑器中直接使用。

目前已有可用的 OOXML 读取、写入、回读和版本管理。主要缺口出现在完整链路上。同一个格式要求可能因请求句式、任务模式或表头文字不同，得到不同的执行和验收机会。部分能力在内核可以完成，实际任务却可能没有执行。下一步优先用真实失败稿验收整个流程，再依据失败环节收拢代码。暂沿用 EigenPal 编辑器和服务端 OOXML 内核，换引擎需要对照证据。

## 二、已复现的问题

| 问题 | 实际观察 | 证据边界 |
| --- | --- | --- |
| 两组数据转三线表漏做 | 历史任务以 `no-progress` 停止，保存稿为 0 张表。两组数据在当前权限层均获准转换。留存会话记录中未发现该转换工具的调用。 | 修复后用历史起点稿复跑隔离聊天及下载 API。模拟模型未调用转换工具，宿主完成两张 7 行 3 列的原生三线表，保存稿回读和页眉页脚保全检查通过。 |
| 工具注册依赖请求句式 | “把分列文字转成表格”会开放转换工具。“将这几行数据表格化”和“用 Word 表格呈现这几行数据”在对照实验中均未开放。 | 已复现普通任务工具注册的差异。 |
| 表头字面决定是否纳入验收 | “问题／形成原因／影响”有验收目标。“存在问题／原因分析／主要影响”和“项目／数量／备注”均无验收目标。三种夹具直接调用内核都能生成原生三线表。 | 已复现目标识别和写入能力的范围不一致。 |
| 声明由多个模块分别定位 | 把“学位论文原创性声明”改成“学位论文独创性声明”，覆盖清单识别不到，参考稿模块仍能定位同一区域。 | 已复现相同对象在两个模块里的识别差异。 |
| 样板存在未决规则 | 真实长稿的任务中有 19 项已处理，1 项待确认。重新提取仓库样板，正文区域读到 11.5 和 12 磅，现有目录使用链接域，提取器未得到可执行的原生目录规则。 | 已复现规则缺口。字号应结合用户要求判断，目录最终页码仍取决于目标编辑器的布局与域更新。 |
| 合并表头需要正确范围 | 真实表格按一行表头写底纹，被纵向合并保护拒绝。指定前两行为表头后成功，第三行底纹未受影响。 | 验证了结构保护与写入结果。实际跨页表现仍需打开导出稿检查。 |

相关实现见 [工具注册与授权](../server/document-tool-policy.mjs)、[结构目标与验收](../server/document/tasks/structural-audit.mjs)、[文本转表格](../server/document/tables/text-conversion.mjs)、[表格推荐规则](../server/document/tables/table-recommendation.mjs)、[文档覆盖清单](../server/document/front-matter/coverage.mjs)、[参考区域定位](../server/document/front-matter/reference-cover.mjs)和[样板规则提取](../server/document/templates/template-extract.mjs)。

现有测试证明了部分能力。此前运行的 Skills、样板边界、OOXML 读取、参考封面和目录等专项测试共通过 38 项。另一轮表格、任务推进及 Agent API 测试通过 41 项。两轮范围有所不同，不能合计为独立用例数。真实任务对照依旧是判断成品质量所需的证据。

## 三、代码组织审查

改造前，`server/document` 的 83 个 `.mjs` 文件全在同一层。按当时工作区的字面相对导入统计，目录内有 277 条直接依赖，`server` 顶层模块直接引用其中 41 个文件。该次扫描在目录内未发现循环依赖。统计包含未提交文件，覆盖静态导入、再导出和字面动态导入。下面记录改造前的调用关系。

| 优先级 | 边界问题 | 对维护和交付的影响 |
| --- | --- | --- |
| P1 | **通用结构读取混入模板规则和排版建议。** `inspect` 同时读取段落、表格、分节等 OOXML 事实，识别论文角色、结论性风险和表格排版建议，并在一份结果中返回。Worker、保存回读、模板和任务验收都调用它。 | 改动一种样板的角色规则或表格建议，会影响共用的检查结果和调用方。应把纯结构事实放在底层，角色识别及版式建议按任务调用。 [结构读取](../server/document/structure.mjs) · [Word 文档读取](../server/document/ooxml-reader.mjs) · [Worker](../server/document/document-worker.mjs) |
| P1 | **同一对象跨入口有多套目标和证据。** 表格边框已有共用写入器。普通任务从自然语言建结构目标，计划审核按操作回读，全文和模板各自组织子步骤和结果。任务审核的匹配逻辑与计划审核调用的属性核验函数有各自的入口。 | 一项表格能力在某入口通过，其他入口仍可能漏定位、漏修改或出现不同状态。对象能力应共用属性校验、写入及保存后回读。入口各自保留范围和规则来源，统一映射到同一操作。 [表格写入](../server/document/tables/native-table-borders.mjs) · [结构审核](../server/document/tasks/structural-audit.mjs) · [计划审核](../server/document/tasks/plan-audit.mjs) · [模板执行](../server/document/templates/layout-template-structure.mjs) |
| P1 | **写入入口承担过多职责。** `format.mjs` 直接依赖目录内 27 个模块。它按操作类型分发，也直接负责字符区间修改、段落格式、样式处理和部分回读。操作定义还散在工具参数、规则校验、执行分发和计划审核。 | 增加或修改一种操作时，要人工核对多个位置是否一致。应让各文档对象维护自己的操作和验证，在现有入口统一分发，沿用统一的版本校验、提交和保真保护。 [写入入口](../server/document/format.mjs) · [参数校验](../server/document/rules.mjs) · [提交边界](../server/document/workflow.mjs) |
| P2 | **外层可以直接触达多个内部职责。** 已有 `engine.mjs`，`api.mjs` 仍直接引用文档包、表格边线定义、任务意图、审计和模板执行模块。工具、任务、模板、存储和底层 OOXML 协议都位于同一目录。 | 单靠文件名难以知道应该从哪里调用一项能力。应明确每个模块的对外入口，HTTP 与 Agent 层通过任务服务调用文档能力。测试可按需覆盖内部模块。 [引擎入口](../server/engine.mjs) · [API 组装](../server/api.mjs) · [现有架构说明](architecture.md) |

### 目标边界和迁移标准

- **文档基础层**持有包、部件、引用、结构读取和版本的基础事实。按需读取段落、表格、分节、域等对象。
- **文档对象模块**按段落和样式、表格、分节与页眉页脚、目录与编号、图片与题注、封面与声明等现有能力归属。每个对象拥有可独立测试的定位、写入和回读入口。跨对象操作由任务层协调。
- **任务与模板层**负责请求解释、样板取值、授权、计划、进度和提交验收。底层模块只接收已定位的对象和明确的参数。
- **API 与 Agent 工具层**接收请求并展示结果，通过少量明确的应用入口接入。存储事务仍由现有 Store 与 Workflow 负责。

先迁移表格。让同一项表格修改从普通任务、全文和模板进入同一种操作，并使用同一个保存稿属性验证。增加同义表头、复杂合并和用户明确要求保留的对照。等三条链路可以复现相同结果，再删除被替代的派发或判断分支，然后按同样方法迁移封面声明、分节与目录。验收同时检查实际输出和依赖方向。基础读取应独立于具体模板策略，HTTP 与 Agent 接入通过明确入口调用文档能力。

## 四、公开调研支持的技术选择

| 对象 | 对项目的结论 |
| --- | --- |
| OOXML 标准与原生库 | DOCX 是由部件、内容类型和引用关系组成的包。样式、编号、页眉页脚、图像和批注均可能涉及正文之外的部件。优先在原包内按对象编辑，并回读关系和有效属性。微软 Open XML SDK 可做开发阶段的结构校验，docx4j 可作原生编辑对照。 [ECMA-376](https://ecma-international.org/publications-and-standards/standards/ecma-376/) · [Microsoft WordprocessingML 结构](https://learn.microsoft.com/en-us/office/open-xml/word/structure-of-a-wordprocessingml-document) · [Open XML SDK](https://github.com/dotnet/Open-XML-SDK) · [docx4j](https://github.com/plutext/docx4j) |
| 浏览器编辑器 | 当前项目用 EigenPal 2.33.0，服务端另有 OOXML 写入。评估时分别检查浏览器显示、可编辑范围和保存后保真。SuperDoc 可作备选对照，同时考虑其 AGPL 与商业授权。 [当前依赖](../package.json) · [EigenPal](https://github.com/eigenpal/docx-editor) · [SuperDoc](https://github.com/superdoc/docx-editor) |
| 模板工具 | Docxtemplater 和 docx-js Patcher 适用于预置字段的填充。Pandoc 的参考 DOCX 用于复用样式。任意旧稿套版仍需定位原稿对象、确认规则来源并保护现有结构。 [Docxtemplater](https://github.com/open-xml-templating/docxtemplater) · [docx-js Patcher](https://github.com/dolanmiu/docx/blob/master/docs/usage/patcher.md) · [Pandoc 参考文档](https://pandoc.org/MANUAL.html#option--reference-doc) |
| Agent Skills | 项目已有 10 个内置 Skills，加载器目前返回 `SKILL.md`。应按需提供操作示例、前后成品和验收案例。格式模板应存放有来源、范围和单位的可执行规则。 [Studio Skills](skills/README.md) · [Agent Skills 规范](https://agentskills.io/specification) · [Anthropic DOCX Skill](https://github.com/anthropics/skills/blob/main/skills/docx/SKILL.md) |
| 交付评测 | WordEval 用原稿、任务指令、参考稿和 Word 对象检查验证指定修改及无关内容的保留。其公开样本由程序生成，可补充对象级测试。组合版式仍需用自己的真实报告、合同和长文档验收。 [WordEval](https://microsoft.github.io/WordEval/) · [数据说明](https://github.com/microsoft/WordEval/blob/main/DATA_CARD.md) |

## 五、建议的产品主流程

1. **理解要求。** Agent 把自然语言整理为明确操作，并保留用户的约束和原话依据。Skills 提供操作示例、识别线索和验收条件。句式和同义词可辅助理解。
2. **定位并授权。** 通过选区、原生样式、分节、域、原文和关系定位对象。任务清单、套版和验收使用同一份定位结果。宿主核对操作授权、当前版本和对象范围。已识别且无歧义的目标进入执行。仅在缺失信息会影响交付时集中确认。
3. **执行并保护原稿结构。** 局部修改、全文排版、套样板共用写入能力。OOXML 内核负责有效属性、单位换算、分节和引用、原生列表、合并单元格与字段等规则。用户要求优先，模板提供具体字号、列宽和对齐等偏好。缺少依据的格式优先保留，并如实记录。
4. **回读实际导出的版本。** 检查每项要求是否落到正确对象、属性是否有效、范围外内容与依赖是否保留。必需项全部通过时标记完成。部分成功时保留可下载稿，并显示具体未决项和原因。原生目录结构、层级及最终页码应分别报告。 [现有导出入口](../src/composables/workspace-document-io.ts) · [Word 域更新](https://support.microsoft.com/en-us/word/update-fields)

论文、报告和合同组合使用同一套对象能力。正文和标题关注样式继承及中西文字体。封面、声明和签署页关注范围、图片与原有分节。表格关注网格、跨行跨列合并、表头和版心。目录与页码关注分节和原生域。公式、批注和修订需要保留内容与引用关系。

## 六、从重构到交付的实施计划

按通用 DOCX 产品规划首个交付版本，覆盖局部修改、全文排版、样板套用和下载。报告、合同和长文档是验收样本，产品能力按段落和样式、表格、分节与页眉页脚、目录与编号、图片与题注等对象定义。复杂结构优先保真。公开能力表逐项写明哪些属性能自动修改和验证，以及哪些结果需要用目标编辑器验收。

### 0. 建立能复测的发布基线

- 建立真实稿验收清单。每个案例记录原稿、用户指令、目标对象、预期属性、受保护内容、目标编辑器及验收结果。先录入三线表失败稿、含跨页表格的报告、含签署页和分节页脚的合同、含复杂封面声明与目录的长稿。
- 让同一原稿依次走无修改保存、直接提交明确操作、正常聊天与下载三条路径。记录导出版本、文件摘要、命中的目标及失败阶段。测量首个状态反馈和各处理阶段耗时，供后续对照。
- 本阶段完成条件是能稳定重放失败并定位到读取、执行、提交、导出或编辑器表现中的具体环节。已知的首个回归断言是实际下载的 DOCX 含两张原生三线表，每张 7 行 3 列，内容完整，原有标题和页脚保留。 [现有验证记录](verification.md) · [隔离测试约定](test-workspace-isolation.md)

### 1. 重构表格的完整链路

- 从 `structure.mjs` 的通用读取中明确表格的结构事实。表格能力自身负责定位、参数校验、写入和保存稿属性回读。先复用表格边框、底纹、宽度和转换实现，将普通任务、全文和模板接入同一套操作。
- Agent 提交结构化的操作和目标。宿主根据原请求、选区或样板范围、当前修订及目标结构校验。已经明确且获准的目标由宿主推进。关键词和表头用于识别和推荐，写入依据是用户范围和实际结构。候选不唯一时，保留该部分并说明缺失的信息。
- 本阶段完成条件是指令换说法、表头换同义表达、切换任务入口时，等价操作可以得到相同的表格内容与有效格式。合并范围冲突、过期修订和用户明确保留的表格有相应对照。通过后立即删除表格旧派发和重复的属性判断。 [操作校验](../server/document/rules.mjs) · [格式分发](../server/document/format.mjs)

### 2. 分对象迁移并收拢内部依赖

- 按段落与样式、分节与页眉页脚、目录与编号、图片与题注、封面与声明顺序迁移。每次完成一个对象的定位、写入、回读和迁移回归，再清理该对象的旧分支。按职责重新组织平铺模块。
- OOXML 基础代码只负责包、关系、部件和有效属性。文档对象模块只接收结构和明确参数。任务服务负责解释用户要求、选择对象和组装操作。HTTP 与 Agent 工具通过应用入口接入。由现有 Store 和 Workflow 统一执行版本锁、候选验证、原子提交和恢复。
- 本阶段完成条件是可从一个明确入口找到每项能力的实现和测试。基础读取无需加载论文角色、样板规则或任务工具。对照静态依赖和实际调用方，移除已失效的旧入口。历史任务记录和已保存文档仍能读取。 [结构读取](../server/document/structure.mjs) · [写入与提交](../server/document/workflow.mjs) · [工作稿恢复](../server/document/working-file.mjs)

### 3. 统一模板、Skills 和交付状态

- 模板保存可执行规则及其来源、作用范围和单位。用户明确要求优先。样板里同时出现两种字号时，保留缺乏依据的局部格式并继续处理确定项。必须统一字号或重建目录时，再一次性收集必要信息。
- 每个已交付的核心 Skill 提供适用范围、操作样例、预期输出和失败边界。Skill 中引用的案例通过现有加载机制扩展为按需可读。格式能力、工具定义、Skill 示例及验收用例一起更新。
- 统一展示任务阶段、已处理项、受阻项和待确认项。结果记录需求、目标、预期值、回读值和保存版本。导出保存稿时绑定已验证修订。必需项缺失时显示具体原因并提供已处理稿。失败、取消或续办时以最后成功提交的版本和证据继续。
- 本阶段完成条件是用户能直接看懂任务进行到哪里、下载哪一版及仍需处理哪些要求。测试取消续办、重复提交、手动保存后证据更新，以及编辑与 Agent 同时写入的保护。 [Skill 说明](skills/README.md) · [导出入口](../src/composables/workspace-document-io.ts) · [工作稿存储](../server/store.mjs)

### 4. 发布验收和清理

| 验收项 | 通过条件 |
| --- | --- |
| 工程检查 | `npm run check` 通过。它涵盖全套测试、DOCX 内核检查、Pi 源码检查、类型检查和构建。 |
| 正常使用链路 | 在隔离环境从工作台实际上传、提交任务、查看进度、下载并打开导出文件。普通、全文与模板入口各有通过的案例。真实模型与模拟模型的验证记录分别注明。 |
| 成品与保真 | 必需格式在下载稿中生效。报告表格、合同签署页、复杂封面和声明、分节与目录通过目标编辑器验收。受保护的文字、媒体、原生域和结构完整。 |
| 目录与页码 | 分别核对原生目录域、标题来源、分节页码设置和目标编辑器中的最终页码。若交付承诺包含准确页码，实际更新和验证结果纳入该案例。 |
| 稳定性与速度 | 用实际数据验证失败不会破坏已保存稿，重试与继续不会重复写入。对照基线记录长稿耗时和状态反馈。日常任务继续采用结构回读，版面抽验在开发阶段完成，部署保持无后台截图与 Docker 依赖。 |
| 清理与交接 | 已替代的工具、规则副本、执行分支和文档入口完成清理。安装、启动、模型配置、支持范围和恢复操作与实际版本一致。旧文档和既有任务状态通过兼容检查。 |

### 实施记录

- 三线表历史失败稿已用隔离聊天及下载 API 复跑。下载版本为 3，两张原生表均为 7 行 3 列，两个表格目标均通过保存稿回读，6 个页眉页脚部件逐字节保留。模型响应使用本地模拟。迁移后的下载稿在 LibreOffice 中排成 7 页，PDF 可读回两张表的 6 个表头。
- 应用层对已授权且唯一定位的分列数据补做遗漏的转换。目标识别和排版推荐共用表头匹配。同内容既有表格不能替代尚存的源数据，重复源数据进入待确认。表格盘点、布局、宽度、边框和目标匹配归入同一个目录。 [任务执行](../server/tabular-task.mjs) · [表格盘点](../server/document/tables/inspection.mjs)
- 覆盖清单和参考区域共用声明标题识别。签署区与分节边界仍由参考区域独立校验。 [声明标题](../server/document/front-matter/front-matter-roles.mjs)
- 表格请求带数据组序号时，宿主将序号绑定到已识别的目标。模型提交其他组时拒绝，未知分列数据可能干扰定位时保留原稿并提示确认。保存稿的列宽比例与计划审核复用写入舍入规则，精确线宽和底纹也使用同一套表格属性回读。 [表格目标](../server/document/tables/tabular-targets.mjs) · [列宽读写](../server/document/tables/table-width.mjs)
- 文档模块按表格、分节、样式、目录编号、对象、前置页、模板和任务归组。分节读写共用节点读取，无须加载全文结构盘点。 [分节节点](../server/document/sections/nodes.mjs) · [目录布局](project-layout.md)
- 结构读取与样板范围、版式诊断拆开。原生目录、链接目录和格式写入直接使用结构读取。 [结构读取](../server/document/structure-read.mjs) · [完整盘点](../server/document/structure.mjs)
- 表格、目录分节和交付核验的案例可从 `load_document_skill` 按需读取。一次性样板支持“小四”和“12 磅”等价的字号补充。 [Skills 使用说明](skills/README.md)
- 隔离 API 上的真实模型通过了普通表格任务、合同局部格式任务、全文格式任务及具有明确封面分节的样板任务。合成合同的目标段落居中，签署内容保留。全文报告标题和正文回读为 16、12 磅，原生表格保留。样板案例保持 22 磅的封面字号，标题与正文分别通过 16、12 磅核验。
- 隔离 Chrome 使用生产构建通过首页样板、手编保存、桌面和移动端下载、切换文档时按原请求版本下载等检查。
- 三份真实长稿离线复验通过 828/828、755/755、516/516 项结构与格式检查，保真检查通过。第一份恢复显示两条因旧链接缓存而丢失的目录页码，已在 LibreOffice 的导出版面复验。三个样本的目录链接分别为 76、38、25 条，分别保留 74、37、24 个旧显示值。实际页码准确性待验。 [长稿复验报告](../output/user-thesis-test/compatibility-0uSDbn/compatibility.json)
- 三份长稿均在 WPS 中成功打开并分页，分别为 50、40、57 页，每份识别出一个原生目录。WPS 更新目录页码后，三份分别有 52、32、6 个缓存值变化，其中原先空白的为 2、1、1 项。此次在只读副本内对照，导出文件仍保存原有缓存。遇到用户明确要求准确页码，现有任务清单会保留受阻项。
- 表格调整、分列文本转表格和目录制表位共用显式单栏版心宽度。保存稿检查验证表格总宽、网格宽度及合并单元格跨度；回归覆盖网格保持原样但单元格宽度被后续操作改坏的情况。 [窄版心回归](../test/tab-layout.test.mjs)
- 在隔离服务通过正式上传、真实模型聊天和按修订下载，复验两份公开 DOCX 附件。报告只改第一张表的首行底纹为 `#E7E6E6`，其余正文 XML 结构一致，LibreOffice 打开为 3 页且提取文字逐页一致。合同只改总标题字号为 20 磅，其余正文 XML 结构一致，LibreOffice 打开为 14 页，签署栏仍在第 8、12 页，提取字符总量一致，第 13、14 页附表的文字提取顺序有差异。两份任务都完成于修订 2，下载件 SHA-256 与该工作稿一致。报告约 0.1 秒返回首条流事件、37.6 秒完成。合同约 1.2 秒返回首条流事件、41.0 秒完成。此轮覆盖两项局部操作。 [报告模板来源](https://www.xjyt.gov.cn/zfxxgk/nianbao/20241/2026-01-06/12313.html) · [报告核验记录](../output/public-docx-a59bc2ee/report-live-1795969522376/report.json) · [采购合同来源](https://www.jiangmen.gov.cn/bmpd/jmsscjdglj/zwdt/tzgg/content/post_3522881.html) · [合同核验记录](../output/public-docx-a59bc2ee/contract-live-1795969776327/report.json)
- 合同回归覆盖段落序号与引用开头的交叉核对，以及保留原文字、换行和字体的附带要求。单独的执行与回读指令可与明确的字号操作合用。引用不符、字号约束冲突、模型选错段均阻止提交。 [局部授权回归](../test/document-agent-loop.test.mjs)
- `npm run check` 通过 357 项测试、DOCX 内核、Pi 检查、类型检查和生产构建。随后补充局部字体冲突与目录页码请求识别，重跑 API 47 项和任务清单 17 项均通过。再跑三份长稿时，分别通过 828、755、516 项格式及结构检查。明确要求目录页码与正文一致时，清单会记录该项，下载稿的实际页码重算和核对仍待完成。 [本轮长稿回读](../output/user-thesis-test/compatibility-z0I3LS/compatibility.json)
- Windows 临时源码副本使用 Node.js 24.19.0 完成根目录与 Pi 的锁定依赖安装、Pi 模型数据生成和生产构建。Chrome 在该构建上传约 10 MB 的真实长稿，约 7.4 秒出现可滚动的编辑区，跳到中段并滚轮操作约 0.6 秒。导出字节与上传文件一致。506 段合成稿格式 Worker 约 0.8 秒完成，服务主线程观测到最大计时器间隔约 23 毫秒。以上为本机单次测量。 [长稿浏览器记录](../output/user-thesis-test/compatibility-z0I3LS/browser-release-probe.json)
- WPS 在只读会话重算后，三份长稿共 139 条目录页码均与对应书签的分节页码相符，其中 90 条显示值与下载稿缓存不同。第一份另存探针涉及 22 个包部件，其中 21 个位于正文 XML 之外。记录用于确定准确页码与文档保真的验收条件。 [WPS 页码对照](../output/user-thesis-test/compatibility-z0I3LS/wps-pagination-audit.json)
- 另在三份本地验收副本中按重算值写回 90 条原生目录页码缓存。正文 XML 其余结构一致，其他包部件逐字节相同。WPS 重新打开副本后，76、38、25 条页码均与目标书签一致，再重算时无变化。这些副本通过离线验收步骤生成，Studio 通常的下载路径仍未自动执行页码重算。 [副本哈希与条目数](../output/user-thesis-test/compatibility-z0I3LS/toc-cache-artifacts.json) · [重开核对](../output/user-thesis-test/compatibility-z0I3LS/wps-final-reopen.json)
- 日常脚本目录已移除废弃的固定端口命令。旧首页和旧隔离服务的三个脚本移入历史归档。 [现行脚本入口](../scripts/README.md) · [历史脚本归档](archive/scripts/README.md)
- 清理后全量检查 357 项通过，生产构建通过。Windows 临时源码副本通过实际服务入口启动，首页、健康接口均返回 200，新工作区为空。
- 公开合同通过正式 API 真实模型执行全文校排。首轮下载发现第二组签署栏被误归为正文。修复后，全文与套版共用签署块识别，修订 2 的下载件只修改 17 个已识别正文段落的字号。两处签署块共 27 段及附件表格、分节保持原状，22 个非正文部件逐字节一致。LibreOffice 打开仍为 14 页，第二组签署栏却由原稿第 12 页同页变为分布在第 11、12 页，交付版式仍待验收。 [合同实际任务](../output/public-docx-a59bc2ee/contract-compound-live-1796003586343/report.json)
- 公开报告通过真实模型应用包含首行底纹和页脚对齐的样板。单张表格有跨过首行的纵向合并时，套版继续处理其他可修改的表格。修订 3 的下载件仅改第 1、3 张表的首行底纹，任务报告 2/3，第二张表及浮动文本框中的页码保持原状。LibreOffice 打开仍为 3 页，逐页提取文字一致。 [报告实际任务](../output/public-docx-a59bc2ee/report-compound-live-1796003758162/report.json)
- 全文签署区保护与样板逐表继续的回归通过。两项修复后全量检查 359 项通过，DOCX 内核、Pi 源码、类型检查和生产构建通过。 [全文回归](../test/full-format-api.test.mjs) · [表格回归](../test/table-appearance.test.mjs)
- 全文校排可按明确要求让各组签署栏保持同页。真实模型任务将 17 个正文段落统一为 12 磅，保存稿回读确认两组签署栏的分页属性。LibreOffice 中原稿与下载件均为 14 页，WPS 中均为 13 页。两款编辑器均确认两组签字栏分别完整落在第 8、12 页。签署块其余属性保持，非正文包部件逐字节一致。全量 359 项测试与生产构建通过。 [合同下载件](../output/public-docx-a59bc2ee/contract-compound-live-1796004720718/download.docx) · [签署栏核验](../output/public-docx-a59bc2ee/contract-compound-live-1796004720718/signature-layout-verification.json)
- 公开报告通过真实模型套版，修订 4 的下载件写入两个浮动页码分支的段落对齐属性，原有域、装饰短线和文本框位置通过保真对照。LibreOffice 三页的页码从距版心中心约 47.48 磅移到 0.1 磅以内。第 1、3 张表的首行底纹通过回读，第 2 张表的纵向合并跨过首行，任务显示待确认。全量 359 项测试和生产构建通过。 [报告下载件](../output/public-docx-a59bc2ee/report-compound-live-1796005267929/download.docx) · [报告任务结果](../output/public-docx-a59bc2ee/report-compound-live-1796005267929/report.json)
- 公开报告使用明确包含完整跨行合并单元格的样板规则，通过真实模型套版。修订 5 的任务回读确认三张表的底纹和页码对齐。正文 XML 只变化七个单元格底纹，首行以外两处属于同一个原生合并单元格。LibreOffice 打开仍为 3 页，确认第二张表的合并单元格完整着色。全量检查 359 项通过，随后补充聊天授权和续行验收，定向复跑 28 项通过。 [报告成品](../output/public-docx-a59bc2ee/report-compound-live-1796006102029/download.docx) · [底纹显示核对](../output/public-docx-a59bc2ee/report-compound-live-1796006102029/merge-layout-verification.json)
- 本地定稿命令对三份 Studio 保存稿逐条核对 WPS 页码与目标书签，绑定输入 SHA-256，仅回写原生目录页码结果。三份定稿分别通过 76、38、25 条页码的重开核对，WPS 页数为 50、40、57。第一份再次定稿时修改 0 条且文件哈希一致。 [命令说明](../scripts/README.md)
- Windows 生产构建以 Chrome 验证了 Studio「更新目录页码并导出」，包括桌面及窄视口。三份浏览器下载件分别核对 76、38、25 条目录页码，所有包部件与已验收的命令行定稿逐字节一致。最终独立构建的三次导出耗时约 10–15 秒，工作稿的修订和文件哈希通过比对。接口测试覆盖缺少修订号、修订不匹配和无原生目录。 [浏览器下载核验](../output/user-thesis-test/compatibility-z0I3LS/browser-toc-export/verification.json)

### 交付核对

| 改造项 | 当前实现与证据 |
| --- | --- |
| 运行约定 | 正式入口沿用 5173，停用的第二端口脚本退出日常目录。最终源码在 Windows 临时目录从锁文件安装，生成 Pi 数据后通过全量检查。 [启动说明](../README.md) |
| 结构读取与规则校验 | 分页属性从共享模块读取。依赖回归检查内核导入环及结构读取的依赖范围。 [共享属性](../shared/ooxml-format-properties.mjs) · [依赖回归](../test/architecture-boundaries.test.mjs) |
| 模板与文档处理 | 分开维护模板识别、范围、执行和回读。实际模板与全文下载件覆盖报告多表、浮动页码和合同签署块。 [模块职责](architecture.md) |
| HTTP 和工具 | HTTP 路由、工具工厂与调用权限独立，API 入口统一组装。 [HTTP 路由](../server/http-routes.mjs) · [工具授权](../server/document-tool-policy.mjs) |
| 前端工作稿 | 保存、导出和预览同步共用修订与编辑代次。Chrome 复测了首页模板、普通导出、独立定稿和移动端交互。 [工作稿读写](../src/composables/workspace-document-io.ts) |
| 操作校验 | 参数按操作校验，计划证据按目标回读。最终独立安装通过 360 项测试、DOCX 内核、Pi 源码、类型检查和生产构建。 [规则检查](../server/document/rules.mjs) · [计划回读](../server/document/tasks/plan-audit.mjs) |

交付范围为 Windows 本地 Studio。普通排版和下载使用现有 Node 服务。核验导出使用本地 WPS Office 和 PowerShell 7。原生目录要求完整页码域和唯一目标书签，受支持的链接目录在下载件中补齐页码域。页码回执对应 WPS 的实际分页。

### 2026-11-30 实际下载复验

- 去格式论文与学校样板通过实际上传、模型校排和核验导出。正文按用户确认使用 12 磅。同一份核验下载件在 WPS 为 74 页，在 LibreOffice 导出的 PDF 为 77 页。两款软件的中文封面、英文封面和声明均位于第 1、2、3 页。WPS 回执覆盖 71 条目录和 38 条图表清单。LibreOffice 重算后，71 条目录可见页码均与 PDF 跳转目标一致，38 条图表清单可见页码均与对应题注书签一致。本机 `Word.Application` 由 WPS 提供，独立 Microsoft Word 尚待复验。 [论文下载件](../output/root-delivery-20261130-120708/portable-directory-release/thesis.docx) · [WPS 回执](../output/root-delivery-20261130-120708/portable-directory-release/delivery-receipt.json) · [LibreOffice 目录](../output/root-delivery-20261130-120708/portable-directory-release/libreoffice-pdf-directory-audit.json) · [LibreOffice 图表清单](../output/root-delivery-20261130-120708/portable-directory-release/libreoffice-pdf-caption-audit.json)
- 带独立封面的报告和合同通过浏览器核验下载，WPS 与 LibreOffice 分别读到 4 页和 14 页。报告还通过了浏览器段落确认、续跑、预览同步及在同一工作区导出第 5 版的复验。 [报告](../output/root-delivery-20261130-120708/browser-release-verification/report.docx) · [合同](../output/root-delivery-20261130-120708/browser-release-verification/contract.docx) · [报告续跑回执](../output/root-delivery-20261130-120708/stores/report-resume-locked/8f8d293c-920e-4e3d-956a-1f7710af2199/last-delivery.json)
- 当前代码通过 378 项测试、DOCX 内核检查、Pi 源码检查、类型检查和生产构建。去格式论文一次真实浏览器运行约 172 秒完成校排并下载保存稿，核验定稿另计。长稿耗时仍需结合相同输入和模型条件评估。 [完整检查](../output/root-delivery-20261130-120708/portable-directory-release/npm-check-final.log) · [浏览器运行记录](../output/root-delivery-20261130-120708/stripped-template-spacers-release/outcome.json)
- 同一论文与样板的本地套版对照中，连续字符范围合批后耗时从 74.7 秒降到 54.3 秒，提交次数从 10 次降到 6 次。79 个 DOCX 包部件逐一比对一致，规则回读结果一致。新版真实浏览器运行约 179 秒完成校排并下载保存稿，模型请求阶段比上一次多耗时约 8.4 秒。该次浏览器核验下载超过测试脚本的 180 秒等待上限。用第 7 版直接走正式核验接口，两次均约 146.6 秒，74 页且 13 项核验全部通过。当前 Node 检查为 379 项通过，类型检查和生产构建通过。 [套版优化前](../output/root-delivery-20261130-120708/template-baseline.json) · [套版优化后](../output/root-delivery-20261130-120708/template-batched.json) · [核验耗时](../output/root-delivery-20261130-120708/stripped-template-batched-performance/consolidated-pagination/timing.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-batched-performance-final.log)
- 同一第 7 版的定稿计时基线为 150.8 秒。封面定位、候选核验和复开共四次 WPS 调用，合计 60.1 秒。前置页复核在样板格式逐块一致时复用工作稿字节，单独测量从 10.3 秒降到 3.2 秒。修改后的同修订导出耗时 140.6 秒，79 个内部部件逐一一致，回执的 13 项检查一致。 [导出基线](../output/root-delivery-20261130-120708/stripped-template-batched-performance/profile-baseline/timing.json) · [优化后导出](../output/root-delivery-20261130-120708/stripped-template-batched-performance/front-matter-reuse/timing.json)
- 浏览器复开第 7 版，通过「核验并导出」在 136.4 秒后下载 74 页定稿。下载件的 SHA-256 与回执一致，13 项检查全部通过。当前代码通过 379 项测试、DOCX 内核检查、Pi 源码检查、类型检查和生产构建。 [浏览器下载件](../output/root-delivery-20261130-120708/stripped-template-batched-performance/front-matter-reuse-browser/thesis.docx) · [浏览器复验](../output/root-delivery-20261130-120708/stripped-template-batched-performance/front-matter-reuse-browser/timing.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-final-front-matter-reuse.log)
- 核验导出共享超宽表格的 DOCX 读写。第 7 版的首次表格适配由 24.4 秒降至 4.5 秒，包含结构读取和适配后的目标提取。浏览器实测 125.8 秒下载 74 页定稿。79 个内部部件与同稿基线逐一一致，13 项版面核验一致，下载件哈希与回执匹配。 [浏览器下载件](../output/root-delivery-20261130-120708/stripped-template-batched-performance/table-batch-browser/thesis.docx) · [浏览器复验](../output/root-delivery-20261130-120708/stripped-template-batched-performance/table-batch-browser/timing.json)
- 核验导出在确认英文封面需要分页后，由 OOXML 写入器为已定位的段落设置段前分页。同一第 7 版浏览器实测 96.2 秒下载 74 页定稿。与上一轮下载件逐一比对，79 个内部部件与回执的 13 项版面核验均一致，两次下载的哈希均与各自回执匹配。两轮测试的 WPS 和其他准备阶段耗时有波动。 [浏览器下载件](../output/root-delivery-20261130-120708/stripped-template-batched-performance/cover-break-browser/thesis.docx) · [浏览器复验](../output/root-delivery-20261130-120708/stripped-template-batched-performance/cover-break-browser/timing.json)
- 主目录和图表清单分别验收。用 74 页下载件的副本构造一个失效的主目录书签，并把一条图表清单的缓存页码置为 999。实际上传和核验接口生成了待验稿，WPS 重开核对 38 条清单，错误页码更正为 1。主目录仍列为待核验，工作稿摘要、其余 78 个包部件和正文中其他 XML 内容均通过比对。 [待验稿](../output/root-delivery-20261130-120708/stripped-template-batched-performance/partially-resolved-directory/download.docx) · [复验记录](../output/root-delivery-20261130-120708/stripped-template-batched-performance/partially-resolved-directory/verification.json)
- 全文任务的段落核验覆盖字号、对齐和多倍行距。公开合同通过正常上传、全文任务和核验下载接口，使用本地模拟模型提交一级标题 16 磅居中、正文 12 磅及 1.5 倍行距。WPS 重开核验 13 页上的 23 个段落目标，回执标记为定稿。正文文字、22 个非正文部件及工作稿与下载件摘要通过比对。给同一成品提交故意填错的对齐和行距预期后，WPS 均判定未通过。 [合同下载件](../output/root-delivery-20261130-120708/full-paragraph-delivery/contract.docx) · [验收结果](../output/root-delivery-20261130-120708/full-paragraph-delivery/verification.json) · [反向验证](../output/root-delivery-20261130-120708/full-paragraph-delivery/negative-verification.json)
- 只有表格规则的显式全文任务可正常审计并导出。用公开报告的原稿和已适配版心的副本，经实际上传、全文和下载接口，由本地模拟模型提交第 1、3 张表的表头底纹。WPS 重开后，适配稿核验两张表均在版心内，回执为定稿。原稿完成同样的底纹修改，回执保留表格版心待验。两份下载件各自仅改变 3 个目标单元格的底纹，工作稿与下载件摘要相同，第 2 张表及 31 个非正文部件通过一致性比对。 [定稿](../output/root-delivery-20261130-120708/full-table-delivery/fitted-report.docx) · [定稿核验](../output/root-delivery-20261130-120708/full-table-delivery/fitted-verification.json) · [待验稿核验](../output/root-delivery-20261130-120708/full-table-delivery/overflow-verification.json)
- 全文页面设置和下一页分节接入定稿验收。公开报告和合同经正式上传、全文任务、核验下载接口处理，规则由本地模拟模型提交。报告为 3 页，左页边距回读为 79 磅。合同为 14 页，新节从第 11 页开始，WPS 回读两栏分别为 150 和 240.3 磅、栏距 25 磅，有分隔线。两份下载稿均为定稿，逐段文字及 31、22 个非正文部件分别通过一致性比对。合同的另一个合法分节点通过分节检查，但有一页未通过正文覆盖检查。 [报告定稿](../output/root-delivery-20261130-120708/full-section-delivery/page-report.docx) · [合同定稿](../output/root-delivery-20261130-120708/full-section-delivery/split-contract.docx) · [逐栏实测](../output/root-delivery-20261130-120708/full-section-delivery/split-proof-128.json) · [正文覆盖对照](../output/root-delivery-20261130-120708/full-section-delivery/split-proof.json)

- 全文目录刷新接入定稿核验。两份真实样本经正式接口处理，规则由本地模拟模型提交。一份 74 页文档的链接目录从 71 条缩减至 50 条，WPS 重开核验全部 50 条目录、38 条图表清单，回执为定稿，78 个非正文部件与输入一致。另一份 40 页文档的原生目录从 38 条缩减至 30 条，WPS 核验全部 30 条目录，但表题和嵌入式图片分页仍待核验，回执为待验稿，52 个非正文部件与输入一致。同批还有正文或标题格式时，仍需要在目录刷新后重新绑定段落目标。 [定稿](../output/root-delivery-20261130-120708/full-directory-delivery/linked-directory.docx) · [定稿回执](../output/root-delivery-20261130-120708/full-directory-delivery/linked-receipt.json) · [待验稿回执](../output/root-delivery-20261130-120708/full-directory-delivery/receipt.json)
- 全文任务同批刷新目录与调整段落时，保存目录验证后的段落索引映射。真实长稿通过正式上传、任务和核验接口，本地模拟模型提交链接目录只列到二级及二级标题 13.5 磅。去掉 21 条目录后，全部 39 个标题的索引按原顺序迁移，逐段标题文字和字号回读通过。WPS 重开 74 页定稿，核验 39 个段落、50 条目录和 38 条图表清单，78 个非正文部件与输入一致。另有两段相同正文的原生目录回归，确认两段分别映射到正确位置。 [下载件](../output/root-delivery-20261130-120708/full-directory-paragraph-delivery/directory-paragraph.docx) · [验收结果](../output/root-delivery-20261130-120708/full-directory-paragraph-delivery/verification.json)
- 全文分节页码接入定稿核验。四节样本和公开报告均通过正式上传、全文校排和下载接口，规则由本地模拟模型提交。WPS 重开验证逐节编号样式、起算和续编、启用的页脚 PAGE 域与对齐要求。两份下载稿均为定稿，逐段文字通过一致性比对，公开报告第二节页码设置保持原样。用 WPS 导出 PDF 后读取页脚，四节样本依次显示无页码、iii、5、6，公开报告首页显示 IV。故意填错的四条验收规则全部返回未通过。复杂浮动页码和同页连续节仍待专项验证。 [报告定稿](../output/root-delivery-20261130-120708/full-page-number-delivery/public-report-download.docx) · [四节样本](../output/root-delivery-20261130-120708/full-page-number-delivery/sample-download.docx) · [页脚回读](../output/root-delivery-20261130-120708/full-page-number-delivery/rendered-footer-verification.json)
- 同页连续分节的页码核验改为检查实际控制共用页页脚的分节。WPS 导出的一页测试稿中，两节续编共享页脚数字 3，正式接口返回定稿。第二节要求隐藏时同一页仍显示 3，正式接口返回待验稿，唯一待验项为分节页码。第二节要求重新起算和改为罗马数字的 WPS 探测也返回未通过，PDF 显示仍为 3。原有四节独立分页样本复验均通过。接口规则由本地模拟模型提交。 [续编定稿](../output/root-delivery-20261130-120708/continuous-page-number-delivery/decimal-download.docx) · [隐藏待验回执](../output/root-delivery-20261130-120708/continuous-page-number-delivery/hidden-receipt.json)
- 浮动页码纳入分节页码定稿核验。真实公开报告的页脚 PAGE 域位于文本框，旧核验会误拒可见页码并误判为可隐藏。共享核验现在检查页眉、页脚正文及浮动文本框。报告经正式接口设置小写罗马页码并从 4 起算，规则由本地模拟模型提交。WPS 核验通过，PDF 页脚逐页显示 iv、v、vi，离页面中心均小于 3 磅。下载件只有正文 XML 部件发生变化。错误隐藏和起算值测试均未通过，普通页码与同页连续分节通过复验。 [报告定稿](../output/root-delivery-20261130-120708/floating-page-number-delivery/report-download.docx) · [定稿回执](../output/root-delivery-20261130-120708/floating-page-number-delivery/receipt.json) · [PDF 页脚核验](../output/root-delivery-20261130-120708/floating-page-number-delivery/rendered-verification.json)
- 全文段落定稿核验扩展到中西文字体、字符样式、三种行距、段间距、磅与字符缩进及段落分页属性。WPS 小样的三个段落通过，故意填错颜色、行距类型和字符缩进后均未通过。公开合同通过正式接口校排后保存稿回读通过，WPS 发现一段的样式仍以 2 字符覆盖直接设置的 12 磅，该稿保留待验。对同一合同通过实际全文工作器和核验导出函数明确设置 2 字符缩进，WPS 重开 13 页并核对 17/17 段。 [字符缩进测试稿](../output/root-delivery-20261130-120708/paragraph-spacing-delivery/contract-character-indent.docx) · [测试结果](../output/root-delivery-20261130-120708/paragraph-spacing-delivery/contract-character-indent-verification.json) · [磅缩进待验回执](../output/root-delivery-20261130-120708/paragraph-spacing-delivery/contract-receipt.json)
- 正文磅缩进覆盖继承字符缩进的问题已修复。写入器显式取消继承的字符值，回读按有效单位核验。旧合同候选稿的目标段落在 WPS 实际为 2 字符、26.4 磅。用原合同走全文工作器和核验导出后，WPS 通过全部 17 段和 13 页的检查，目标段落为 12 磅。22 个非正文部件及逐段文字通过一致性比对。LibreOffice 导出修复前后各 13 页，第 12 页目标标签向左移动 8 磅，第 8 页同名标签坐标一致。回归覆盖间接样式继承、悬挂缩进及零字符缩进。 [合同定稿](../output/root-delivery-20261130-120708/indent-inheritance-delivery/contract-final.docx) · [WPS 核验](../output/root-delivery-20261130-120708/indent-inheritance-delivery/verification.json) · [LibreOffice 坐标对照](../output/root-delivery-20261130-120708/indent-inheritance-delivery/libreoffice-layout-verification.json)
- 无目录或图表清单页码、无新增前置页核验目标且文件字节相同时，定稿复用 WPS 首次核验结果。隔离实测中，13 页合同和 3 页报告均从两次打开降为一次，耗时分别为 7.6→4.0 秒、9.4→5.5 秒。74 页长稿仍重开核验全部 88 条目录与清单。三份文件的下载摘要和各项回执与基线逐一一致。耗时为单次样本对照。 [改动前](../output/root-delivery-20261130-120708/verified-export-open-count/baseline.json) · [改动后](../output/root-delivery-20261130-120708/verified-export-open-count/optimized.json)
- 定稿导出在 HTTP 请求取消后通知 WPS 核验脚本。脚本在核验步骤之间检查取消，通过原有清理流程关闭文档和退出。用同一份 74 页文档走正式上传与导出接口，对照取消后核验进程的退出时间，单次基线约 9.9 秒，修改后约 1.1 秒。下一份文档导出返回 200，取消的文档未写入定稿回执。单次 WPS 调用仍需返回后才能响应取消。 [基线](../output/root-delivery-20261130-120708/export-cancellation/baseline.json) · [复验](../output/root-delivery-20261130-120708/export-cancellation/optimized.json)
- 工作台在核验下载稿时提供取消按钮，切换文档也会取消原请求。用 Chrome 在 390 像素宽的视口打开 13 页合同，等待 WPS 启动后按 Enter 取消。浏览器请求中止，WPS 进程退出，没有下载或回执。再次核验后成功下载待验稿，文件摘要与回执一致。该用例上传现有 DOCX 并直接核验下载。 [浏览器复验](../output/root-delivery-20261130-120708/verified-export-ui-cancel/browser-verification.json)
- 工作台可展开查看待验稿的具体项目。Chrome 在 390 像素视口用键盘展开明细，3 页报告显示「表格版心宽度」，13 页合同显示「当前修订缺少格式任务核验记录」。将浏览器获取的回执摘要换为错误值后，待验稿仍可下载，错误明细被隐藏。两份下载稿的摘要均通过独立回执比对。 [报告复验](../output/root-delivery-20261130-120708/verified-export-details/table-browser-verification.json) · [合同复验](../output/root-delivery-20261130-120708/verified-export-details/browser-verification.json)

- 用当前构建在 Chrome 打开原件、去格式稿和已有下载件，三份文件里的同一个 WMF 校徽均转换为 3622 × 737 的预览 PNG。DOCX 中的 WMF 文件摘要在三份文件之间一致。三份文件的 13 张表逐表核对了行列、合并关系和单元格文字。
- 样板里的下划线采用星号占位时，套版现在从实际的值区读取样式。只设置首行缩进的横线占位字段转为整段缩进，真实长值换行时能保持左边界。LibreOffice 复开论文复验件共 77 页，封面申请人下划线和英文院系续行通过目视核对。定稿核验函数在 WPS 读到 74 页，前置页 3 个区域全部通过。旧下载件已被新版前置页核验判为待核验。 [论文复验件](../output/root-delivery-20261130-120708/reference-cover-spotcheck/fixed/thesis.docx) · [LibreOffice PDF](../output/root-delivery-20261130-120708/reference-cover-spotcheck/fixed/thesis.pdf) · [WPS 核验](../output/root-delivery-20261130-120708/reference-cover-spotcheck/fixed/wps-verification.json)
- 从原始去格式稿重新走模板执行流程，完成第 7 版，封面和两份声明均已套用。使用定稿核验函数生成 74 页成品，英文封面在第 2 页，71 条目录和 38 条图表清单通过核验，文件摘要与核验记录一致。回归覆盖报告字段的星号占位符及英文长字段换行，393 项测试、DOCX 内核检查、Pi 源码检查、类型检查和生产构建均通过。独立 Microsoft Word 尚待复验。 [从去格式稿复跑](../output/root-delivery-20261130-120708/reference-cover-spotcheck/fixed/from-stripped.json) · [定稿](../output/root-delivery-20261130-120708/reference-cover-spotcheck/fixed/from-stripped-verified.docx) · [定稿核验](../output/root-delivery-20261130-120708/reference-cover-spotcheck/fixed/from-stripped-verified.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-cover-field-fidelity.log)

### 2026-12-01 普通任务表格交付复验

- 普通任务的表格外观和宽度适配已接入定稿宽度核验。公开报告通过上传、普通聊天和核验导出接口复测，由本地模拟模型提交规则。仅改第 1 张表的底纹时原列宽保留，WPS 判定宽度待验。明确要求缩进版心时，工作稿网格为 8844 twips，WPS 实际测得超出 31 twips。导出副本按实测收窄并复开，下载件核验通过，共 3 页。两份下载件的表格文字、合并关系、其他两张表及 31 个非正文部件均通过对照。LibreOffice 打开两份稿件均为 3 页，适配稿的目标表在正文版心内。 [对照回执](../output/root-delivery-20261130-120708/scoped-table-delivery/verification.json) · [实测溢出记录](../output/root-delivery-20261130-120708/scoped-table-delivery/fit-width-overflow-evidence.json) · [报告定稿](../output/root-delivery-20261130-120708/scoped-table-delivery/fit-width.docx) · [LibreOffice 对照](../output/root-delivery-20261130-120708/scoped-table-delivery/libreoffice/fit-width.pdf)
- Chrome 工作台从保存的第 2 版发起核验，下载 3 页定稿。WPS 核验覆盖指定的 1 张表，下载件摘要与本次回执一致。394 项测试、DOCX 内核检查、Pi 源码检查、类型检查和生产构建全部通过。 [浏览器下载件](../output/root-delivery-20261130-120708/scoped-table-delivery/fit-width-browser.docx) · [浏览器回执](../output/root-delivery-20261130-120708/scoped-table-delivery/browser-verification.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-scoped-table-delivery-final.log)

### 2026-12-01 普通任务段落交付复验

- 当前版本通过 396 项测试、DOCX 内核检查、Pi 源码检查、类型检查和生产构建。 [完整检查](../output/root-delivery-20261130-120708/npm-check-scoped-paragraph-delivery-final.log)

- 单段请求可将多个明确的属性连写，例如「改为 16 磅并居中」。一条请求包含未识别或相互冲突的属性时，宿主仍要求明确具体格式。公开合同经正常上传、聊天和核验导出接口生成第 2 版定稿，WPS 复开 13 页并核验目标段落的字号和对齐。聊天工具调用由本地模拟模型提交。仅目标段落的 XML 摘要变化，22 个非正文部件一致，下载摘要与回执一致。 [合同定稿](../output/root-delivery-20261130-120708/local-combined-format-delivery/contract.docx) · [验收结果](../output/root-delivery-20261130-120708/local-combined-format-delivery/verification.json)

- 现行验证指南集中说明普通导出、WPS 核验导出和目录页码检查。退役的截图配置、部署和镜像验收记录移至历史归档。 [验证指南](verification.md) · [历史归档](archive/retired-page-rendering-verification.md)

### 选中文字的下载核验

- 公开合同走上传、选中文字、聊天和核验导出接口。规则由本地模拟模型提交，WPS 复开 13 页，确认选中的「项目内容」为 18 磅。周围文字保持 14 磅，22 个非正文部件一致，下载件摘要与回执相同。LibreOffice 打开同一文件为 14 页。用 17 磅或相邻文字测试，WPS 均判定未通过。合成重复文字案例仅通过已修改的第二处，第一处和未指定出现序号的目标均未通过。 [合同定稿](../output/root-delivery-20261130-120708/character-format-delivery/contract.docx) · [真实样本核验](../output/root-delivery-20261130-120708/character-format-delivery/verification.json) · [反向验证](../output/root-delivery-20261130-120708/character-format-delivery/negative-verification.json) · [重复文字验证](../output/root-delivery-20261130-120708/character-format-delivery/repeated-fragment-verification.json)

### 干净安装与发布依赖复验

- 从当前源码创建不含本地配置、运行数据和已有依赖的临时副本。按 README 安装项目与 Pi 依赖、生成模型数据，通过 398 项测试与生产构建。正式入口 `server/index.mjs` 在临时端口返回首页和静态资源，初始工作区为空。Chrome 复验首页双上传、一次性样板、模板库、移动布局和精确导出。 [完整检查](../output/root-delivery-20261130-120708/clean-install-current-check.log) · [入口验证](../output/root-delivery-20261130-120708/clean-install-entry.json) · [浏览器验收](../output/root-delivery-20261130-120708/clean-install-browser.log)
- 临时副本使用已配置的真实模型对两段合成文字执行局部校排。WPS 复开下载件，核验第一段为 16 磅、居中。第二段格式和全文文字通过比对，下载件摘要与回执一致。 [真实模型验收](../output/root-delivery-20261130-120708/clean-install-real-model.json)
- 更新依赖后，根项目与 Pi 独立安装锁的 `npm audit --omit=dev` 均报告 0 项。完整 Pi 上游工作区还有沙箱示例及其 Zod 依赖两项关联告警，Studio 运行入口未加载该示例。 [根项目审计](../output/root-delivery-20261130-120708/release-candidate-audit-root.json) · [Pi 独立安装锁审计](../output/root-delivery-20261130-120708/release-candidate-pi-cli-audit.json) · [Pi 工作区审计](../output/root-delivery-20261130-120708/release-candidate-audit-pi.json) · [上游兼容性议题](https://github.com/anthropics/sandbox-runtime/issues/778)
- 更新后的锁文件在临时副本重新安装，398 项测试、DOCX 内核、Pi 源码、类型检查、生产构建和 Chrome 首页上传、样板、下载复测均通过。项目已同步四个经过比对的依赖文件，正式实例尚未切换。 [更新后完整检查](../output/root-delivery-20261130-120708/release-candidate-check.log) · [更新后浏览器复测](../output/root-delivery-20261130-120708/release-candidate-browser.log)

### 长稿核验期间的服务响应

- 下载核验使用文档 Worker 队列，一次处理一份 WPS 核验任务。用同一份 74 页论文工作稿走 HTTP 导出接口对照，服务主线程的最长定时器延迟从约 15.3 秒降到 46 毫秒。两次总耗时分别为 107.6 秒和 114.1 秒。79 个 DOCX 部件、12 项通过的核验与前置页待验项逐项一致。 [基线](../output/root-delivery-20261130-120708/export-responsiveness/baseline.json) · [Worker 复验](../output/root-delivery-20261130-120708/export-responsiveness/worker.json)
- 在 WPS 核验进程启动后取消，约 2.5 秒释放进程，临时目录已删除，取消稿没有回执。随后另一份文档核验导出返回 HTTP 200。399 项测试、DOCX 内核检查、Pi 源码检查、类型检查和生产构建通过。 [取消复验](../output/root-delivery-20261130-120708/export-responsiveness/worker-cancellation.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-export-worker.log)
- 同一轮导出在目录、图表清单和前置页处理之间复用已校验的 DOCX 部件。用重新套版的 74 页论文交替测量 Node 阶段，未启用缓存时为 19.8、25.7 秒，启用后为 16.4、17.4 秒。两次含 WPS 的完整流程分别用时 54.8、76.5 秒，均通过 71 条目录、38 条图表清单及前置页核验，79 个 DOCX 部件逐一一致。399 项测试及生产构建通过。 [Node 阶段计时](../output/root-delivery-20261130-120708/long-export-package-reuse/node-phases.json) · [完整流程基线](../output/root-delivery-20261130-120708/long-export-package-reuse/baseline.json) · [缓存版本复验](../output/root-delivery-20261130-120708/long-export-package-reuse/optimized.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-export-package-reuse.log)

- 普通批量任务与宿主锁定的单段任务接入同一段落下载核验。用公开合同从正常上传、聊天和核验导出接口复跑，格式工具调用由本地模拟模型提交。批量稿在 WPS 上核验 14 页中的 2 个指定段落，单段稿核验 13 页中的 1 个指定段落。两份稿各自只有目标段落的 XML 摘要变化，逐段文字和 22 个非正文部件一致。LibreOffice 打开批量稿同为 14 页。将第一处字号的期望值故意改为 17 磅后，WPS 只通过第二处。选区内的字符级修改仍按保存稿回读。 [批量定稿](../output/root-delivery-20261130-120708/scoped-paragraph-delivery/contract.docx) · [批量核验](../output/root-delivery-20261130-120708/scoped-paragraph-delivery/verification.json) · [单段核验](../output/root-delivery-20261130-120708/local-paragraph-delivery/verification.json) · [反向验证](../output/root-delivery-20261130-120708/scoped-paragraph-delivery/negative-verification.json)

### 真实论文的工作台与下载复验

- 封面和目录的实际页位在「核验并导出」阶段核验。校排保存后仅剩这类要求时，宿主显示等待下载核验，结束模型续跑。Chrome 从原始去格式稿和原学校样板开始，使用本地模拟模型调用一次模板工具，完成第 7 版并下载。WPS 复开 74 页，通过 13 项检查，包含 71 条目录、38 条图表清单、202 个正文段落、13 张表、3 个前置页区域。下载件摘要与回执一致，34 个实际媒体文件的摘要及 13 张表的单元格文字和合并关系与原件一致。400 项测试和生产构建通过。 [浏览器定稿](../output/root-delivery-20261130-120708/current-thesis-browser/thesis-verified.docx) · [回执](../output/root-delivery-20261130-120708/current-thesis-browser/receipt.json) · [验收结果](../output/root-delivery-20261130-120708/current-thesis-browser/verification.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-awaiting-download.log)
- LibreOffice 复开同一下载件为 77 页。双语封面和声明分别从第 1、2、3 页开始，主目录 71 条可见数字与 PDF 跳转目标一致。版权声明最后一行排到第 4 页，原件在同一预览中有同样表现，学校样板的声明则完整位于第 3 页。 [LibreOffice PDF](../output/root-delivery-20261130-120708/current-thesis-browser/thesis-verified.pdf) · [目录检查](../output/root-delivery-20261130-120708/current-thesis-browser/libreoffice-directory.json)

- 前置页套版现支持迁移声明区域中可对应的空段属性，包括两份声明之间的空段。用同一份旧下载件分别恢复原创性声明或版权声明中的空段样式，LibreOffice 两次都将版权声明末行移回第 3 页。修改共享套版逻辑后，从原始去格式稿和学校样板重跑 Chrome 工作台，由本地模拟模型调用一次套版。WPS 核验 74 页和全部 13 项检查，LibreOffice 复开 77 页，两份声明完整位于第 3 页，71 条目录数字与跳转页一致。34 个媒体文件、13 张表的单元格文字与合并关系通过对照。401 项测试及生产构建均通过。 [浏览器定稿](../output/root-delivery-20261130-120708/declaration-spacer-release/thesis-verified.docx) · [WPS 回执](../output/root-delivery-20261130-120708/declaration-spacer-release/receipt.json) · [LibreOffice PDF](../output/root-delivery-20261130-120708/declaration-spacer-release/thesis-verified.pdf) · [LibreOffice 核验](../output/root-delivery-20261130-120708/declaration-spacer-release/libreoffice-verification.json) · [完整检查](../output/root-delivery-20261130-120708/npm-check-declaration-spacer.log)

### 通用样本与技能交付复核

| 样本 | 下载与保真 | 版式复核 |
| --- | --- | --- |
| 报告局部表格调整 | 下载件摘要与回执一致。文字、未选中的两张表和非正文部件均与原报告一致。 | WPS 核验指定表格宽度。LibreOffice 复开 3 页，第 1 页目标表收进版心。 [报告 DOCX](../output/root-delivery-20261130-120708/scoped-table-delivery/fit-width-browser.docx) · [报告 PDF](../output/root-delivery-20261130-120708/delivery-final-acceptance/fit-width-browser.pdf) |
| 合同全文排版 | 下载件摘要与回执一致。文字和非正文部件均与原合同一致。 | WPS 核验 2 组签署栏。LibreOffice 复开 14 页，两组分别在第 8 页和第 12 页，盖章、签字及日期均完整同页。 [合同 DOCX](../output/root-delivery-20261130-120708/contract-delivery-verified/contract.docx) · [合同 PDF](../output/root-delivery-20261130-120708/delivery-final-acceptance/contract.pdf) |
| 论文样板套用 | 浏览器下载件摘要与回执一致。媒体与表格保真通过对照。 | WPS 74 页及 13 项检查通过。LibreOffice 77 页，两份声明完整位于第 3 页，71 条目录数字与跳转页一致。 [论文 DOCX](../output/root-delivery-20261130-120708/declaration-spacer-release/thesis-verified.docx) · [论文 PDF](../output/root-delivery-20261130-120708/declaration-spacer-release/thesis-verified.pdf) |

- 10 个排版技能均提供可按需读取的案例文件。用 Pi 技能发现器和实际加载工具逐个读取，全部成功。案例覆盖用户请求、当前修订下的目标定位、可用操作以及保存稿或下载稿的验收方式。 [技能说明](skills/README.md) · [技能回归](../test/skills.test.mjs)
- 工作区按项目和 Pi 锁文件重装依赖，已安装的四个修复版本均与锁文件一致。重装后 401 项测试、DOCX 内核、Pi 源码、类型检查、生产构建均通过。Chrome 在该构建上通过双文件上传、样板应用、移动布局和导出字节比对。 [完整检查](../output/root-delivery-20261130-120708/workspace-final-check.log) · [Chrome 复测](../output/root-delivery-20261130-120708/workspace-final-browser.log)
- 本机 5173 由 Vite 进程占用，正式入口切换尚未执行。独立 Microsoft Word 复验需要可运行的 Word 环境。

### 前置页分页、分节页脚与原件复验

- 同一份原稿和样板中独立且匹配的前置页分页边界，统一由段前分页表达。共享套版层按照可对应分节处理可独立识别的总页数域。对带文字的页脚和被其他分节继承的页脚保留原内容。 [回归测试](../test/reference-cover.test.mjs)
- 从去格式原稿和学校样板重走浏览器上传、套版、核验并导出的流程。模型动作由本机测试服务驱动。WPS 通过 13 项版式检查，其中包括 71 条目录和 38 条图表清单。LibreOffice 复开定稿为 76 页，两份声明完整在第 3 页，第 4 页为答辩名单，第 5 页为摘要。摘要之后显示正常页码，前置页多余的总页数消失。71 条目录显示页码与跳转页一致，35 个媒体包部件与原稿逐字节相同。 [定稿 DOCX](../output/root-delivery-20261130-120708/boundary-footer-release/thesis-verified.docx) · [WPS 回执](../output/root-delivery-20261130-120708/boundary-footer-release/receipt.json) · [LibreOffice 核验](../output/root-delivery-20261130-120708/boundary-footer-release/libreoffice-verification.json)
- 临时隔离服务通过正式启动入口加载生产前端。论文、报告和合同原件各完成一次上传、重开和下载，三份下载均与原件逐字节一致。 [原件往返验证](../output/root-delivery-20261130-120708/current-release-original-roundtrip.json)
- 独立复核补齐了分页缓存标记、复杂页码域和简式域缓存文字的回归。用真实原稿重放后各 DOCX 部件与通过渲染复验的版本一致，下载定稿重复套用后也逐部件一致。 [真实文档回放](../output/root-delivery-20261130-120708/boundary-footer-release/code-review-replay.json) · [全量检查](../output/root-delivery-20261130-120708/current-boundary-footer-reviewed-check.log)

### 当前构建的真实模型交付验收

| 工作台入口 | 下载稿验收 |
| --- | --- |
| 局部排版 | 公开报告的第 1 张表按列宽比例适配版心。WPS 核验目标表，LibreOffice 复开 3 页。其余两张表、全文文字、合并关系及 23 个非正文部件通过比对。 [报告定稿](../output/root-delivery-20261130-120708/report-actual-model-current/report-final.docx) · [验收记录](../output/root-delivery-20261130-120708/report-actual-model-current/verification.json) |
| 全文排版 | 公开合同的普通正文统一为 12 磅。WPS 核验 17 个段落及两组签署栏。LibreOffice 复开 14 页，两组签署栏完整位于第 8、12 页。原文、表格、分节及 15 个非正文部件通过比对。 [合同定稿](../output/root-delivery-20261130-120708/contract-actual-model-current/contract-final.docx) · [验收记录](../output/root-delivery-20261130-120708/contract-actual-model-current/verification.json) |
| 模板库套版 | 合成 DOCX 从首页选用模板库规则，正文为 16 磅、右对齐。WPS 核验通过，原文与下载回执摘要一致。 [模板验收](../output/root-delivery-20261130-120708/library-actual-model-current/verification.json) |

三条链路使用当前生产构建、隔离测试数据和已配置的真实模型。删除了独立保存截图的历史验收脚本。正式入口文件已在临时监听中加载当前生产构建并通过首页、模型配置和空工作区检查。`127.0.0.1:5173` 由本机另一个项目 `SQL-agent` 占用，Studio 当前未在正式端口运行。 [启动验证](../output/root-delivery-20261130-120708/current-formal-entry-verification.json)
