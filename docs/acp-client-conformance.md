# ACP v1 客户端合规核对表

基线：[官方 v1](https://agentclientprotocol.com/protocol/v1/overview)、[本地规范快照](ACP/README.md) 和 `@agentclientprotocol/sdk` 2.16.1 的稳定 v1 入口。范围是 DSH 插件作为 Client 的义务，不把 Agent 专属条款、可选能力未实现或实验版 v2 算作客户端违规。Schema 重复条款合并到对应功能。

在仓库根目录执行 `pnpm run typecheck` 和 `pnpm test`。下表中的测试名相对于 `packages/plugin-dsh/tests/`，省略 `.test.ts`。**代码**表示已静态核对，**宿主**表示仍需在真实 DSH 环境验收；测试名是对应场景的回归入口，不代表官方认证。

## 必须遵守（MUST / MUST NOT）

| 规范 | 客户端检查点 | 核对依据 |
| --- | --- | --- |
| [概览](ACP/00-overview.md)、[初始化](ACP/01-initialization.md) | 先 `initialize`，发送所支持的最高版本，校验协议版本，再建会、发送 prompt；缺失能力不视为支持 | `session-options`、`service`、`wire-compat`；代码 `Link.start` |
| [认证](ACP/02-authentication.md) | 未声明 `auth.status` / `auth.logout` 不查询、不登出；terminal 方法不走 `authenticate` | `service`、`wire-compat`、`acp-v1` |
| [认证](ACP/02-authentication.md) | 未知状态按 unknown；账号字段仅展示，不用来判定身份、登录需要或稳定标识 | 代码 `Auth`、`Link.authenticate` |
| [会话](ACP/03-session-setup.md) | `loadSession`、`resume`、`close` 分别协商；恢复带原会话 ID、cwd 和 MCP；关闭仅对活动会话发出 | `service`、`session-options`、`wire-compat`、`acp-gaps` |
| [工作区](ACP/03-session-setup.md#working-directory) | 绝对 cwd 作为相对路径基准；附加目录按能力发送绝对路径全量列表，恢复不从旧列表推断 | `working-directory`、`session-options`；代码 `Link.workspace` |
| [系统提示](ACP/03-session-setup.md#system-prompt) | 仅向声明支持的 Agent 发送，override 单独协商；非空文本块 | `acp-gaps`、`session-options` |
| [MCP](ACP/03-session-setup.md#mcp-servers)、[Schema](ACP/23-schema.md#mcpserverstdio) | stdio 可执行文件为绝对路径；HTTP、SSE 逐项检查能力；不发送无效旧配置 | `session-options`；代码 `Link.options` |
| [列表](ACP/04-session-list.md) | 协商 list；游标原样透传、不持久化，缺失即结束；不合并列表里的附加目录 | `service`、`wire-compat`；代码 `History` |
| [删除](ACP/05-session-delete.md)、[标题](ACP/10-session-titles.md) | 协商 delete / title，未声明不调用 | `wire-compat`、`acp-v1` |
| [输入](ACP/23-schema.md#promptrequest) | 界面与发送均遵循 image、audio、embeddedContext；默认只发 text / resource_link | `prompt-capabilities`、`service` |
| [轮次](ACP/06-prompt-turn.md)、[工具审批](ACP/08-tool-call.md) | 发送 `session/cancel` 时主动答复本会话待审批请求 `cancelled`，不依赖 Agent 二次取消 | `service`、`native-interactions`、`subagent-interactions` |
| [跨会话消息](ACP/06-prompt-turn.md#session-directed-messages) | 不按相同 messageId 推断跨会话关联，不代转、不补造对端消息 | `acp-v1`；代码 `transcripts`、`project` |
| [计划](ACP/11-agent-plan.md) | 旧清单整表替换；新计划按 planId 替换或移除；未知删除在界面和交接中均忽略 | `acp-v1`、`context-handoff` |
| [交互](ACP/09-elicitation.md) | 标明请求者，允许审阅、修改、拒绝、取消；未知模式和字段不冒充已知控件，不用表单收集凭据 | `service`、`native-interactions`、`regressions`；宿主检查卡片 |
| [URL](ACP/09-elicitation.md#url-security) | 显示主机和完整 URL、用户同意后才打开、不预取、隔离浏览上下文；完成 ID 不解析，忽略未知或重复完成 | `service`、`idle-release`；代码 `Interactions`、`messages.tsx`；宿主检查浏览器隔离 |
| [文件](ACP/12-file-system.md)、[终端](ACP/13-terminals.md) | 读写路径为绝对路径；写入允许创建文件；字节截断保留完整 UTF-8 字符 | `native-interactions`、`regressions`；代码 `LocalTools` |
| [配置](ACP/14-session-config-options.md) | 未知或缺失 category 不影响通用选项；运行中 select 必须是允许值，boolean 必须为布尔值；旧模式仅限已公布的 ID | `model-options`、`session-options` |
| [预查询](ACP/14-session-config-options.md#querying-options) | 仅 `sessionCapabilities.options` 可用时查询；仅支持 load 或 resume 时携带已有 ID；只发 cwd、附加目录及可选 ID，不发 MCP | `session-options`、`wire-compat` |
| [初始值](ACP/14-session-config-options.md#initial-values) | 三种 setup 均按能力发送数组，布尔值带 `type: "boolean"` 且已协商；无更改省略，拒绝重复 ID 和畸形项，以 setup 响应为准 | `session-options` |
| [子会话](ACP/17-subagents.md#restricted-methods) | 不单独 load、resume、prompt、close 或编辑子会话；不提供子命令，不推断子配置；只有当前 cancel 能力允许取消 | `acp-v1`、`session-options`；代码 `Link.checkRoot`、`Link.cancelChild` |
| [子会话重放](ACP/17-subagents.md#loading-and-resuming) | load 回放不赋予实时状态、配置、控制权或工作区；resume 更新为实时；失败清理；断线或 unknown 不推断结果 | `acp-gaps`、`acp-v1`、`idle-release`；代码 `Children`、`Link.startSession` |
| [子会话交互](ACP/17-subagents.md#pending-requests) | 归属不变，一次响应；父轮次结束或取消不代替子会话取消；子会话确认 cancelled 或关闭再清理 | `subagent-interactions`、`acp-v1` |
| [用量](ACP/17-subagents.md#usage-and-cost) | 不向父成本重复累加子成本，窗口用量分会话展示 | 代码 `transcripts`、`Transcript` |
| [传输](ACP/18-transports.md)、[请求取消](ACP/19-cancellation.md) | UTF-8、逐行 JSON-RPC；通知无响应；取消请求后返回有效结果或 `-32800` | `wire-compat`、`session-options`；SDK `ndJsonStream` |
| [错误](ACP/20-error.md)、[扩展](ACP/21-extensibility.md) | 未知错误视作失败，扩展请求按原 ID 回复；不向协议对象顶层添加私有数据，不依赖外部 `_meta` 的含义 | `wire-compat`、`service`；代码 `Link` |

## 建议遵守（SHOULD / SHOULD NOT）

| 规范 | 检查点与实现取舍 | 核对依据 |
| --- | --- | --- |
| 初始化、传输 | 使用 stdio、发送名称和版本；版本不兼容时关闭并报错 | `acp-gaps`；代码 `Link.start` |
| 认证 | 终端登录逐参数传递、展示追加参数和环境、限制重解析程序与敏感环境覆盖；登出后重新连接，不记录账户详情 | `acp-v1`、`service`；代码 `terminal-login.ts`、`login-terminal.tsx` |
| 会话、标题 | close / delete 的 `-32002` 视为成功；以响应中的实际标题为准，不依赖后续通知 | `acp-gaps`、`title-sync` |
| 工作区、系统提示、MCP | 仅用用户配置的目录及系统提示；恢复重发当前配置，用户手动修改后可能与创建时不同；不从 Agent 文本导入服务器，凭据走钥匙串 | `service`、`session-options`；代码 `AgentStore` |
| 提示与工具 | 立即显示取消，仍接受后续工具更新；失联超时后隔离会话；工具位置不自动打开工作区外文件 | `acp-v1`、`live`；代码 `References.files` |
| 配置与模式 | 不轮询；按返回顺序提交；优先非空 configOptions，忽略未知类型。模型与推理强度可进入宿主模型菜单，其他选项保持相对顺序，speed 与 model_config 不一定与模型同菜单 | `session-options`、`model-options`；代码 `Options` |
| 交互 | 校验返回值、预填默认值、展示请求信息与域名、警示 Punycode；URL 完成通知可缺省，接受后最多单独阻止回收 15 分钟 | `idle-release`、`regressions`；宿主检查 UI |
| 文件与终端 | 本地操作单独授权，提示工作区外和敏感目标；终端输出去控制字符、释放后保留快照。工作区外 cwd 采用显式审批而非一律拒绝 | `acp-gaps`、`native-interactions`、`regressions` |
| 子会话 | 子配置只读；直接取消或确认后清理审批和表单，并保留工具最终更新 | `subagent-interactions`、`acp-v1` |
| 取消、错误、扩展 | 未知方法 `-32601`、未知通知忽略、文件或终端缺失 `-32002`；取消优先语义响应。没有自定义 ACP 方法或传输 | `wire-compat`、`acp-gaps` |
| [内容](ACP/07-content.md)、[安全](ACP/22-security.md) | Markdown 禁用原始 HTML，图片按数据和类型渲染；命令与宿主命令区分；展示来源、路径和参数。宿主 Markdown 外链、主动内容、不可见字符和完整审批展示仍需人工核对 | `slash-commands`、`native-interactions`；宿主 |

## 宿主验收

1. 分别连接无 `options`、仅能新建、有 `load` 或 `resume` 的 Agent。前者无预选入口；后两者勾选预选后可先取消，再提交。验证布尔 `false`、模型联动使其他值失效、仅旧模式及中文/英文提示。
2. 在两个工作区切换不同媒体能力的 Agent。检查 `@`、图片附件和模型菜单；打开另一 Agent 的管理面板不应改变当前输入能力。
3. 父轮次结束后回答子会话的审批和表单；回放后检查子目录、工具状态与取消按钮。断线后不得继续显示已确认的运行状态。
4. 用测试 URL 验证同意前没有导航或预取、浏览器隔离和完整目标展示。检查 Markdown、终端与审批内容不会自动执行或隐藏关键路径。
