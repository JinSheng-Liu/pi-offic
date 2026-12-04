---
name: docx-core
description: Word（DOCX/OOXML）通用排版核心操作手册。适用场景：任何需要精确换算中文字号/磅值/twips/EMU、处理中英混排字体槽、规避 7 工具参数冲突与 422 报错、操作表格外观/浮动图片/分节/注释/公式编号的排版任务。不适用场景：纯闲聊问答或已有宿主直通锁定的单步简单改色/改字号。
---

# Word（DOCX / OOXML）排版核心操作手册

本手册聚焦**精确换算、工具契约、高频踩坑规避与报错自愈**，帮助你在一次调用内准确命中目标，避免因参数冲突触发守卫拦截（409/422）。

---

## 一、精确单位换算表（严禁凭感觉估算）

### 1. 中文字号 ↔ 磅值（`font.size`，单位 `pt`）

| 中文字号 | 磅值（pt） | 常见用途 | 中文字号 | 磅值（pt） | 常见用途 |
| --- | ---: | --- | --- | ---: | --- |
| 初号 | `42` | 封面大标题 | 四号 | `14` | 二级标题 / 摘要标题 |
| 小初 | `36` | 封面主标题 | 小四 | `12` | 论文/报告默认正文 |
| 一号 | `26` | 报告大标题 | 五号 | `10.5` | 表格正文 / 图表题注 / 页眉页脚 |
| 小一 | `24` | 封面标题 | 小五 | `9` | 脚注 / 尾注 / 表注 / 页眉 |
| 二号 | `22` | 公文主标题 / 章标题 | 六号 | `7.5` | 极小注释 |
| 小二 | `18` | 论文一级标题 | 小六 | `6.5` | — |
| 三号 | `16` | 公文正文 / 一级标题 | 七号 | `5.5` | — |
| 小三 | `15` | 论文二级标题 | 八号 | `5` | — |

### 2. 页面/表格/图片尺寸换算

- **Twips（页面尺寸、页边距、栏宽、栏距）**：`1 pt = 20 twips`，`1 inch = 1440 twips`，`1 cm ≈ 567 twips`（精确 `566.93`），`1 mm ≈ 56.7 twips`。
  - A4 纵向：`widthTwips: 11906`，`heightTwips: 16838`（210mm × 297mm）。
  - 常见页边距：2.54cm = `1440`；3.18cm = `1800`；2.5cm = `1417`；2.6cm = `1474`；2.8cm = `1587`；3.0cm = `1701`；3.5cm = `1984`；3.7cm = `2098`。
- **EMU（浮动图片等比缩放 `widthEmu`）**：`1 cm = 360000 EMU`，`1 inch = 914400 EMU`，`1 pt = 12700 EMU`。
  - 例如：图宽 6cm → `widthEmu: 2160000`；图宽 12cm → `widthEmu: 4320000`；图宽 14cm → `widthEmu: 5040000`。

---

## 二、排版属性核心规则与参数互斥红线

1. **中英混排字体槽**：
   - 中文统一传 `font.name`（如 `"宋体"`、`"黑体"`、`"仿宋_GB2312"`、`"微软雅黑"`）；西文与数字显式传 `font.latinName`（如 `"Times New Roman"`、`"Arial"`）。
   - 仅当文档要求整体统一某中文字体且无单独西文字体要求时，才省略 `latinName`。
2. **行距三选一（严禁混传）**：
   - `paragraph.lineSpacing`（固定值，单位 `pt`，如 `20`、`22`、`28`）
   - `paragraph.lineSpacingMultiple`（多倍行距，如 `1.25`、`1.5`、`2`）
   - `paragraph.lineSpacingAtLeast`（最小值，单位 `pt`）
   - **红线**：同一 `paragraph` 对象中三者互斥，同时传入两个以上必触发 `INVALID_FORMAT_ARGUMENTS`。
3. **首行缩进与居中/标题的互斥**：
   - 中文正文首行缩进优先使用 `firstLineIndentChars: 2`（2 字符），必要时再用磅值 `firstLineIndent`。
   - **居中段落、标题、图题、表题、封面与落款**必须显式将首行缩进清零（`firstLineIndent: 0` 或 `firstLineIndentChars: 0`），否则居中会肉眼偏右。
   - 若原样式继承了字符缩进，需显式写 `0` 才能抵消继承值。
4. **段落操作与分节操作必须拆分**：
   - `scope: "sections"` 只接受 `sectionIndices` + `page`/`margins`/`columns`，**严禁**在同一个 operation 里混入 `paragraph` 或 `font`——必须拆成独立的段落 operation。
5. **命名样式严格受控**：
   - 局部调整一律使用直接格式（`scope: "indices"` / `"body"` / `"headings"` / `"text"`）。
   - **只有**用户明确说出“另存为样式‘名称’ / 新建样式‘名称’”时，才允许使用 `scope: "namedStyle"` 或 `"characterStyle"`，否则会被守卫拦截（422）。

