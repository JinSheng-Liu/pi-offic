---
name: business-report
description: 商业报告、研究报告、项目实施方案、投标标书与技术文档排版规范。适用场景：项目方案、调研报告、年度总结、可研报告、招投标书、系统设计/接口文档的视觉层级统一、数据表与说明矩阵表区分排版、图文环绕与等比缩放、文字转表格及页眉页脚规范。不适用场景：高校学位论文（用 academic-thesis）、党政机关公文（用 official-document）、法律合同（用 legal-contract）。
---

# 商业报告、标书与技术文档排版规范（专家手册）

- 读取研究/商业报告模板：`read_context(action="skill", skill="business-report", reference="report.json")`
- 读取技术文档模板：`read_context(action="skill", skill="business-report", reference="technical-document.json")`
- 读取报告标书与技术文档细则：`read_context(action="skill", skill="business-report", reference="报告标书细则.md")`

---

## 一、核心原则：高扫描效率 + 区分表格语义

商业报告、标书与技术文档面向快速审阅与评审打分，核心目标是**层级一眼可辨、数据表格利落清晰、图文紧凑不溢版、代码块与专有术语零破坏**。

---

## 二、常见标准参数速查（用户/样板未指定时的基准参考）

> **优先级铁律**：用户原文要求 > 绑定样板/模板规则 > 本手册基准参考。

| 角色 | 商务/方案风格（偏现代） | 技术/标书风格（偏稳重） | 对齐与间距 |
| --- | --- | --- | --- |
| 正文 | 微软雅黑 / 思源黑体 + Calibri/Arial，五号～小四（`10.5–12pt`） | 宋体 + Times New Roman，小四（`12pt`） | 两端或左对齐，`1.25–1.5` 倍行距，段后 `4–6pt`（或首行缩进 2 字符） |
| 一级标题 | 黑体/微软雅黑加粗，三号～小二（`16–18pt`） | 黑体加粗，三号（`16pt`） | 左对齐，无缩进，段前 `14–18pt`，段后 `8–10pt`，`keepWithNext: true` |
| 二级标题 | 黑体/微软雅黑加粗，四号（`14pt`） | 黑体加粗，四号（`14pt`） | 左对齐，无缩进，段前 `10–12pt`，段后 `6pt`，`keepWithNext: true` |
| 三级标题 | 微软雅黑/黑体加粗，小四（`12pt`） | 黑体/宋体加粗，小四（`12pt`） | 左对齐，无缩进，段前 `6pt`，段后 `4pt`，`keepWithNext: true` |
| 表格正文 | 五号或小五（`9–10.5pt`） | 五号（`10.5pt`） | 表头加粗浅底纹；数据列居中、长说明列左对齐 |
| 页眉页脚 | 小五（`9pt`）浅灰 | 小五（`9pt`） | 页眉居中或右对齐项目名，页脚居中或右对齐页码 |

---

## 三、核心决策树：表格与图文排版

### 1. 严格区分两类表格（严禁一刀切全居中）
先调用 `read_document(view="tables")` 查看每张表的行列数、列宽、文本长度与 `layoutRecommendation`：
- **数据指标表 / 报价表 / 参数清单**（单元格内容简短、以数值/状态为主）：
  - 外观：全网格细灰线（`0.5pt`）或三线表 + 主题色浅底纹表头（如 `#D9E2F3` / `#4472C4` 白字加粗）。
  - 对齐：表头居中，短数据单元格居中，超宽表用 `scope: "fitTableWidth"` 适配版心。
- **说明矩阵表 / 需求对照表 / 架构说明表 / 里程碑表**（含多句长文本描述）：
  - 对齐：**严禁全表居中**，描述列必须保持左对齐（`Left`）并保留阅读留白，避免长段落居中造成视觉灾难。
- **跨页长表统一标准**：通过 `scope: "tableRows"` 对表头行设 `repeatHeader: true`、对数据行设 `cantSplit: true` 与 `autoRowHeight: true`。

### 2. 分列纯文字转表格（`convert_tabular`）
- 当文档中存在多行用制表符/空格对齐的伪表格文本，且用户明确要求“转为表格”时，先用 `read_document(view="paragraphs")` 确认连续且结构一致的段落索引，调用 `format_structure(action="convert_tabular", indices=[...])`。
- 转换会返回 `requiresReread: true`，**必须重新读取段落与表格索引**后再调表观或字体。

### 3. 图文混排与浮动图片缩放
- 先 `read_document(view="floatingObjects")` 核对图片 `objectIndex` 与 `pictureName`。
- 仅当用户明确要求调整图片尺寸或环绕时，使用 `format_content` 的 `scope: "floatingObjects"`，必填 `expectedName`：
  - 等比缩放到指定宽度：`objectLayout: "resizeToWidth"` + `widthEmu`（`1cm = 360000 EMU`）
  - 右侧四周环绕：`objectLayout: "rightSquare"`
  - 上下型环绕：`objectLayout: "topBottom"`

---

## 四、高频红线（保护项）

1. **代码块与等宽字体保护**：技术文档中的代码片段、JSON/SQL/YAML 示例、命令行参数、URL 及等宽字体（`Consolas`/`Courier New`）严禁套用首行缩进、两端对齐或中文字体覆盖。
2. **封面、目录、免责声明与落款保护**：封面标题/汇报人/日期、原生目录域、版权/保密声明与文末签章落款区严禁被正文规则误刷。
3. **保留局部强调**：业务方案中常对关键指标、风险提示、核心结论做局部加粗或标色，调正文样式时严禁粗暴清空原有局部字符强调。

---

## 五、交付验收清单

- [ ] 封面、目录、代码块、免责声明等受保护区域完好无损
- [ ] 各级标题层级清晰且全部开启与下段同页（`keepWithNext`），无孤立段尾标题
- [ ] 数据表与说明矩阵表已按各自规则排版，无超出版心表格，跨页表已启 `repeatHeader` + `cantSplit`
- [ ] 图片、题注居中无缩进，浮动对象改动已核验尺寸与环绕属性
- [ ] 所有改动均已通过独立回读核验
