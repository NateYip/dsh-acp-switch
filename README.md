# DSH ACP Switch 0.6

在 DeepSeek Harness 原生聊天里切换支持 ACP v1 stdio 的 Agent。输入框左下角只有一个 Agent 菜单。消息、草稿、附件、停止按钮和会话列表继续使用 DSH。

## Agent 指令

在原生输入框行首输入 `/`，从「当前 Agent 名称 · Agent 指令」分组选择命令。可以按名称或描述搜索，也可以输入 `/acp:` 过滤出 Agent 指令。选中后按提示填写参数，按发送键才会执行。

例如，Agent 公布了 `review` 时，输入 `/acp:review src` 会发送 `/review src`。遇到同名指令，直接输入 `/model` 仍打开 DSH 模型菜单，`/acp:model` 则发给支持该指令的 Agent。`/acp Codex` 仍用于搜索和添加 Agent。

指令来自当前 ACP 会话的 [Slash Commands](https://agentclientprotocol.com/protocol/v1/slash-commands) 通知。Agent 可以随时增删指令。断线、切回 DSH 或 Agent 未公布指令时，该分组隐藏。插件不会扫描本机 Skills 目录。

## 模型和推理强度

选择 ACP Agent 后可以直接发送。输入框原有的模型按钮显示 Agent 当前的选择，点开可更改模型及其支持的推理强度。也可以用 DSH 的 `/model` 切换模型。

- 每次选模型只提交这一项。推理强度跟随 Agent 返回的新配置，不沿用上一个模型的档位。模式、速度等其他选项保留在「管理 Agent」中。
- Agent 只提供推理强度时，在「默认模型」下调节。没有公布模型时使用 Agent 默认模型，不支持推理强度时隐藏该项。显示「未连接」时，在 Agent 菜单重新选择它即可尝试恢复。
- ACP 的更改只发给当前 ACP 会话。即使中途换过多个 Agent，切回「DSH 原生」也会恢复切出前的模型和推理强度。DSH 的全局默认值不变。

本版适配 DSH 0.3.0-rc.4 和 ACP v1 的[会话配置选项](https://agentclientprotocol.com/protocol/v1/session-config-options)。旧适配器若只提供实验性的 `session/set_model`，插件会沿用其当前模型。

## 添加 Agent

- **对话添加**　在 DSH 原生会话里说「帮我添加 Codex，优先使用本机已有的 ACP 适配器」。原生 Agent 调用 `acp_agents` 后，输入框上方会出现一张建议卡。点「查看配置」核对程序、参数和来源，再选择「仅添加」或「添加并使用」。建议只对本会话有效，十分钟后失效。
- **直接搜索**　在原生输入框输入 `/acp CodeBuddy` 或从「DSH 原生 → 添加 Agent」打开目录。在外部 ACP 会话里也可以用这个命令，外部 Agent 没有直接访问 DSH 工具的权限。
- **手动添加**　输入一行命令，例如 `codebuddy --acp`。含空格的路径加引号。插件直接传递参数，不做 Shell 展开。高级选项可以设置显示名称、非敏感环境变量、MCP、附加目录和本机工具。配置保存后可以在「管理 Agent → 编辑」修改。
- **登录**　如果首次连接需要认证，已保存的配置会保留。在「管理 Agent → 登录与钥匙串」选择 Agent 公布的登录方式，或保存所需环境变量，然后再使用此 Agent。不要在对话、启动参数或 JSON 中填写凭据。

「本机已找到」只表示命令存在并可执行。检测范围包括 PATH、Homebrew、NVM、Volta、Bun 和常用用户级 bin 目录。检测不执行命令，不向目录服务发送本机信息。只有在使用或测试连接时才启动进程并进行 ACP 握手。只有 `codex` 或 `claude` 时会提示需要 ACP 适配器。

目录来自[官方 ACP Registry](https://agentclientprotocol.com/get-started/registry)。随插件打包的离线快照包含 45 项，已合并 OpenCode 旧 ID。提供 npx 或 uvx 的项目可按固定版本启动，首次运行可能下载第三方代码。只发布二进制的项目需要先根据主页说明安装，再点重新检测。只运行可信程序，它们有当前系统用户的权限，其自带工具可能独立于 DSH 权限设置。

菜单、目录、建议卡和指令分组显示目录项的官方图标。DSH Web 的 CSP 不允许加载远程图片，因此官方 SVG 经过校验和清理后随前端构建产物以内联 SVG 发布，不发起运行时请求。手动添加、未收录或没有官方图标的 Agent 使用默认图标或名称首字母兜底。

## 会话与文件

空闲时切换。每个 DSH 会话、Agent 和工作目录组合保留自己的 ACP 上下文。切回「DSH 原生」会恢复本会话先前的模型。移除插件前，先把需要保留的会话切回原生。切到另一个 ACP Agent 时只发送本轮内容。

- 选择 ACP Agent 后输入 `@./`，从「ACP 附件」分组选择文件。支持 `../`、`~/`、绝对路径和 `@src/main.ts#L5-L20`。DSH 自带的引用分组仍沿用其原生行为。
- 从 Agent 菜单选择「添加文件或音频」，可过滤音频、指定文本行号、选择二进制或只发链接。插入点保留在原生编辑器中。发送时才读取内容。文本上限 256 KB，图片和二进制各 10 MB，音频 25 MB，每轮合计 40 MB。
- 点击「管理 Agent」里的本地会话标题查看只读回放。远端「加载」会请求回放，「恢复」只接续上下文。不会向 DSH 历史补写旧消息。点工具里的路径在原生侧栏定位，开启跟随后只自动打开当前工作区内的普通文件。

## docs/ACP 对照

下表描述实现范围，运行结果取决于 DSH 版本、Agent 能力协商和用户验证。

| 文档 | 0.6 的实现 |
| --- | --- |
| 01 初始化 | ACP SDK 握手、版本检查、能力和实现信息。本机文件、终端操作默认关闭，打开后逐次审批 |
| 02 认证 | Agent 登录、按能力读取与更新登录状态、退出、钥匙串。没有声明交互式终端登录能力 |
| 03 会话建立 | new、load、resume、close，模型、推理强度与会话配置更新，附加目录与 stdio、HTTP、SSE MCP |
| 04 会话列表 | 远端游标分页、本地会话、标题和时间更新、独立回放。标题只用于 ACP 记录 |
| 05 删除 | 按能力删除远端会话，可单独移除本地记录。保留 DSH 原生消息 |
| 06 轮次 | 原生斜杠命令菜单、流式回复和思考、计划、用量、取消、五种停止原因。额外原因显示在轮次下方 |
| 07 内容 | 文本、图片、音频、嵌入资源与链接，原生草稿和有序文件引用，按能力降级 |
| 08 工具 | 状态、权限、diff、位置、终端、实时进度和可选文件跟随 |
| 09 交互 | 标准表单、默认值与校验、拒绝、取消、URL 确认和完成通知。只允许 HTTPS 或本机 HTTP，不接收凭据表单 |
| 10 本地网关 | health、workspaces、query，复用最近活跃且绑定 ACP 的 DSH 会话，单轮互斥，超时 300 秒 |

## 数据与网关

数据在 `DSH_HOME/acp-switch`，默认 `~/.dsh/acp-switch`。agents.json 存配置，系统钥匙串存凭据，SQLite 保存会话、压缩事件和回放。发送过的附件内容可能保存在本地历史中。

网关默认关闭。在「管理 Agent → 连接详情」中启用后，仅本次运行监听 `127.0.0.1:39100`。点「复制令牌」用于 Bearer 认证。令牌持有者可以向已绑定工作区提交任务。也可以用[文档里的环境变量](docs/ACP/10-local-agent-gateway.md)控制启动。显式开启但不设置令牌时，本机程序可以直接提交任务。非回环地址必须配置令牌。

## 0.6 升级说明

本地插件从 0.5 更新后，请在项目根目录用 Node 22.19.0 执行 `npm ci` 和 `npm run build`，再重新加载插件或重启 DSH。已打包的插件包含前后端构建产物。现有 Agent 配置、系统钥匙串条目和 SQLite 表结构保持兼容。

- ACP 请求达到时限后会通知 Agent 取消，并结束本地等待。原生停止按钮仍通过 `session/cancel` 停止当前轮次。
- 终端在截断输出时保留完整的 UTF-8 字符。工具差异按行显示，超出计算预算会回退到原文和新文。
- 表单支持 `pattern` 校验。插件采用 RE2 语法，遇到不支持的表达式会拒绝该表单。
- 手动搜索 Agent 时，如果没有直接匹配，会尝试模糊匹配。对话工具仍沿用确定性匹配，启动前仍需用户确认。

## 架构与开发

`src/ui` 的 React 组件通过 DSH 插槽挂载。管理操作通过 `/acp-switch` RPC 进入宿主。发送消息仍走 DSH 原生队列，由适配器将本轮输入交给 ACP Agent。

| 目录 | 主要职责 |
| --- | --- |
| [shared](src/shared) | RPC 请求和响应类型、Zod 校验、事件和模型映射 |
| [host](src/host) | DSH 插件注册、owner 校验、会话绑定、流式回复和附件引用 |
| [core](src/core) | Agent 与会话管理、轮次互斥和取消、表单与审批 |
| [infrastructure](src/infrastructure) | ACP SDK、子进程、SQLite、钥匙串、Agent 发现和 HTTP 网关 |
| [ui](src/ui) | React 组件、TanStack Query 状态同步、输入和模型目录适配 |

使用 `nvm use` 切到项目版本，再执行 `npm ci`。以下命令均从项目根目录运行。

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 严格检查源码、脚本和测试的 TypeScript 类型 |
| `npm test` | 使用本地模拟 Agent 和临时目录运行测试，网关用例需要监听本机临时端口 |
| `npm run build` | 先做类型检查，再生成宿主 ESM 入口 `dist/index.js` 和 DSH 前端模块 `dist/client.js` |
| `npm run icons:update` | 从官方目录重新下载并清理图标，生成 `src/ui/icons.json`，发布前请检查差异 |
| `npm run test:browser` | 设置 `DSH_TEST_URL` 或 `DSH_TEST_LOG` 后连接隔离的 DSH Web 实例，添加测试 Agent 并发送模拟消息 |
| `npm pack` | 重新构建并生成可分发的 npm 包 |

桌面版开发时保留本地插件链接和 node_modules。前端或宿主代码更新后都要重新构建并重载插件。Web 版可以运行 `dsh plugin --profile web add ./`。

[RPC 契约](src/shared/contracts.ts) 为前后端提供方法名、参数和返回类型。新增方法时同步更新对应的输入校验和返回类型。DSH 运行时提供 React 和 UI 组件，宿主升级时需检查 [宿主接口](src/host/dsh.ts)、[前端接口](src/ui/types.ts) 和 [组件声明](src/ui/dsh.d.ts)。

`npm run registry:update` 从[官方目录](https://github.com/agentclientprotocol/registry)重新生成精简的启动数据，`npm run icons:update` 从官方 CDN 刷新图标数据。发布前请检查命令、包版本、环境变量和图标变动。目录数据经过筛选、合并和命令名映射，图标经过标签与属性白名单清理，遵循 [Apache-2.0](docs/Apache-2.0.txt)。

## 分发

包名为 `dsh-acp-switch`，`prepack` 与 `prepare` 都会先构建，因此发布的 npm 包和本地目录之外的 Git 安装都带着 `dist/`。

| 方式 | 命令或地址 |
| --- | --- |
| npm | `npm publish`（首次发布前先修好本机 npm 缓存权限），安装 `dsh plugin --profile <profile> add dsh-acp-switch` |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`，pnpm 11 需要先放行构建脚本，再由 `prepare` 构建 `dist/`；因此推荐优先用 npm 包 |
| 本地 | `dsh plugin --profile web add ./` 或插件页「添加插件」选目录 |
| 插件索引 | [docs/index.json](docs/index.json)，由 GitHub Pages 的 `/docs` 提供；用户把 `https://NateYip.github.io/dsh-acp-switch/index.json` 加进「发现 → 添加索引源」 |

索引的 `versions[].source` 目前是 npm 源，未执行 `npm publish` 前该条目仅为占位、不能安装；发布后把 `publishTimestamp` 更新为实际发布时间。

[Slot 接线说明](docs/slots.md) · [前端入口](src/ui/index.tsx) · [目录和对话工具](src/infrastructure/discovery.ts) · [原生适配器](src/host/bridge.ts) · [ACP 连接](src/infrastructure/acp/link.ts)
