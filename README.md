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

唯一正式入口为 http://127.0.0.1:5173。正式运行使用 `server/index.mjs` 和 `dist`。重新构建后重启同一个服务，文稿继续从原有的用户目录读取。

系统分层和数据流见 [系统架构](docs/architecture.md)。
项目目录、日常脚本和本地归档入口见 [目录说明](docs/project-layout.md)。

`prepare:pi` 调用 Pi 官方模型数据生成脚本，首次安装或更新 Pi 源码后联网执行；日常启动无需重复执行。发布包需包含生成的 `vendor/pi/packages/ai/src/providers/data/` 数据。

会话生命周期、持久化、自动上下文压缩与取消复用 Pi `AgentSession`。项目仅精简文档读取结果，不自行截断系统消息或重建通用压缩摘要。`npm run check:session` 验证自动/手动压缩及恢复后工具仍可调用。

## 用户账户与内置模型

后台由服务器上的账户服务、MySQL 和管理网页组成。管理前端位于 [admin](admin/README.md)，由账户服务提供。用户电脑只运行文档工作台，填 `ACCOUNT_SERVICE_URL` 指向服务器的 HTTPS 地址。工作台会从后台读取模型名称。连到账户服务后，用户先用邮箱登录或注册，再进入文档工作台；有效会话会在下次打开时恢复。登录后可在左下角查看账号和余额。积分只用于模型任务，余额为零仍可手动编辑、保存和导出。

工作台按用户 ID 在本机保存文稿、排版历史和模板。Windows 默认目录为 `%LOCALAPPDATA%\文序\accounts\<用户ID>\documents`。配置 `DOCX_DATA_DIR` 时，登录账号的目录为其下的 `accounts/<用户ID>/documents`。原共享目录的文稿可以从原文件重新导入。导出的 Word 文件按浏览器设置保存。

从左下角账户面板选择「退出 / 切换账号」。工作台先保存当前编辑，再回到登录页。内置 AI 会将任务所需的文本或结构传给账户服务，由后者转发模型。账户数据库保存账号、会话摘要、积分流水和 Token 用量。

登录后可从首页主题切换按钮左侧提交文字反馈。管理员在后台「用户反馈」页查看提交人、时间和内容。

默认 10,000 Token = 1 积分，新账号余额为 0，可按需在后台发放。小范围试用时可设置 `TRIAL_TOKENS` 给每个新账号初始试用余额。用 `TOKENS_PER_POINT` 可调整积分比例。历史流水和账户余额以 Token 存储，换算比例变更后按新比例显示。每次模型调用按供应商返回的输入和输出 Token 总数结算，缓存命中属于输入的一部分。用量缺失的调用标记为「用量待确认」，暂不扣积分，并暂停该账号的模型调用。管理员核对后可在用量记录中解除暂停。开跑时需要正余额，最后一笔实际用量可能使余额为负，随后需补足才可继续。此版本用邮箱作为登录名，邮箱所有权未经验证。

账户回归测试可通过 `npm run check:tests` 运行。
先构建工作台和管理后台，再用 `npm run check:account-entry` 验证登录和反馈的浏览器流程。

### 部署到账户服务器

用一台服务器运行账户服务和 MySQL。管理网页由账户服务提供，服务器无需启动文档工作台或安装 Pi 的源码依赖。推荐步骤：

1. 在项目目录运行 `npm ci --ignore-scripts` 安装账户服务依赖；通过 `npm --prefix admin ci --ignore-scripts` 和 `npm run build:admin` 独立构建管理网页，也可以直接部署预编译的 `admin/dist/`。
2. 在服务器将 [配置模板](.env.example) 复制为 `.env`。填写 `MYSQL_URL`、对外的 `ACCOUNT_PUBLIC_ORIGIN`、管理员及模型配置。正式部署必须提供 MySQL 连接和 HTTPS 地址。后台使用账号 admin 登录；ADMIN_EMAIL 用于关联数据库里的管理员记录。修改 ADMIN_PASSWORD 后重启会更新密码并使旧会话失效。对外部署的管理员密码至少 12 个字符；模型须支持 Chat Completions 流式用量。
3. 运行 `npm run start:accounts`。由 HTTPS 反向代理转发到账户服务的本机端口，聊天流不要缓冲。MySQL 端口留在本机或内网。
4. 打开 HTTPS 地址下的 `/admin/`，验证管理员登录和用户列表；再把客户端的 `ACCOUNT_SERVICE_URL` 指向这个 HTTPS 地址，验证用户注册和积分扣减。客户端只配置账户服务地址。

