# 项目目录说明

| 目录 | 用途 |
| --- | --- |
| `src/`、`public/` | Vue 编辑器、界面和静态资源 |
| `server/`、`shared/` | Node 服务、OOXML 引擎、任务协调及前后端共享规则 |
| `server/document/` | DOCX 结构读取、版本提交和对象操作。对象按 `tables`、`sections`、`styles`、`directory`、`objects`、`front-matter` 归组，业务逻辑位于 `templates` 和 `tasks` |
| `test/` | 自动化回归与合成测试夹具 |
| `scripts/` | 项目命令和人工诊断入口，见 [脚本说明](../scripts/README.md) |
| `docs/` | [架构](architecture.md)、[功能边界](document-capabilities.md)、[验证](verification.md)等当前文档 |
| `docs/skills/` | 应用运行时读取的排版技能，不是历史资料 |
| `docs/archive/` | 早期设计、专项验收与[历史诊断脚本](archive/scripts/README.md)，不属于当前运行或回归入口 |
| `vendor/pi/`、`third-party/` | 固定版本的 Pi 源码及第三方许可 |

## 按功能找代码

| 想改什么 | 从哪里读 |
| --- | --- |
| 首页、侧栏和移动端抽屉 | [应用入口](../src/App.vue)、[布局与焦点](../src/composables/workspace-viewport.ts)、[全局样式入口](../src/style.css) |
| 模板表单和样板规则 | [模板表单](../src/components/LayoutTemplatesPage.vue)、[表单转换](../src/lib/template-editor-rules.ts)、[样板提取](../server/document/templates/template-extract.mjs) |
| 模型如何读取和修改文稿 | [API 入口](../server/api.mjs)、[会话创建](../server/document-sessions.mjs)、[文档工具](../server/document-tools.mjs) |
| DOCX 格式写入和交付 | [格式分发](../server/document/format.mjs)、[共享 OOXML 属性](../shared/ooxml-format-properties.mjs)、[保存与导出](../src/composables/workspace-document-io.ts) |
| 浏览器专项回归 | [脚本入口](../scripts/README.md)、[隔离浏览器工作区](../scripts/browser-preview-workspace.mjs) |

## 本机数据和产物

- `data/documents/` 是默认工作区，包含文稿、会话和模板，**不要作为缓存清理**。自动化测试使用系统临时目录中的合成数据，结束后释放；不保留第二套运行实例。
- `.env` 是本机配置；`.env.example` 是可提交的示例。`.pi/goals/` 和 `.pi/plan/` 保存本地工作记录，不提交。
- 根目录和 `vendor/pi/` 下的 `node_modules/` 都是可重装的依赖，不提交；本机合计约 662 MiB。`vendor/pi/` 本身是运行时加载的源码，不是可删除的缓存。`dist/` 是当前构建，正在使用时不要清理。
- `测试文档/` 是本机论文样本目录，不提交。三份 `sample-*-clean.docx` 是可选的本地兼容性回归输入，不是运行依赖；原始论文也不是生成产物。自动检查临时文件使用系统临时目录或会话 scratch。

## 本机产物的清理边界

以下体积来自本次本机盘点，不代表发布包大小。

| 路径 | 约占用 | 处理 |
| --- | --- | --- |
| `output/archive/pre-cleanup/` | 208 MiB | 已清理中间稿、日志和渲染图；保留原件、初始稿、最新稿、最终结果及报告。原 `manifest.json` 是归档时的记录，须结合 `output/archive/pre-cleanup-removed.jsonl` 判断哪些文件仍可恢复。 |
| `output/user-thesis-test/`、`output/thesis-quality/` | 244 MiB | 历史论文验收报告和导出稿。有报告引用与不可复现的模型结果，未删除。以后优先保留报告、必要证据和代表性稿；不要把旧结果当作当前验收。 |
| `output/visual-runtime/`（已清理） | 0 | 已移除退役的独立配置、旧沙箱副本和历史构建。 |
| `output/test-fixtures/` | 5 MiB | 公开测试夹具与署名文件；视觉负载脚本使用其中的中文论文夹具。 |
| `output/diagnostics/` | 不足 1 MiB | 验收与诊断记录，不是运行依赖。 |

上轮移除了无引用的旧首页组件，并归档四个缺少历史输入的脚本。本轮从旧归档清理了 304 个文件，合计约 546.62 MiB；`output/` 清理后约 477.48 MiB。未对其余验收目录做批量去重，以免断开报告引用。不要整体删除 `output/`，其中仍有启动与复核所需文件。