---

## 三、高频复杂对象的标准调用契约

### 1. 表格排版（`format_content`）
- **读取确认**：先 `read_document(view="tables")` 获取 `tableIndex`（基于 `document.xml` 后代顺序的 0 起始索引）与 `topLevel`/`appearance`/`widthsMatchGrid`。
- **外观（`scope: "tableAppearance"`）**：设置 `borders`（支持 `top`/`bottom`/`left`/`right`/`insideH`/`insideV`，每边 `{ style, widthPt, color }`）与 `headerFill`（HEX 颜色如 `"#4472C4"`）。
  - 经典三线表：`top`/`bottom` 为 `widthPt: 1.5`，表头栏目线 `0.5`/`0.75`，`left`/`right`/`insideV` 为 `style: "none"`。
- **跨页与行高（`scope: "tableRows"`）**：表头行 `rowIndices: [0]` 设 `table: { repeatHeader: true, cantSplit: true }`；数据行设 `table: { cantSplit: true, autoRowHeight: true }`。
- **列宽适配（`scope: "fitTableWidth"`）**：按当前分节版心宽度等比收缩超宽表，可选 `columnRatios`。

### 2. 浮动图片与文本框（`format_content`）
- 浮动对象位于独立命名空间，**严禁**与正文段落 `indices` 混用；必须先 `read_document(view="floatingObjects")` 核对 `objectIndex` 与 `pictureName`。
- 环绕定位（`objectLayout: "rightSquare"` 或 `"topBottom"`）和等比缩放（`objectLayout: "resizeToWidth"` + `widthEmu`）**必须同时传入 `expectedName`**，且单次 `objectIndices` 长度限定为 1。
- 移入正文流（`inlinePicture` / `captionInFlow`）属于结构变更，必须有用户明确授权，且提交后**必须重读段落索引**。

### 3. 插入分节符与分栏（`format_content`）
- `scope: "splitSection"` **必须独立提交**（不可放入 `batches` 批量计划），且必须同时提供精准的 `paragraphIndex` 与 `expectedText` 作为边界锚点；提交后分节索引变化，必须重读 `sections` 视图。

### 4. 脚注与尾注（`format_content`）
- 先 `read_document(view="notes")` 确认 `kind`（`footnote`/`endnote`）与 `id`。
- `scope: "notes"` **必须按脚注或尾注独立提交**（不可放入 `batches`），精准修改单条注释时传入 `noteId` 或 `noteText`，绝不误伤另一类注释或正文引用上标。

### 5. 目录、页码、题注、编号、参考稿恢复（`format_structure`）
- 全部需要用户明确授权，且通过 `format_structure` 的 `action` 路由：
  - `header_footer`：页眉页脚（需明确 `sectionIndices`、`kind`、`variant`）
  - `page_numbers`：分节页码（仅写用户/快照绑定的分节规则，未授权分节严禁改动）
  - `update_toc` / `normalize_toc`：原生目录插入/替换/刷新与条目规范
  - `add_captions` / `normalize_captions`：新增或规范图表题注
  - `native_numbering`：转换为原生 Word 多级自动编号
  - `convert_tabular`：分列文字转原生表格（返回 `requiresReread: true`）
  - `restore_reference`：按绑定参考稿恢复 `cover` / `authorization` / `declaration`

---

## 四、正反调用示例（避坑速查）

**正确示例（分节与段落拆分）**：
```json
{
  "revision": 1,
  "operations": [
    { "scope": "sections", "sectionIndices": [0], "margins": { "top": 1440, "bottom": 1440 } },
    { "scope": "body", "font": { "name": "宋体", "latinName": "Times New Roman", "size": 12 }, "paragraph": { "firstLineIndentChars": 2, "lineSpacing": 20 } }
  ]
}
```

**错误示例（必触发 422 拦截）**：
- 把 `margins` 和 `paragraph` 塞在同一个 `scope: "sections"` 操作里；
- 在同一个 `paragraph` 里同时传 `lineSpacing: 20` 和 `lineSpacingMultiple: 1.5`；
- 在 `batches` 里夹带 `splitSection` 或 `notes`；
- 未读 `floatingObjects` 就盲传 `objectIndices: [0]` 且遗漏 `expectedName`。

---

## 五、交付前自检清单

1. 最新 `revision` 上的所有要求项是否都已有独立回读核验结果（工具回执或 `verify_document`）？
2. 是否存在 `requiresReread: true` 后未重读索引就继续写入的情况？
3. 是否误伤了未授权区域（封面、目录、签章、其他表格、另一类注释）？
4. 若涉及原生 TOC 或分节分页，是否如实说明了“属性/结构已核验，未验证 Word/WPS 实际视觉分页”？
