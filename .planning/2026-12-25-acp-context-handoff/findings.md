# 技术选型与迁移依据

对应 [迭代计划](task_plan.md)。首版选择可验证的最小依赖集，不预装可选方案。

## 先复用，再补缺口

| 能力 | 首选 | 实施时的验证条件 |
| --- | --- | --- |
| 多包与任务调度 | 已固定的 pnpm 10.34.10、[pnpm workspace](https://pnpm.io/workspaces)、[Turborepo](https://turborepo.com/docs/crafting-your-repository/structuring-a-repository) | 单锁文件、声明包依赖、仅从 exports 导入；用 Turbo 的任务图检查先构建依赖，避免根脚本递归。无需多 Git 仓、额外发布框架或远程缓存。 |
| ACP | 已使用的 `@agentclientprotocol/sdk`、[标准会话](https://agentclientprotocol.com/protocol/v1/session-setup)、[提示轮次](https://agentclientprotocol.com/protocol/v1/prompt-turn) | 复用 SDK 类型、传输、生命周期和能力协商。`session/prompt` 是用户输入，不是导入跨 Agent 角色历史的 API；`load` 回放与原始实时记录分别处理。 |
| 历史工具 | [官方 MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 的稳定服务端包 `@modelcontextprotocol/server` + 已有 Zod | 先验证 Node 22.15、stdio、Agent 支持的协议版本、授权生命周期及打包。确认 DSH Electron 环境下可用的 Node 启动方式，不假设 `process.execPath` 是独立 Node。不要手写 MCP 握手或启动公共 HTTP 服务。 |
| 存储与检索 | 已有 `node:sqlite`、事件分页、Zstd；先按授权范围精确读取，搜索按实测决定是否用 SQLite FTS5 | 原始 `events.data` 是压缩 BLOB，不直接做全文检索。索引只保留获准检索的内容与稳定定位符；验证环境支持、中文和代码片段匹配、索引清除与重建。未达要求时保留范围扫描，避免重造数据库或分词引擎。 |
| 编译与测试 | 现有 esbuild、tsc、tsx、`node:test`、ACP 模拟进程和装包测试 | 复用测试框架；外部消费者从 tarball 引入 core，验证类型和运行时均不加载 DSH。通过包依赖和产物检查阻止反向依赖。 |

只自行实现跨 Agent 身份映射、授权时间线、增量选择、回查引用、交付判定和宿主适配。引入新库前记录所填补的缺口、维护状态、许可证、兼容的最低运行时、产物体积与退出路径。

## 现有代码的迁移风险

- `src/host/context-handoff.ts` 以 DSH 为历史输入，用角色、显示名称和正文指纹匹配；纯工具步骤占条数，当前轮按末尾 user 数量移除。不要把这些假设搬进 core。以稳定输入 ID 排除当前消息，将同文重复输入、运行时提醒、重命名纳入夹具。
- `src/host/stream-adapter.ts` 仅将部分尾部块交还 DSH；ACP 工具、计划、子任务等另记活动。现有水位从 `handoff.all` 推进，而交付使用裁剪后的 `prefix`。应以实际交付计划为准，区别取消、失败、非正常停止和不确定状态。
- `src/infrastructure/storage/index.ts` 的 `details()` 按宿主轮次，`events()` 按 ACP 聊天，`history()` 又会将远端 replay 和本地后续事件拼接并重映射序号。不能拿回放页序号当永久 ID，也不能把整个绑定前的 ACP 聊天开放给当前会话。旧事件关联不全时标记缺口，不用时间戳猜测归属。
- `src/infrastructure/acp/link.ts` 的 `options()` 目前从 Agent 配置取 MCP 列表，活动 session 会提前返回。应在创建、恢复、复用与撤权时分别验证连接范围。同一进程允许多会话，不能把正在使用的会话存在进程级可变全局变量里。
- `package.json`、`build.ts`、`scripts/release.mjs`、`scripts/test-package.mjs` 和发布工作流均依赖根清单、版本、`dist/index.js` 与 `dist/client.js`。现有 esbuild 将生产依赖外置，故未发布 workspace 不能直接加入外置列表。验证 `prepare`、禁安装脚本、可选依赖缺失及脱离工作区安装；新增 MCP 入口也要包含在包内。

## 哪些方案只借鉴，不直接绑定

- [CASS](https://github.com/Dicklesworthstone/coding_agent_session_search) 的搜索、定位、展开值得借鉴，但检索引擎不管理本项目的交付进度。要接入先验证可索引自定义事件、按调用者隔离、删除同步和部署成本。
- [DSH 原始会话接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.1/packages/core/session/src/session.ts#L90-L99) 提供 `readEvents()`。插件可按授权读取宿主日志，不要求安装[默认关闭的实验搜索插件](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.4.0-alpha.1/packages/experimental/session-search)，也不让 core 依赖它。
- [MCP-over-ACP](https://agentclientprotocol.com/rfds/mcp-over-acp) 是候选传输，不是交接协议。即使部分适配器支持，也要按连接协商，在独立适配器内演进。
- [DSH Together 的交接实现](https://github.com/shkzhang/dsh-together/blob/534326685a2832189bb688f8b2e7f3275adb14bd/src/handoff-v2.ts) 有分页转录，但导出已设上限。我们要分页读取有权限的原始记录，而非分页读取截短的副本。

## 第二轮：交付与工具边界

- 只在写入成功后才检查日志版本，无法阻止两个进程都发出会产生副作用的请求。SQLite 必须在发送前原子预留，网络等待期间不持有写事务。未决状态能阻止正常再次发送，但不等于远端幂等；显式恢复必须由宿主协调。
- MCP TypeScript SDK 2.6.0 的服务端和客户端为独立包，`./stdio` 提供传输。已用独立进程验证 `registerTool`、严格 Zod 入参、分页与逐次撤权检查。`session/new` 成功不是 MCP 可用的证明；示例 `_meta` 仅为受控夹具反馈，真实 Agent 缺少确认时默认内联授权原文。
- 工具的只读权限只约束 MCP 调用。向能自行启动子进程的 Agent 提供宿主私有数据库路径不是隔离方案。示例使用仅含该会话共享内容的临时库；DSH 需要宿主侧授权桥接，避免泄露主库或其他会话。

## 第三轮：回放证据与宿主桥接

- ACP SDK 2.15 的 v1 `PromptRequest` 没有标准投递 ID；`user_message_chunk.messageId` 可缺失，`LoadSessionResponse` 不保证原请求完成原因。只有可信适配器能将本次投递 ID、回放用户消息 ID 和完成结果绑定时才能对账，不能靠相同文本或出现助手消息推定完成。
- MCP SDK 2.6.0 的 `StdioServerTransport` 可以直接使用 Node 读写流；服务端 `use('tools/list', ...)` 可以观察工具发现。这允许宿主持有日志与授权，只向 Agent 给出一次性本地 stdio 转发入口，不需要 Agent 杜撰 `_meta.historyRevision`。

## P3/P4 收尾实测

- 迟到事件可能在另一轮投递期间写入。提交位置应以发送前的快照为准，原目标自己的记录用来源字段排除。否则按提交时日志长度推进，会漏交迟到事件。分支回退使用新范围并停用旧范围，避免稳定引用指向新内容。
- OpenCode 1.19.6 会额外发送不含工具的标题请求，验收要核对主请求和对应的工具回执。它的回查工具通过 `title=acp-history_acp_history_read` 上报，`name` 为空。先前过滤漏掉了三轮的 9 条工具事件；补充标题匹配后验证为 0 条递归记录。
- 本机 Cursor Agent 2026.08.11-e8db854 和 npx 缓存的 CodeBuddy Code 2.191.3 通过 `initialize`，均报告 `loadSession: true`；隔离 HOME 下 `session/new` 返回 `-32000 Authentication required`。这不能推断日常登录状态，也未证明其 MCP 工具可用。Kimi 本机解释器失效，临时 Python 下载证书校验失败，改用已安装的 Python 3.14；kimi-cli 1.52 只显示迁移提示，1.51.0 的隔离 `session/new` 要求认证。以上均未继续登录或发模型请求。

## P5 宿主历史源

- DSH 0.4.0-alpha.1 的 [Session 接口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-alpha.1/packages/core/session/src/session.ts#L203-L222) 指定 `deriveMessages()` 是应用当前消息投影及压缩替换后的表面。直接扫描 `readEvents()` 会包含被替换的记录。以宿主可见消息为边界，用输入 ID、会话和 cwd 关联 SQLite 活动；不用裸回放序号补齐缺失记录。
- 保留自动同步及工具详情两个开关。P5 试用后按用户要求改成详情默认开启，显式关闭优先。原生工具按本次调用的主 Agent 绑定，ACP 工具按本次 `session/new|load|resume` 独立创建，不能将一份授权复用于共享进程的其他会话。
- Cursor → CodeBuddy 实测中，源端已上报并存储 `rawOutput.stdout`，但接收端的工具列表只有 `hasDetail: false`。因此列表和搜索需同时标明本轮 `detailsEnabled`；共享关闭时不透露单条记录是否存有输出，详情不可读不能直接推断为数据未保存。
- ACP 工具的生命周期分两层：连接绑定到真实 session，授权只活到 `session/prompt` 结束或取消。相同连接可切回并推进快照。若可见时间线已被重写，不把旧编号指向新内容；该连接只内联当前获准的缺失内容，重连后再使用新的工具实例。新建及第一次手动恢复用首条输入 ID 限制后续回查；找不到该边界时不扩大授权。
- 插件打包需同时包含 `dist/relay.js`。在临时项目按真实依赖安装根包，通过模拟 DSH 的 `agent/pre-step` 和模型适配器驱动独立 ACP 进程，核对它实际从 MCP 读到了 `BUILD_FAILED`。这验证了打包路径和协议链路，不等同于在桌面 DSH 和已登录的厂商 CLI 上跑过。

## P6 分发核对

- npm 公共仓库初查根包返回 E404；GitHub 最新正式附件 v1.6.0 对应旧代码。不可把功能分支上同名测试包当作正式附件发布。仓库约定首发复用新版本 Release 的同一份已验证附件，后续 Trusted Publishing 另行配置。
- GitHub 优先展示 `.github/README.md`，npm 则需包根的 `README.md`。两处入口分别面向仓库访问者与插件安装者。`@acp-switch/core` 未选定公开 scope，保持 private。
