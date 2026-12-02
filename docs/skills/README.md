# 文档排版技能体系

本目录是产品 Pi Runtime 使用的技能。技能指导模型选择工具；实际修改和校验由服务端 OOXML 内核执行。

## 编写与维护标准

不设硬性行数。重点是适用条件、禁止事项、当前模式可用入口和独立验收标准。

统一包含适用范围、输入与前置检查、识别与决策、执行流程、验收要求、案例与失败边界六部分。类型技能说明特有决策，通用字体、版本和错误处理在公共技能维护。

修改后运行 `node --test test/skills.test.mjs` 核对模式、结构、UTF-8 与引用，再运行 API 回归。真实模型决策另行验证。

加载工具默认返回 `SKILL.md`。指定 `section: "cases"` 可读取技能目录里的 `references/cases.md`。案例写明用户请求、定位依据、可用操作和保存稿验收。正文保留完成任务所需的规则。

## 加载方式

- `docx-formatting`、`docx-validation` 为常驻公共规则。
- 其余技能仅将名称和说明加入发现目录，通过 `load_document_skill` 按需读取正文。
- 全文段落排版也可按需加载 `docx-academic`；实际目标清单、未处理项及是否结案以服务端当前稿核验为准。
- `inspect_document` 结合用户任务、标题和对象结构提供线索；前 160 段的零散命中只作弱提示。
- 用户当前任务决定是否需要对象技能；“论文”不意味着自动要求封面、目录、参考文献全部重做。
- 目录由 Pi 现有技能加载器发现，工具只接受注册名称，不接受文件路径。

## 技能分工

| 层级 | 技能 | 重点 |
|---|---|---|
| 公共 | docx-formatting / docx-validation | 字体槽、范围、版本、覆盖清单、诚实验收 |
| 类型 | docx-academic | 论文分区、学校模板优先、封面保护 |
| 类型 | docx-report | 报告阅读层级、摘要、数据表达 |
| 类型 | docx-official | 公文要素分区，不冒称国标合规 |
| 类型 | docx-contract | 条款、编号、签署留空保护 |
| 类型 | docx-technical | 步骤、代码、参数表、警示 |
| 对象 | docx-objects | 图片、题注、单元格定位与对齐 |
| 对象 | docx-toc-sections | 目录域、分节、页眉页脚边界 |
| 参考 | docx-reference | 样稿按区域匹配、参考可读性约束 |

## 工具与能力边界

`inspect_document` 默认返回至多 40 项，单次最多请求 80 项，同时受 48,000 字节响应预算限制。按 `pagination.nextOffset` 或 `remainingIndices` 续读。`summary` 只给统计；`detailsOmitted`、`omittedDetails` 指示明细未全部返回。大表用 `tables` 定位，再用 `tableRows` / `tableCells` 加 `tableIndex` 查询。

`cells` 视图的 `paragraphIndices` 可用于现有格式工具；单元格编号不能当段落编号。图片段落提供 `inlinePictureCount`，可用其段落索引设置水平对齐。浮动图位置不等于段落对齐。题注工具使用单独的顶层索引空间。

`body` 排除已知表格、图片、标题、目录样式、题注、列表、空段，但无法可靠识别全部 Normal 样式封面和签署区。复杂文档须检查分区并使用明确索引。

技能不能扩展工具能力。目录域由服务端写入，目录页码由办公软件更新；工具支持受限的制表位、表格及页眉页脚操作，不保证任意浮动图位置或复杂结构。任务清单和属性回读不是页面视觉验收。

## 参考来源与适用范围

核对时间：2026-11-01。

- [Microsoft：自定义或创建样式](https://support.microsoft.com/en-us/office/customize-or-create-new-styles-d38d6e47-f6fc-48eb-a607-1eb120dec563)：支持使用样式统一标题、段落、列表的字体、间距、缩进等；不提供适用于全部文档的固定数值模板。
- [Google：技术文档标题](https://developers.google.com/style/headings)：参考层级与可导航性；不自动重写中文标题、不照搬英文大小写和编号约定。
- [Google：技术文档表格](https://developers.google.com/style/tables)：参考表头语义和题注可读性；HTML 标记、响应式和“不合并单元格”等网页规则不用于重构现有 DOCX。
- [Pandoc 手册源码](https://raw.githubusercontent.com/jgm/pandoc/main/MANUAL.txt)：参考 reference-doc 的样式模板思路；没有引入 Pandoc 做复杂 DOCX 往返转换。

APA 页面未获取到可用规则正文，公文候选链接返回 404，不把它们记为已核实规范。合同、报告与论文具体数值须来自用户指定的模板或可核实标准，不能伪造“通用标准”。检索证据保存在 `data/validation/skills-redesign/`。

结构读取默认仅含精简文本和定位信息；`indices` 定点读取默认含完整格式，也可显式指定 `detail=formatting`。`lineSpacing` 返回继承后规则及倍数/磅值，`tabStops` 返回直接和继承制表位；这些数值不等于页面视觉验收。完全重复的成功读取在发送模型前去重，原始会话记录保留。

受限的 `leadingTabPosition` 仅用于明确段落索引、单个前导 Tab、无已有自定义制表位/缩进/编号的普通非表格段落，单位 pt。它添加段落左制表位并保留原文，不修改 `firstLineIndent`，不代表复杂制表位或目录引导符编辑已开放。
