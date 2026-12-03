# 系统架构

文序 DOCX Studio 是本地运行的模块化单体：Vue 浏览器前端、一个 Node.js 文档服务，以及该服务内的文档 Worker 线程。服务端已保存的 DOCX 是正式工作稿。

```mermaid
flowchart TD
    Editor[浏览器编辑器：分页与手改] -->|DOCX + revision| API[本地 HTTP API]
    Chat[浏览器对话助手] -->|校排指令| API
    API --> Pi[Pi AgentSession]
    Pi <-->|指令、文档摘要、工具调用| Model[配置的模型服务]
    Pi -->|读取、修改、检查| Flow[DocumentWorkflow]
    Flow <-->|读取候选、修改和校验| Worker[OOXML Worker]
    Flow -->|通过校验后提交| Store[DocumentStore]
    Store -->|候选稿更新| API
    API -->|手动保存、导出、任务撤销| Store
    Store <--> Disk[单一工作稿、元数据与短期提交日志]
    Store -->|提交事件| API
    API -->|SSE 进度及版本通知| Chat
    API -->|候选稿预览或正式 DOCX| Editor
```

## 模块边界

| 模块 | 入口 | 职责 |
| --- | --- | --- |
| 浏览器工作台 | [`src/App.vue`](../src/App.vue)、[`useStudioWorkspace.ts`](../src/composables/useStudioWorkspace.ts) | 分页编辑、手动保存、聊天、同步及导出 |
| API 与会话 | [`server/api.mjs`](../server/api.mjs)、[`pi-session.mjs`](../server/pi-session.mjs) | HTTP、流式事件、文档工具注册；复用 Pi 的会话持久化、压缩与取消 |
| Agent 工具边界 | [`document-toolset.mjs`](../server/document-toolset.mjs)、[`document-tool-policy.mjs`](../server/document-tool-policy.mjs)、[`document-tool-execution.mjs`](../server/document-tool-execution.mjs) | 三个模型入口、操作授权、读取复用、失败记忆、证据与报告投影 |
| 任务协调 | [`task-coordinator.mjs`](../server/task-coordinator.mjs)、[`task-checklist.mjs`](../server/task-checklist.mjs) | 管理当前稿核验证据、任务续跑与终态恢复；不接管 Pi 会话循环 |
| 文档执行 | [`workflow.mjs`](../server/document/workflow.mjs)、[`batch-compute.mjs`](../server/document/batch-compute.mjs) | 校验版本、执行修改批次、比较受保护内容并回读验证 |
| 本地存储 | [`store.mjs`](../server/store.mjs)、[`working-file.mjs`](../server/document/working-file.mjs) | 单一当前稿、内部修订、提交凭证与短期任务基线 |

OOXML 部件统一通过 [`encodeXml`](../server/document/word-parts.mjs) 序列化；目录、编号、样式等操作仍独立验证各自的写入与保真条件。前端消息展示与 HTTP 对话回读使用同一个[历史消息解析函数](../shared/chat-user-message.ts)。

## 内部职责边界

- [`api.mjs`](../server/api.mjs) 组装 HTTP 服务和任务运行，[`document-sessions.mjs`](../server/document-sessions.mjs) 创建、恢复和缓存 Pi 会话。[`http-routes.mjs`](../server/http-routes.mjs) 分发 HTTP 请求，[`chat-request.mjs`](../server/chat-request.mjs) 校验聊天请求并解析续做范围和模板来源。[`document-tools.mjs`](../server/document-tools.mjs) 实现文档操作，由三个模型工具按任务权限分派。
- [`useStudioWorkspace.ts`](../src/composables/useStudioWorkspace.ts) 管理工作台和聊天生命周期。[`workspace-document-io.ts`](../src/composables/workspace-document-io.ts) 处理保存、导出和已提交稿同步。[`workspace-reply-stream.ts`](../src/composables/workspace-reply-stream.ts) 处理单次回复的文本分段和计时。
- [样板提取入口](../server/document/templates/template-extract.mjs) 统一收集样本和待确认项。字号、字体与段落样式由[文本规则](../server/document/templates/extract-text-rules.mjs)提取，页面、目录、编号与表格由[结构规则](../server/document/templates/extract-structure-rules.mjs)提取。[template-verification.mjs](../server/document/templates/template-verification.mjs) 负责写入后的规则回读。
- 排版过程中，候选稿分批更新编辑器预览。提交或取消时，编辑器同步对应的正式修订。正式稿下载绑定文档 ID 和修订号，服务端返回对应 DOCX 字节。
- 目录和格式写入从 [structure-read.mjs](../server/document/structure-read.mjs) 获取结构数据。供 Agent 和模板使用的 [structure.mjs](../server/document/structure.mjs) 还提供样板范围和版式诊断。
- [`format.mjs`](../server/document/format.mjs) 分发文档格式操作。[`text-range-format.mjs`](../server/document/styles/text-range-format.mjs) 定位并调整指定字符，回读目标属性并核对非目标内容。
- rules.mjs 按操作域校验，plan-audit.mjs 按目标域核验；保留原分支顺序、拒绝条件与证据生成。

