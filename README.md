# Pi DOCX Studio

本地运行的 DOCX 编辑与受控格式处理工作台，提供 Vue 编辑器、Node 本地文档服务及 Pi 源码 Agent 运行时。

## 启动

需要 Node.js 24.19 或更新兼容版本。源码使用 UTF-8。

```powershell
npm ci --ignore-scripts
npm --prefix vendor/pi ci --ignore-scripts
npm run prepare:pi
npm run build
npm start
```

唯一正式入口为 http://127.0.0.1:5173。后续在本项目修改并发布到该入口，不另建或保留隔离运行版。正式运行使用 `server/index.mjs`、`dist` 和 `data/documents/`；重新构建后重启同一个服务，不复制正式数据。

系统分层和数据流见 [系统架构](docs/architecture.md)。
项目目录、日常脚本和本地归档入口见 [目录说明](docs/project-layout.md)。

`prepare:pi` 调用 Pi 官方模型数据生成脚本，首次安装或更新 Pi 源码后联网执行；日常启动无需重复执行。发布包需包含生成的 `vendor/pi/packages/ai/src/providers/data/` 数据。

会话生命周期、持久化、自动上下文压缩与取消复用 Pi `AgentSession`。项目仅精简文档读取结果，不自行截断系统消息或重建通用压缩摘要。`npm run check:session` 验证自动/手动压缩及恢复后工具仍可调用。

## 本地模型配置

复制 `.env.example` 为项目根目录的 `.env`，填写 `OPENAI_API_KEY`。
`npm start` 启动时读取 `.env`。
系统环境变量优先于 `.env`。修改文件后需要重启服务。
服务重启后会重新加载文件，因此不需要每次在页面填写密钥。
页面“模型设置”仅临时覆盖当前进程，不会写回 `.env`。
`.env` 已被 Git 忽略；密钥不要使用 `VITE_` 前缀，以免暴露给前端。

```powershell
Copy-Item .env.example .env
# 编辑 .env 后启动同一个正式入口
npm start
```

## 当前功能

- 首页左框添加待改 DOCX，右框可选排版样板或库内模板，下方填写要求。只添加左稿可直接打开，不调用模型；一次性样板只在本机提取规则，不导入文稿列表或模板库。
- Vue 编辑器提供分页与手编。导出绑定发起时的文稿、保存修订和文件名；有未保存修改时可一键「保存并导出」。
- 「导出 DOCX」以当前保存修订为基础。Studio 重算可以定位的主目录和图表清单页码，下载前复排核对。仅有空原生目录域时，可按已有标题层级生成目录。手工目录或无法唯一定位的条目沿用保存值，界面提示原因。
- 每份文档只长期保存一份 `working.docx`，不改写导入来源，也不提供历史版本恢复。排版中可下载已同步的当前保存稿。
- 含前置页版式的样稿会在本机暂存。超过 24 小时且未被模板库或可续做任务引用的样稿，会在服务运行期间定期清理。每个数据目录只能由一个 Studio 实例打开。
- 校排结束、暂停或失败后自动保留已提交修改并解锁，不要求确认保留。文稿未变时可继续未完成项；另行写入后，不再使用旧任务定位。
- 在“模型设置”中配置 OpenAI Chat Completions 兼容服务。也可通过 `OPENAI_API_KEY`、`PI_API_BASE_URL`、`PI_MODEL` 设置启动默认值。页面输入的密钥只保存在服务进程内存，文件配置则在每次启动时加载；浏览器聊天会向所配置的模型服务发送指令和文档结构摘要。
- 格式写入经过白名单校验、结构保护比较和保存重读；未验证的复杂文档边界会在验证信息中注明。

## 验证

```powershell
npm run check
```

发布验收使用 `npm run check:release`。浏览器测试默认使用本地 Playwright Chromium，可先运行 `npx playwright-core install chromium`，或通过 `PI_CHROME` 使用已安装的 Chrome。

检查覆盖服务端、API、会话、前端、合成 DOCX 和生产构建。自动化检查使用临时数据，不保留第二套运行版。详见 [验证指南](docs/verification.md)。

## Pi 源码与依赖

Pi 源码位于 `vendor/pi`，上游 https://github.com/earendil-works/pi ，MIT 许可证；基线为 v1.4.0，提交 `4a080252f06caf63a525d7873c5d94d3c23887e0`。运行时通过上游 source-resolver 加载本地 TypeScript 源码，并非另装 Pi SDK。

`@docx-editor.dev/vue` 和 `core` 2.33.0（Apache-2.0）只用于浏览器显示、分页与手动编辑。Agent 写入由自研 OOXML 内核完成。浏览器分页不是 Word/WPS 的视觉验收；复杂 DOCX 手编往返需用目标办公软件核对。

`vendor/pi` 以源码快照纳入仓库，克隆后不需要初始化子模块；其上游许可证和源码一并保留。首次安装仍需执行 `npm run prepare:pi` 生成模型数据。

## 本地交付验收

已在 Windows 从临时源码副本安装锁定依赖、生成 Pi 模型数据和构建，完成真实长稿的打开、滚动和导出。公开报告的表格底纹和页脚，以及公开合同的正文和签署栏通过真实模型与下载件验收。三份长稿从 Studio 下载定稿，139 个目录页码均通过重开核验。 [产品质量与发布验收](docs/product-quality-research.md)

## 仓库提交边界

提交应用源码、测试、脚本、文档与技能、公共静态资源、锁文件和第三方许可证。
不提交 `.env`、依赖、构建产物、`data/` 下的文档与会话、`output/` 下的测试资料、浏览器调试记录或日志。自动检查的临时文件用完即清理；手动诊断结果按用途放入 `output/`。
`.env.example` 仅提供无密钥的通用配置示例；实际服务地址与模型请按自己的服务填写。
