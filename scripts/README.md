# 脚本入口

优先使用仓库根目录的 `npm run` 命令；默认检查不调用生产模型。

| 用途 | 入口 |
| --- | --- |
| 全量回归、类型检查和生产构建 | `npm run check` |
| 发布验收 | `npm run check:release`，包含浏览器回归及两套运行依赖检查 |
| DOCX 自检、Pi 源码检查 | `npm run check:docx`、`npm run check:pi` |
| 浏览器验证 | 正式入口只读检查；需要写入的自动化用例使用临时合成数据，并自动关闭测试服务 |
| 额外本地审计 | `npm run check:audit`，报告在 `output/diagnostics/` |
| 读取与上下文基准 | `node scripts/benchmark-agent-inspection.mjs` |
| 格式 Worker 性能探针 | `node scripts/prepare-performance-probe.mjs` |
| 三份本地论文清样兼容回归 | `node scripts/check-local-thesis-compatibility.mjs "测试文档"`（可选，不调用模型） |
| 本地分节与分栏预览、导出 | `node --import ./vendor/pi/packages/coding-agent/src/experimental/source-resolver.ts scripts/check-section-column-preview.mjs <隔离构建目录>` |
| 浮动图片环绕预览、导出 | `node --import ./vendor/pi/packages/coding-agent/src/experimental/source-resolver.ts scripts/check-floating-picture-preview.mjs <隔离构建目录>` |
| 脚注尾注预览、导出 | `node --import ./vendor/pi/packages/coding-agent/src/experimental/source-resolver.ts scripts/check-note-preview.mjs <隔离构建目录>` |
| 首页双上传、一次性样板与导出 | `node --import ./vendor/pi/packages/coding-agent/src/experimental/source-resolver.ts scripts/check-home-sample.mjs <隔离构建目录>`（本机模拟模型） |
| Agent 保存时的阅读位置、换稿与导出 | `node --import ./vendor/pi/packages/coding-agent/src/experimental/source-resolver.ts scripts/check-preview-reading.mjs <隔离构建目录>`（本机模拟模型） |

本地论文回归只读取 `sample-01-clean.docx` 至 `sample-03-clean.docx`，用 SHA-256 锁定已核对样本。它按固定角色规则和已确认的分节范围走真实 Worker，检查写入前的结构状态、最终属性和保真，并将测试 DOCX 及 `compatibility.json` 写到 `output/user-thesis-test/compatibility-*`。回归通过包括可预期的安全阻塞，不等于三份论文全部达标；不验证模型自主划分分节或实际页码。不要提交本地论文或导出稿。


浏览器预览检查需要 Playwright Core 和 Chromium。可以用 `PLAYWRIGHT_CORE_PATH` 指定模块（Windows 绝对路径使用 `file:` URL），用 `CHROME_PATH` 指定本机 Chrome。脚本只用内生合成稿，通过隔离 API 保存后读取指定修订，测量实际浏览器显示并校验下载字节；不用生产模型、不保存截图、不读取正式工作区。

其余脚本是按需运行的浏览器检查、故障复现和历史诊断，不是全量回归的入口。`*-live.mjs` 和模型连接诊断可能调用配置的模型或依赖隔离服务；`*-real.mjs`、历史重放和修复脚本可能读取特定文档或前置产物。不要把它们批量运行，也不要用正常工作区作为测试输入。参见 [验证指南](../docs/verification.md) 和 [测试工作区说明](../docs/test-workspace-isolation.md)。

已退出日常使用的脚本见[历史诊断脚本](../docs/archive/scripts/README.md)。

分节分栏、浮动图片、脚注尾注、图片变换和复杂图片的浏览器测试使用临时测试构建。运行 `npm run build -- --mode browser-tests --outDir <临时目录>` 后，把该目录传给对应脚本。