## Agent 读取与校验

- Pi 负责会话、上下文压缩和工具循环。读取按字节和条数分页；超大核验和检查报告以摘要加 `read_task_report` 续读，完整报告只在本次运行中按限额保留，暂停、重启或淘汰后需要重新读取当前稿。历史读取在模型投影中去重、裁剪；不改持久会话、写入回执和错误结果。
- 原始要求和历次补充从宿主任务记录读取。模型请求附当前修订、原要求、最新补充及简短剩余清单；该快照不写入 Pi 会话。`read_task_request` 传 `index` 读原文，不传则以 `offset` 分页读清单；旧版证据仍须复验。
- 宿主复用 Pi 工具阶段白名单和 `finishTurn`。单段任务使用窄入口；普通任务按原请求开放专项，分批与单批共享一份操作参数。首次有效定位与新的宿主证据算进展，修订号和模型新增的待办 ID 不单独算进展；连续 4 个工具轮无进展或达到 160 个助手轮次时停止。外层无进展最多补一次请求，有依赖用户决定的事项不反复催模型。
- 文件解析、读取投影和模板提取分开：模型读取预算不裁剪引擎的文档结构；模板提取从完整结构读样板，不从模型收到的摘要猜格式。无法确定的固定字体不进入规则。
- 模板编辑器使用只读提取回填，按属性保留样板未能提供的设置，用户明确保存才更新模板；模板库的提取新建仍是独立操作。
- 首页套版与模板库共用前置页执行逻辑。能识别版式区域的样板 DOCX 在本地工作区按 SHA-256 保存，续做按摘要读取同一份来源。引擎只向能够对应的文稿段落写入样板格式，保留文稿的字段值、图片引用及分节。套版回执单独标记前置页版式待验，分页证据只能关闭对应的分页检查。
- 结构审计只对实际目标执行，同一任务、同一修订复用审计结果。操作的属性回读和受保护内容检查不因此跳过。
- 明确的全文段落格式请求由 Pi 提交角色规则，不传段落索引。`full-format-task.mjs` 用现有 Worker 从任务起点锁定目标、识别依据和保护范围，在执行前与任务结果一同落盘；已达标目标不重写，无法安全归类的段落原样保留并报告。
- 全文任务只允许宿主按清单写入。最终稿同一修订同时核对目标属性和起点保真，保真按授权属性、原段落和 OOXML 部件比较，不用对象计数替代。暂停后用持久清单与当前稿核对差异，不重新请求模型决定目标。该流程不验收实际分页或目录页码。

## 写入与恢复

- 导入初始化 `working.docx`；原始上传来源不变。手编保存提交 DOCX 和内部修订，服务端拒绝过期写入、丢失原有部件以及对受保护自定义属性、批注、脚注和尾注部件的非等价修改。这不是整包保真担保。
- 校排逐批验证与提交。`working.docx` 是唯一长期保存的文档。候选稿和元数据先落盘，再原子替换工作稿；短期提交记录用前后哈希区分未提交与已替换，重开时补齐元数据。无法识别的字节拒读，不回退旧稿。
- 可独立解析的要求由宿主锁定目标与期望属性，按当前稿回读结案，不接受模型将写入回执或同对象其他属性当成通过。已符合时不提交，同部件重包也不增加修订。开放式排版可以保留已做的改动，但不能宣称未独立核验的要求已全部完成。目录页码的实际准确性另行核验。
- 旧证据只有在提交链证明索引未变、核验范围未缩减且当前属性仍满足时才能沿用。批次计划按引擎实际命中的段落复验；结构变化后旧位置证据失效。已失败或中断的计划保留历史状态，最终核验记录当前修订；属性满足时无需重放已保存操作。
- 校排停止后保留已提交修改，解除写入限制，不要求手动确认。重开时仅在任务 ID、当前修订与提交记录一致时补齐终态；缺少可靠终态时标记为暂停，不能推断已验收。原稿未改变时可续做；后续独立写入清除旧续做入口，不重放旧索引。
- 不保留文档历史、初始稿副本或部件库存。尚可续做的已写入任务最多保留一份临时验收基线，结案或失效后释放。DOCX 自身被删除或损坏时，应用不提供找回旧稿的能力。
- SSE 加载已提交工作稿；编辑器同步后，运行中的 Agent 不阻塞读取当前已保存稿。下载绑定文档 ID 和所见修订，冲突要求重新下载；手编保存失败不导出旧稿。
- 默认数据目录为 `data/documents/`，可用 `DOCX_DATA_DIR` 指定独立工作区。单稿格式不迁移旧工作区，旧格式与无法读取的元数据独立报告，不自动删除。不同服务进程不可共享同一个写入目录。

文档处理进程在本机运行；模型请求会把指令和必要的文档工具结果发送给配置的模型服务。属性回读通过不等于 Word/WPS 的分页视觉验收，目录页码也需由办公软件更新。

参见[文档工具能力与边界](document-capabilities.md)和[验证指南](verification.md)。
