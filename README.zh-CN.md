# DSH ACP Switch

[English](.github/README.md) · 简体中文 · [安装包](https://github.com/NateYip/dsh-acp-switch/releases/latest) · [交接 SDK](packages/core/README.md)

**在同一个 DeepSeek Harness 对话里换 Agent，接着做刚才的事。** 让 Cursor 跑测试，切到 CodeBuddy 分析失败原因，再切回 Cursor 审查修改。无需手动复制对话，也不用把一个 Agent 配成另一个的子任务。

插件通过 [ACP v1 stdio](https://agentclientprotocol.com/) 连接本机 Agent。草稿、附件、停止按钮和会话列表仍由 DSH 管理。每个 Agent 使用自己的登录状态、模型、Skills 和 MCP 配置。

## 安装

适用 DSH `^0.3.0-rc.4` 或 `^0.4.0-alpha.1`。需要可在本机运行的 ACP Agent；从源码构建插件需 Node.js `>=22.15`。

**推荐：从 npm 安装。** 桌面版在 **插件 → 添加插件** 中输入 [`dsh-acp-switch`](https://www.npmjs.com/package/dsh-acp-switch)，Web 版执行：

```sh
dsh plugin --profile web add dsh-acp-switch
```

安装后重新加载插件或重启 DSH。无需先运行 `pnpm add dsh-acp-switch`：它只会给当前项目添加依赖，不会把插件注册到 DSH。若 npm 源暂时不可用，可使用 [最新 GitHub Release](https://github.com/NateYip/dsh-acp-switch/releases/latest) 中的预构建包。

<details>
<summary>其他安装方式：本地压缩包、插件索引、本地开发和 Git</summary>

| 方式 | 操作 |
| --- | --- |
| 预构建包 | 下载 Release 附件 `dsh-acp-switch-<版本>.tgz`，执行 `dsh plugin --profile web add "/绝对路径/安装包.tgz"`。不要下载 Source code。安装时仍需联网获取依赖。 |
| 本地目录 | 先按下方开发说明构建，再执行 `dsh plugin --profile web add ./`，或在**插件 → 添加插件**里选项目根目录。 |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`。从源码安装会触发 `prepare` 编译，需要普通可用的 Node.js `>=22.15`；DSH Desktop 的插件安装环境可能无法构建。构建失败时请改用 npm 或预构建包。 |
| 插件索引 | 在**发现 → 添加索引源**里填 `https://nateyip.github.io/dsh-acp-switch/index.json`，索引来自 [docs/index.json](docs/index.json) |

</details>

> **切换前请确认共享范围。** 自动同步和工具详情共享默认开启。日志与文件差异可能含敏感信息。若无法使用历史回查工具，缺失轮次的获准详情会全文发送给目标 Agent。可在 **插件设置 → 通用偏好** 分别关闭；无法收回已发送内容。

## 第一次接力

先在输入框左下角选择 **DSH 原生 → 添加 Agent**，从本机或 [ACP Registry](https://agentclientprotocol.com/get-started/registry) 选择两个可信的 Agent。核对启动命令并完成登录。在**同一个对话、同一个工作目录**中，等每轮结束后直接切换，不要点「新建会话」。

| 当前 Agent | 试着发送 | 预期行为 |
| --- | --- | --- |
| Cursor | 「跑一次测试，只报告是否通过。」 | 正文留在 DSH，插件记录 Agent 上报的工具活动。 |
| CodeBuddy | 「不要重跑。查上一轮工具输出，解释失败原因。」 | 自动收到缺失的对话和状态；可从已记录的详情中找原始报错。 |
| Cursor | 「根据刚才的分析，给出修复方案。」 | 原会话可恢复时，只补充 CodeBuddy 接手期间的新内容。 |
| DSH 原生 | 「总结两位 Agent 的结论。」 | 恢复原生模型，沿用 DSH 历史，必要时调用同名回查工具。 |

具体能力取决于 Agent 的 ACP 实现。插件不会为了补历史自动重新执行工具。

<details>
<summary>配置、登录和手动添加 Agent</summary>

1. 点击输入框左下角的 Agent 按钮（显示 **DSH 原生**），选择 **添加 Agent**。
2. 在 **本机已找到** 或 **ACP Registry** 分组选一项，点 **查看配置** 核对程序、参数和来源，再选 **仅添加** 或 **添加并使用**。
3. `npx`/`uvx` 项目首次运行可能联网下载第三方包；只发布二进制的项目需先按主页说明安装，再点 **重新检测**。只运行可信程序。
4. 快捷方式：在输入框输入 `/acp CodeBuddy` 搜索目录，或在 DSH 原生会话里说「帮我添加 Codex」拿到输入框上方的建议卡；**手动添加** 接受一行命令，例如 `codebuddy --acp`。
5. 选中 Agent 后，输入 `/` 使用其斜杠指令，用模型按钮切换模型/推理强度，输入 `@./` 添加 ACP 附件。**Agent 设置** 用于查看连接状态、登录、重连/强制重置和管理当前工作区的会话。
6. 随时切回 **DSH 原生**，会恢复切出前的模型与原生历史。

「本机已找到」只检查 `PATH`、Homebrew、NVM、Volta、Bun 和常用用户级 `bin` 目录中的已知可执行名，不会执行候选程序；只有在使用或测试连接时才启动进程并进行 ACP 握手。

</details>

## 上下文如何交接

**自动补对话，按需查详情。** 插件通过 `session/prompt` 发送目标 Agent 缺失的可见正文和工具状态，不按条数或字符数裁剪。能关联到输入 ID 的 ACP 活动还包括中间正文、计划和文件变更概况。目标 Agent 仍可能拒绝超大的请求。

自动同步开启时，插件为新连接的 ACP 会话添加只读 `acp-history` MCP。回查范围是当前会话可见且获准的历史，不只限于本次增量。只有执行中的授权轮次能调用对应的 ACP 回查工具。

| 工具 | 用法 |
| --- | --- |
| `acp_history_list` | 列出记录。一次调用可能有多次状态更新，找 `hasDetail: true` 的那一条。 |
| `acp_history_search` | 按原文搜索，例如查找 `BUILD_FAILED`。翻页时保留 `revision`，把 `next` 传给 `after`。 |
| `acp_history_read` | 按 `id` 读取，`field: "text"` 是正文或状态，`field: "detail"` 是详情。把 `next` 传给 `offset` 可继续读取。 |

### 为什么有时只看到 `completed`？

- `detailsEnabled: false`：详情共享已关闭，不表示数据不存在。检查 **插件设置 → 通用偏好 → 允许回查工具输出、终端日志和文件差异**。显式关闭的设置会保留。
- `NO_DETAIL`：这一条没有可读详情。检查同一次调用的其他更新；Agent 未上报的输出无法还原。
- `HISTORY_INACTIVE`：当前轮次没有有效授权。在当前会话重新发消息；若最初建连时关闭了同步，开启后需重连。

主动新建或首次手动加载、恢复会话不会灌入旧 DSH 历史。交接不含私有推理、原始工具参数或附件二进制，也不能恢复宿主已删除、压缩替换或未记录的内容。

## 日常使用

- **插件设置：** 从侧边栏 **插件 → 已安装插件 → ACP Agent 切换** 或输入框菜单的 **插件设置** 进入。不必打开会话即可增删改 Agent、管理钥匙串变量和保存偏好。默认 Agent 在 ACP 列表中置顶，未绑定时优先用于管理，不会自动启动或接管对话。跟随工具打开文件可按会话覆盖；隐藏子任务不影响审批请求。
- **指令：** 输入框行首输入 `/` 显示 **当前 Agent 名称 · Agent 指令** 分组，`/acp:` 过滤 Agent 指令；按发送键才会执行。断线或 Agent 未公布指令时该分组隐藏。
- **模型：** 模型按钮跟随 ACP 会话的配置选项；推理强度按 Agent 返回的新配置走，切回原生会恢复本会话先前的模型，DSH 全局默认值不变。
- **附件和语言：** 使用 `@./`、`@src/main.ts#L5-L20` 引用文件、图片、音频和链接。界面随 DSH 切换中英文，其他语言回退到英文，Agent 内容保留原文。
- **会话与文件：** 文本附件上限 256 KB，图片和二进制各 10 MB，音频 25 MB，每轮合计 40 MB。本地会话标题可查看只读回放，**加载** 请求远端回放，**恢复** 只接续上下文，不会向 DSH 历史补写旧消息。
- **多根工作区：** 使用该会话的本地工作目录。调整工作区目录顺序不会把会话切到另一目录，也不会自动将其他根目录加入 ACP 的访问范围。
- **空闲回收：** 逐个 Agent 和工作目录计时，默认空闲 15 分钟后退出进程。在 **插件设置 → 通用偏好** 中可设为 1–1440 分钟，0 表示禁用。运行任务、审批、登录和活动子任务会阻止回收。下次发送消息时尝试恢复原会话；若 Agent 不支持恢复或加载，仍有会话的进程会保留。

### 数据与权限

- 插件将配置存入 `agents.json`，会话、事件与回放存入 SQLite，目录为 `DSH_HOME/acp-switch`（默认 `~/.dsh/acp-switch`）。凭据保存在系统钥匙串中。
- **可选钥匙串：** 缺少 `@napi-rs/keyring` 或系统钥匙串不可用时，无需钥匙串的 Agent 仍可使用。需要已保存凭据的 Agent 会停止启动并提示错误，不会回退到明文配置或同名环境变量。
- [本地 HTTP 网关](docs/local-agent-gateway.md) 在 **插件设置** 手动开启后仅本次运行监听 `127.0.0.1`，默认端口 `39100`。修改端口并保存后，下次启动网关生效。由环境变量管理时，此处只读。
- **安全：** Agent 以当前系统用户权限运行，其自带工具可能独立于 DSH 权限设置。本机文件与终端操作默认关闭并逐次审批。不要在对话、启动参数或 JSON 中填写凭据，请用钥匙串。

## ACP v1 会话与任务

- Agent 返回的正文和思考片段通过 DSH 原生流显示。工具和子任务活动通过 SSE 推送；菜单、审批和登录终端收到通知后按需读取。重连时从本地历史补齐活动。若通过反向代理访问 DSH，请关闭 `/api/acp-switch/stream` 的响应缓冲。
- 在 **Agent 设置** 中，支持改名的 Agent 会在本地和远端会话旁显示 **改名**。保存后显示 Agent 返回的标题。实时通知只在当前 ACP 会话显示，可关闭，不写入历史。
- 同一 Agent 可以同时服务多个会话。停止只针对当前会话。若 Agent 迟迟不确认停止，插件会隔离该会话，其他会话继续运行。若无法恢复，可新建会话，或等其他任务完成后重连。
- 展开工具调用可查看文件、Diff 和终端输出。标准允许与拒绝选项使用 DSH 审批卡，特殊选项保留 Agent 提供的全部选择。本机工具仍需单独开启并逐次审批。
- 计划按 ID 更新或移除，可同时显示清单与 Markdown。展开 **上下文压缩** 可查看 Agent 报告的状态、摘要或错误。压缩由 Agent 执行，插件保留完整的本地历史。
- 展开输入框上方的 **子 Agent** 可查看任务状态、消息和工具记录，处理子任务的审批或表单。仅当 Agent 授权时才显示 **停止子任务**。恢复历史后，控制权限以本次连接的实时更新为准。
- 如果 Agent 和宿主都支持交互式登录，进入 **Agent 设置 → 登录与钥匙串**，核对程序、参数和追加环境变量，再点 **启动登录终端**。登录使用独立的终端，不依赖本机工具开关。关闭面板会取消登录，成功退出后会重连当前工作区的 Agent。登录输入和输出不写入聊天记录。

## 文档

- [本地 ACP 参考文档](docs/ACP/) 涵盖初始化、认证、会话、轮次、内容、工具调用和交互。协议要求以 [ACP v1 官方规范](https://agentclientprotocol.com/protocol/v1/overview) 为准。
- [RPC 契约](packages/plugin-dsh/src/shared/contracts.ts)、[宿主接口](packages/plugin-dsh/src/host/dsh.ts)、[前端接口](packages/plugin-dsh/src/ui/types.ts)、[宿主/前端边界](packages/plugin-dsh/src/host/bridge.ts)。
- [插件索引](docs/index.json) 与 [组合包图标](docs/icons/dsh-acp-switch.svg)。

## 参与开发

需要 Node.js `22.19.0`（[.nvmrc](.nvmrc)）和 `package.json` 固定的 pnpm 版本。使用 Corepack 时在项目根目录执行：

```sh
nvm use
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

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

## 贡献

欢迎到 [NateYip/dsh-acp-switch](https://github.com/NateYip/dsh-acp-switch) 提 issue 和 PR。分支命名、Gitflow、合并权限和发布流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。提交 PR 前：

1. 跑通 `pnpm run typecheck`、`pnpm test` 和 `pnpm run build`。
2. 改动安装、使用或开发步骤时，同步维护 [README.md](.github/README.md) 与 [README.zh-CN.md](README.zh-CN.md)。
3. 发布前用相应脚本重新生成 [src/registry.json](packages/plugin-dsh/src/registry.json) 与 [src/ui/icons.json](packages/plugin-dsh/src/ui/icons.json) 并检查差异；官方图标经白名单清理后以内联 SVG 打包，因为 DSH Web 的 CSP 不允许加载远程图片。
4. 展示元信息或版本变化时，更新 [locale/en.json](locale/en.json)、[locale/zh.json](locale/zh.json) 和 [docs/index.json](docs/index.json)，再用 `pnpm pack --dry-run` 核对文件列表。
5. 不要提交凭据、令牌或个人路径；保留 owner 校验与审批流程。

## 许可

插件源码遵循 [MIT 许可](LICENSE)。

交互式登录使用随包附带的 [xterm.js](https://github.com/xtermjs/xterm.js)，遵循 [MIT 许可](docs/xterm-LICENSE.txt)。

随包附带的目录快照与官方图标来自 [ACP Registry](https://github.com/agentclientprotocol/registry)，遵循 [Apache-2.0](docs/Apache-2.0.txt)。