### 可选配置

账户服务默认监听服务器的 `127.0.0.1:5180`，由同机 HTTPS 反向代理对外提供服务。若用 `ACCOUNT_PORT` 修改内部端口，同步修改反向代理的转发端口。

仅在本机验证时，`ACCOUNT_PUBLIC_ORIGIN=http://127.0.0.1:5180` 可与默认监听配合使用；`ACCOUNT_SERVICE_URL` 填同一地址，`MYSQL_URL` 仍指向实际的 MySQL 库。对外部署必须使用 HTTPS。

### 正式环境使用 MySQL

准备 MySQL 8.0 和一个独立的空数据库（字符集 `utf8mb4`）。建一个应用用户，为该数据库授予 `SELECT、INSERT、UPDATE、DELETE、CREATE、REFERENCES` 权限。按 [环境变量示例](.env.example) 在 `.env` 配置 `MYSQL_URL`，账号或密码包含 URL 保留字符时需百分号编码。连接远程 MySQL 会验证 TLS 证书，地址须使用证书中的主机名；服务使用私有 CA 时配置 `MYSQL_CA_FILE`。本机联调只需设置 `MYSQL_URL=mysql://用户名:密码@127.0.0.1:3306/库名`，不需要配置公钥文件。

账户服务仅使用 MySQL。工作台的文稿是本机文件，不需要数据库。

真库测试使用专用空数据库。将测试连接串设为 `TEST_MYSQL_URL` 后运行 `node --test test/accounts-mysql.test.mjs`；该测试会在专用库中留下测试记录。

## 当前功能

- 首页左框添加待改 DOCX，右框可选排版样板或库内模板，下方填写要求。只添加左稿可直接打开，不调用模型；一次性样板只在本机提取规则，不导入文稿列表或模板库。
- 确认旧截图与可编辑表格重复后，可在整篇套版时补充「移除表题附带的浮动截图」。系统只处理能定位到表题及其后可编辑表格的目标，并回读移除数量。
- Vue 编辑器提供分页与手编。导出绑定发起时的文稿、保存修订和文件名；有未保存修改时可一键「保存并导出」。
- 「导出 DOCX」直接下载当前保存的版本，并保留文件中已有的目录、域和页码。
- 文稿列表每条只对应一份当前 `working.docx`。再次保存或排版时更新该文件，原稿和导出件互相独立。排版过程中为任务续做或异常恢复暂存的文件由程序管理，不会加入文稿列表。
- 含前置页版式的样稿会在本机暂存。超过 24 小时且未被模板库或可续做任务引用的样稿，会在服务运行期间定期清理。每个数据目录只能由一个 Studio 实例打开。`.workspace.lock` 是系统锁使用的普通文件；程序退出后锁会释放，即使文件还在。升级到原生锁前，先关闭使用同一目录的旧版本。
- 校排结束、暂停或失败后自动保留已提交修改并解锁，不要求确认保留。文稿未变时可继续未完成项；另行写入后，不再使用旧任务定位。
- 在“模型设置”中配置 OpenAI Chat Completions 兼容服务。也可通过 `MODEL_API_KEY`、`MODEL_BASE_URL`、`MODEL_ID` 设置启动默认值。页面输入的密钥只保存在服务进程内存，文件配置则在每次启动时加载；浏览器聊天会向所配置的模型服务发送指令和文档结构摘要。
- 格式写入经过白名单校验、结构保护比较和保存重读；未验证的复杂文档边界会在验证信息中注明。

## 验证

```powershell
npm run check
```

发布验收使用 `npm run check:release`。浏览器测试默认使用本地 Playwright Chromium，可先运行 `npx playwright-core install chromium`，或通过 `CHROME_PATH` 使用已安装的 Chrome。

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
