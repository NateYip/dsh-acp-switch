# <img src="docs/icons/dsh-acp-switch.png" width="40" height="40" alt=""> DSH ACP Switch

[![npm 版本](https://img.shields.io/npm/v/dsh-acp-switch)](https://www.npmjs.com/package/dsh-acp-switch)
[![许可协议：MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[English](.github/README.md) · 简体中文 · [版本发布](https://github.com/NateYip/dsh-acp-switch/releases/latest) · [SDK](packages/core/README.md) · [贡献指南](CONTRIBUTING.md)

DSH ACP Switch 是一款 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/DeepSeek-Harness) 插件，支持在同一对话中切换 DSH 原生 Agent 与本机运行的 [Agent Client Protocol（ACP）](https://agentclientprotocol.com/) Agent。

- **统一对话界面**：通过输入框菜单切换 Agent。对话记录、草稿、附件和停止操作仍由 DSH 管理。
- **独立会话**：各 ACP Agent 分别维护登录状态、模型、技能和 MCP 配置。
- **上下文交接**：切换后，目标 Agent 可接收此前的对话并查阅已记录的工具输出，无需重复执行命令。

## 安装

环境要求：DSH `^0.3.0-rc.4` 或 `^0.4.0-alpha.1`，以及支持 ACP v1 标准输入输出（stdio）传输的本机 Agent。从源码构建时需使用 Node.js `>=22.15`。

**桌面版**：在 **插件 → 添加插件** 中输入 `dsh-acp-switch`。

**Web 版**（`web` 配置）：

```sh
dsh plugin --profile web add dsh-acp-switch
```

安装后重新加载插件或重启 DSH。仅将 npm 包添加为项目依赖不会在 DSH 中注册插件。

<details>
<summary>其他安装方式：预构建包、本地目录、Git 和插件索引</summary>

| 方式 | 操作 |
| --- | --- |
| 预构建包 | 从[最新发布页](https://github.com/NateYip/dsh-acp-switch/releases/latest)下载 `dsh-acp-switch-<版本>.tgz`，执行 `dsh plugin --profile web add "/绝对路径/安装包.tgz"`。安装时仍需联网获取依赖。 |
| 本地目录 | 按开发说明构建后，执行 `dsh plugin --profile web add ./`，或在 **插件 → 添加插件** 中选择仓库根目录。 |
| Git | 使用 `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`。安装时会执行 `prepare`，需要 Node.js `>=22.15`。若桌面版安装环境无法完成构建，请改用 npm 或预构建包。 |
| 插件索引 | 在 **发现 → 添加索引源** 中输入 `https://nateyip.github.io/dsh-acp-switch/index.json`。索引文件见 [docs/index.json](docs/index.json)。 |

</details>

## 快速开始

> [!IMPORTANT]
> **自动同步与工具详情共享默认开启。** 日志和文件差异可能包含敏感信息。若历史回查工具不可用，尚未同步的轮次中获准共享的详情会随下一条消息全文发送。切换前请在 **插件设置 → 通用偏好** 中确认这两项设置。关闭共享无法撤回已发送的内容。

1. 在输入框左下角选择 **DSH 原生 → 添加 Agent**。
2. 从 **本机已找到** 或 [ACP Registry](https://agentclientprotocol.com/get-started/registry) 中选择 Agent，在 **查看配置** 中核对程序、参数和来源。`npx` 和 `uvx` 可能下载第三方代码。
3. 选择 **添加并使用**，按需完成登录。如需保存配置而不启动 Agent，选择 **仅添加**。
4. 当前轮次结束后，在同一对话和工作目录中选择另一个 Agent。继续原任务时无需新建会话。

### 示例：分析测试失败原因

| Agent | 任务 | 可用上下文 |
| --- | --- | --- |
| Cursor | 执行测试套件 | DSH 展示回复，插件记录 Cursor 上报的工具活动。 |
| CodeBuddy | 从已有输出中定位失败的断言 | 共享开启时，CodeBuddy 可接收此前的对话并查阅测试日志。 |
| Cursor | 根据分析结果提出修复方案 | 原会话可用时，插件仅同步切换期间新增的内容。 |
| DSH 原生 | 汇总分析结果 | DSH 恢复原先的模型并使用原生对话历史。 |

功能支持情况取决于各 Agent 的 ACP 实现。插件不会为重建历史记录而重新执行工具。

<details>
<summary>Agent 发现与手动配置</summary>

- 输入 `/acp CodeBuddy` 可搜索目录。也可请求 DSH 原生 Agent 添加 Codex，然后在输入框上方审核建议配置。
- **手动添加** 支持单行启动命令，例如 `codebuddy --acp`。对于仅提供二进制文件的 Agent，需先按发布方说明安装，再选择 **重新检测**。
- 本机检测仅在 `PATH`、Homebrew、NVM、Volta、Bun 和常用用户级 `bin` 目录中查找已知程序名。只有在使用 Agent 或测试连接时才会启动进程。
- **Agent 设置** 提供连接状态、登录、重连、强制重置和工作区会话管理功能。

</details>

## 上下文共享

启用自动同步后，插件在下一次 `session/prompt` 请求中附带目标 Agent 尚未收到的可见正文和工具状态。关联到输入 ID 的 ACP 活动还可能包含中间回复、计划和文件变更摘要。插件不按固定条数或字符数截断内容，但请求仍受目标 Agent 的上下文容量限制。

主动新建会话或首次手动加载、恢复会话时，插件不会导入此前的 DSH 历史。交接内容不包含私有推理、原始工具参数或二进制附件。已删除、被压缩结果替换或未记录的内容无法恢复。

<details>
<summary>只读历史工具与故障排查</summary>

启用自动同步后，插件为新建的 ACP 连接提供只读 `acp-history` MCP 服务。Agent 仅可在获得授权的轮次执行期间查询当前会话中获准访问的历史，包括此前的轮次。

| 工具 | 用法 |
| --- | --- |
| `acp_history_list` | 列出历史记录。一次调用可能有多次状态更新，`hasDetail: true` 表示该记录包含详情。 |
| `acp_history_search` | 按原文搜索，例如 `BUILD_FAILED`。翻页时保留 `revision`，将 `next` 作为 `after` 传入。 |
| `acp_history_read` | 按 `id` 读取记录。`field: "text"` 返回正文或状态，`field: "detail"` 返回详情。将 `next` 作为 `offset` 传入可继续读取。 |

若工具记录仅显示 `completed`，可检查以下字段：

- `detailsEnabled: false`：详情共享已关闭，不表示数据不存在。检查 **插件设置 → 通用偏好 → 允许回查工具输出、终端日志和文件差异**。显式关闭的设置会保留。
- `NO_DETAIL`：当前记录没有可读详情。可检查同一次调用的其他更新；Agent 未上报的输出无法还原。
- `HISTORY_INACTIVE`：当前轮次没有有效授权。请在当前会话发送新消息；若建立连接时未开启同步，启用后需重新连接。

</details>

## 配置

在 **插件 → 已安装插件 → ACP Agent 切换** 或输入框菜单的 **插件设置** 中管理 Agent、钥匙串变量和偏好，无需打开会话。

| 项目 | 行为 |
| --- | --- |
| 默认 Agent | 在 ACP 列表中置顶，未绑定会话时默认选中用于管理。不会自动启动或接管对话。 |
| 指令 | 在输入框行首输入 `/` 查看可用指令，输入 `/acp:` 筛选 Agent 指令。发送后才执行。断开连接或 Agent 未提供指令时，该分组隐藏。 |
| 模型 | 模型与推理强度选项由当前 ACP 会话提供。切回原生 Agent 时恢复先前的模型，不改变 DSH 全局默认值。 |
| 初始配置 | 连接支持 `session/options` 的 Agent 后，在 **Agent 设置 → ACP 会话** 勾选「新建、加载或恢复会话前先选择配置」，再选择相应操作。仅提交改动，最终以 Agent 返回的配置为准。已激活的会话请直接修改当前配置。 |
| MCP | 高级配置中的 stdio 服务必须提供可执行文件的绝对路径；旧配置仍可编辑。HTTP 和 SSE 需要 Agent 声明支持。 |
| 附件 | 使用 `@./` 或 `@src/main.ts#L5-L20` 引用文件。单个文本附件上限为 256 KB，图片和二进制文件为 10 MB，音频为 25 MB。每轮合计不超过 40 MB。 |
| 语言 | 界面支持简体中文和英文，随 DSH 语言设置切换。其他语言使用英文界面，Agent 返回的内容保留原文。 |
| 会话历史 | 选择本地会话标题可查看只读回放。**加载** 请求远端回放，**恢复** 仅接续上下文。两者均不会向 DSH 历史写入旧消息。 |
| 工作区 | 每个会话使用自己的本地工作目录。调整多根工作区的目录顺序不会改变该目录或扩大访问范围。 |
| 活动显示 | 可按会话设置是否跟随工具打开文件。隐藏子任务活动不会隐藏审批请求。 |

**空闲回收**：插件按 Agent 和工作目录分别计时，默认空闲 15 分钟后退出进程。在 **插件设置 → 通用偏好** 中可设为 1–1440 分钟，`0` 表示禁用。任务、审批、登录或子任务尚未结束时不会回收。下次发送消息时，插件会尝试恢复原会话。若 Agent 不支持恢复或加载，存在活动会话的进程将保留。

同意打开外部链接后，插件最多等待 15 分钟接收可选的 `elicitation/complete` 通知。超时仅解除这次交互对空闲回收的阻止，不会把外部操作判为成功或失败。

## 数据存储与权限

- 插件将配置存入 `agents.json`，会话、事件与回放存入 SQLite，目录为 `DSH_HOME/acp-switch`（默认 `~/.dsh/acp-switch`）。凭据保存在系统钥匙串中。
- **可选钥匙串：** 缺少 `@napi-rs/keyring` 或系统钥匙串不可用时，无需钥匙串的 Agent 仍可使用。需要已保存凭据的 Agent 会停止启动并提示错误，不会回退到明文配置或同名环境变量。
- [本地 HTTP 网关](docs/local-agent-gateway.md) 在 **插件设置** 手动开启后仅本次运行监听 `127.0.0.1`，默认端口 `39100`。修改端口并保存后，下次启动网关生效。由环境变量管理时，此处只读。
- **执行权限**：新旧 Agent 均可请求宿主支持的本机操作，即使之前关闭过此选项。通过插件读取文件、写入文件或创建终端时，每次请求仍需单独批准。Agent 以当前系统用户的权限运行，其自带工具可能不受 DSH 权限设置约束。请使用钥匙串保存凭据，避免将其写入对话、启动参数或 JSON。

<details>
<summary>ACP v1 会话、任务与交互式登录</summary>

- Agent 返回的正文和思考片段通过 DSH 原生流显示。工具和子任务活动通过 SSE 推送；菜单、审批和登录终端收到通知后按需读取。重连时从本地历史补齐活动。若通过反向代理访问 DSH，请关闭 `/api/acp-switch/stream` 的响应缓冲。
- 在 **Agent 设置** 中，支持改名的 Agent 会在本地和远端会话旁显示 **改名**。保存后显示 Agent 返回的标题。实时通知只在当前 ACP 会话显示，可关闭，不写入历史。
- 同一 Agent 可以同时服务多个会话。停止操作仅针对当前会话。若 Agent 未在规定时间内确认停止，插件会隔离该会话，其他会话继续运行。若无法恢复，可新建会话或在其他任务完成后重新连接。
- 展开工具调用可查看文件、Diff 和终端输出。对话进行中，单次允许/拒绝优先使用 DSH 审批服务；同时提供两种永久选择时，使用 DSH 的「记住选择」审批问答。永久选择由外部 Agent 保存。特殊选项保留原有交互。原生审批拒绝、取消或失败后不会再弹卡重试。
- Agent 发起的普通文本、布尔、单选和多选问题优先使用 DSH 原生问答。带默认值、格式限制或数字输入的表单以及 URL 确认保留 ACP 专用界面。普通问题的答案不能授权工具执行。
- 插件在每次连接时自动向 Agent 声明宿主支持的文件读写和终端能力。只有当前 DSH 对话轮次能发起这些操作。文件使用宿主文件服务，写入时传递可用的会话沙箱策略；终端使用宿主托管子进程。宿主拒绝后不会改用 Node.js 重试。这不是对外开放 DSH 全部工具，托管进程也不等同于通过 DSH 的 Bash 沙箱执行。
- 计划按 ID 更新或移除，可同时显示清单与 Markdown。展开 **上下文压缩** 可查看 Agent 报告的状态、摘要或错误。压缩由 Agent 执行，插件保留完整的本地历史。
- 展开输入框上方的 **子 Agent** 可查看任务状态、消息和工具记录，处理子任务的审批或表单。仅当 Agent 授权时才显示 **停止子任务**。恢复历史后，控制权限以本次连接的实时更新为准。
- 如果 Agent 和宿主均支持交互式登录，在 **Agent 设置 → 登录与钥匙串** 中核对程序、参数和附加环境变量，然后选择 **启动登录终端**。登录使用独立终端。关闭面板会取消登录；登录成功后插件会重新连接当前工作区的 Agent。登录终端的输入和输出不会写入对话历史。

</details>

## 参考资料

- [本地 ACP 参考文档](docs/ACP/) 涵盖初始化、认证、会话、轮次、内容、工具调用和交互。协议要求以 [ACP v1 官方规范](https://agentclientprotocol.com/protocol/v1/overview) 为准。
- [ACP v1 客户端合规核对表](docs/acp-client-conformance.md) 列出 MUST / SHOULD 条款、测试入口与需宿主实测的项目。
- [RPC 契约](packages/plugin-dsh/src/shared/contracts.ts)、[宿主接口](packages/plugin-dsh/src/host/dsh.ts)、[前端接口](packages/plugin-dsh/src/ui/types.ts)、[宿主/前端边界](packages/plugin-dsh/src/host/bridge.ts)。
- [插件索引](docs/index.json) 与 [组合包图标](docs/icons/dsh-acp-switch.svg)。

## 本地开发

需要 Node.js `22.19.0`（[.nvmrc](.nvmrc)）和 `package.json` 固定的 pnpm 版本。使用 Corepack 时在项目根目录执行：

```sh
nvm use
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

<details>
<summary>工作区结构与验证命令</summary>

| 命令 | 用途 |
| --- | --- |
| `pnpm run typecheck` | 严格检查源码、脚本和测试的 TypeScript 类型 |
| `pnpm test` | 本地模拟 Agent 与临时目录测试；网关用例监听本机临时端口 |
| `pnpm run build` | 先类型检查，再生成宿主 `dist/index.js`、前端 `dist/client.js` 和回查转发器 `dist/relay.js` |
| `pnpm run registry:update` | 从[官方目录](https://github.com/agentclientprotocol/registry)重新生成精简快照 |
| `pnpm run icons:update` | 重新下载并清理官方图标，生成 `packages/plugin-dsh/src/ui/icons.json` |
| `pnpm run test:browser` | 设置 `DSH_TEST_URL` 或 `DSH_TEST_LOG` 后，用 Playwright 连接隔离的 DSH Web 实例 |
| `pnpm pack && pnpm run test:package` | 打包并在临时项目验证插件、工具注册和跨进程回查 |
| `pnpm run test:core-package` | 在工作区外安装 Core 压缩包，运行独立 ACP 示例和测试 |

工作区采用 pnpm + Turborepo。根目录仍是插件分发入口；原 `src/` 和 `tests/` 仅保留作迁移参考，新代码和测试请放到对应工作区包中。

- [packages/core](packages/core/README.md)：独立 ACP 客户端交接库，支持内存和 SQLite 日志，不依赖 DSH。当前仅供工作区和本地打包使用，安装插件无需单独安装 SDK。
- [packages/plugin-dsh](packages/plugin-dsh)：DSH 宿主、ACP 进程、界面及插件测试。
- [examples/standalone](examples/standalone)：三个独立的模拟 ACP 进程。构建后用 `pnpm --filter @acp-switch/standalone test` 验证交接。

React 和 UI 组件由运行中的 DSH 提供，不在本仓库安装。宿主或前端代码改动后都要重新构建；桌面版开发保留本地插件链接和 `node_modules`，Web 版可用 `dsh plugin --profile web add ./`。新增 RPC 方法时，同步更新 [contracts.ts](packages/plugin-dsh/src/shared/contracts.ts) 里的输入校验与返回类型。

</details>

## 参与贡献

请通过 [GitHub Issues](https://github.com/NateYip/dsh-acp-switch/issues) 反馈问题，并提供 DSH 版本、所用 Agent 和复现步骤。提交前请移除凭据和敏感日志。分支规范、Gitflow 和发布流程见[贡献指南](CONTRIBUTING.md)。

提交 PR 前请执行 `pnpm run typecheck`、`pnpm test` 和 `pnpm run build`，并同步维护 [npm 简介](README.md)、[英文指南](.github/README.md)和本指南。

## 许可

插件源码遵循 [MIT 许可](LICENSE)。

交互式登录使用随包附带的 [xterm.js](https://github.com/xtermjs/xterm.js)，遵循 [MIT 许可](docs/xterm-LICENSE.txt)。

随包附带的目录快照与官方图标来自 [ACP Registry](https://github.com/agentclientprotocol/registry)，遵循 [Apache-2.0](docs/Apache-2.0.txt)。
