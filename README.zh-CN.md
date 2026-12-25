# DSH ACP Switch

[English](.github/README.md) | 简体中文

在 DeepSeek Harness 原生聊天里使用本机 [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) Agent。输入框左下角一个 Agent 菜单即可在 **DSH 原生**与支持 ACP v1 stdio 的 Agent 之间切换；消息、草稿、附件、停止按钮和会话列表继续使用 DSH。

**环境要求：** DeepSeek Harness `^0.3.0-rc.4` 或 `0.4.0-alpha.1`、本机已有一个 ACP v1 stdio Agent；仅从源码构建插件时需要 Node.js `>= 22.15`。

## 功能

- 界面跟随 DSH 的语言设置，支持简体中文和英文，其他内置语言回退到英文。Agent 提供的消息、模型名称和命令说明保留原文。
- 一个菜单切换 Agent；随插件打包[官方 ACP Registry](https://agentclientprotocol.com/get-started/registry) 快照（45 项），目录项显示官方图标，手动添加的 Agent 使用默认兜底。
- 当前 ACP 会话公布的斜杠指令（`/acp:review src`），以及通过输入框模型按钮切换模型与推理强度。
- 文件、图片、音频和链接引用（`@./`、`@src/main.ts#L5-L20`）、只读会话回放、按工作区隔离的 ACP 会话。
- 钥匙串与交互式终端登录，DSH 原生审批、文件读取、Diff 和终端输出。
- ACP 会话改名、实时通知、多计划与 Markdown 计划、上下文压缩摘要、子 Agent 任务与交互。
- 本地 HTTP 网关默认关闭；数据保存在 `DSH_HOME/acp-switch`。

## 安装

| 方式 | 操作 |
| --- | --- |
| [GitHub Release 预构建包（推荐）](https://github.com/NateYip/dsh-acp-switch/releases/latest) | 复制发布说明中的安装命令，或下载附件 `dsh-acp-switch-<版本>.tgz` 后执行 `dsh plugin --profile web add "/绝对路径/安装包.tgz"`。不要下载 Source code。无需编译，安装时仍需联网获取依赖 |
| [npm 公共仓库](https://www.npmjs.com/package/dsh-acp-switch)（发布后） | `dsh plugin --profile <profile> add dsh-acp-switch`，或在**插件 → 添加插件**里填包名。通过 pnpm 发布的包包含预构建产物 |
| 本地目录 | `dsh plugin --profile web add ./`，或在**插件 → 添加插件**里选目录 |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`（pnpm 11 需先放行构建脚本，再由 `prepare` 构建 `dist/`） |
| 插件索引 | 在**发现 → 添加索引源**里填 `https://nateyip.github.io/dsh-acp-switch/index.json`，索引来自 [docs/index.json](docs/index.json) |

安装新组合包后重新加载插件或重启 DSH；本地链接的目录重新构建后需刷新 Web 页面（本项目没有自动 dev watcher）。

## 快速开始

1. 点击输入框左下角的 Agent 按钮（显示 **DSH 原生**），选择 **添加 Agent**。
2. 在 **本机已找到** 或 **ACP Registry** 分组选一项，点 **查看配置** 核对程序、参数和来源，再选 **仅添加** 或 **添加并使用**。
3. `npx`/`uvx` 项目首次运行可能联网下载第三方包；只发布二进制的项目需先按主页说明安装，再点 **重新检测**。只运行可信程序。
4. 快捷方式：在输入框输入 `/acp CodeBuddy` 搜索目录，或在 DSH 原生会话里说「帮我添加 Codex」拿到输入框上方的建议卡；**手动添加** 接受一行命令，例如 `codebuddy --acp`。
5. 选中 Agent 后，输入 `/` 使用其斜杠指令，用模型按钮切换模型/推理强度，输入 `@./` 添加 ACP 附件。**Agent 设置** 用于查看连接状态、登录、重连/强制重置和管理当前工作区的会话。
6. 随时切回 **DSH 原生**，会恢复切出前的模型与原生历史。

「本机已找到」只检查 `PATH`、Homebrew、NVM、Volta、Bun 和常用用户级 `bin` 目录中的已知可执行名，不会执行候选程序；只有在使用或测试连接时才启动进程并进行 ACP 握手。

## 使用说明

- **插件设置：** 从侧边栏 **插件 → 已安装插件 → ACP Agent 切换** 或输入框菜单的 **插件设置** 进入。不必打开会话即可增删改 Agent、管理钥匙串变量和保存偏好。默认 Agent 在 ACP 列表中置顶，未绑定时优先用于管理，不会自动启动或接管对话。跟随工具打开文件可按会话覆盖；隐藏子任务不影响审批请求。
- **指令：** 输入框行首输入 `/` 显示 **当前 Agent 名称 · Agent 指令** 分组，`/acp:` 过滤 Agent 指令；按发送键才会执行。断线或 Agent 未公布指令时该分组隐藏。
- **模型：** 模型按钮跟随 ACP 会话的配置选项；推理强度按 Agent 返回的新配置走，切回原生会恢复本会话先前的模型，DSH 全局默认值不变。
- **切换与交接：** 同一个 DSH 会话里，每个 Agent 和工作目录保留独立的 ACP 会话。原生 → ACP、ACP → ACP 默认通过 `session/prompt` 补齐缺失的可见正文和工具状态。能关联到输入 ID 的 ACP 活动还包括中间正文、计划和文件变更概况。切回原生直接使用 DSH 已有的消息。主动新建或首次手动加载、恢复的会话不会收到此前的 DSH 历史。交接不按条数或字符数截断；不含私有推理、原始工具参数或附件二进制，也不能恢复宿主已删除、压缩替换或未记录的内容。
- **历史回查：** 在 **插件设置 → 通用偏好** 开启自动同步后，插件为新连接的 ACP 会话添加只读 `acp-history` MCP。支持时可用 `acp_history_list`、`acp_history_search` 和 `acp_history_read` 分页回查。切回 DSH 后，主 Agent 也能通过同名原生工具查询。关闭同步会阻止新查询，不能收回已发送的内容。若建连时关闭了同步，重新开启后需重连才能挂载 MCP。
- **工具详情（默认开启）：** 自动同步时，Agent 可读取当前会话此前可见轮次的工具输出、终端日志和文件差异。它们可能包含敏感信息。若回查工具不可用，缺失轮次的详情会全文随对话发送，目标可能拒绝超大的请求。切换到不可信 Agent 前，请在 **插件设置 → 通用偏好** 关闭 **允许回查工具输出、终端日志和文件差异**。已明确关闭的设置会保留。
- **回查提示：** `detailsEnabled: false` 表示共享已关闭，不能据此判断原始输出是否存在。开启时，选择 `hasDetail: true` 的记录读取 `field: "detail"`。同一次工具调用可能有多条状态更新，通常应查看最后一条。`NO_DETAIL` 表示该条记录没有可读详情；`HISTORY_INACTIVE` 表示本轮没有有效授权。
- **会话与文件：** 文本附件上限 256 KB，图片和二进制各 10 MB，音频 25 MB，每轮合计 40 MB。本地会话标题可查看只读回放，**加载** 请求远端回放，**恢复** 只接续上下文，不会向 DSH 历史补写旧消息。
- **多根工作区：** 使用该会话的本地工作目录。调整工作区目录顺序不会把会话切到另一目录，也不会自动将其他根目录加入 ACP 的访问范围。
- **空闲回收：** 逐个 Agent 和工作目录计时，默认空闲 15 分钟后退出进程。在 **插件设置 → 通用偏好** 中可设为 1–1440 分钟，0 表示禁用。运行任务、审批、登录和活动子任务会阻止回收。下次发送消息时尝试恢复原会话；若 Agent 不支持恢复或加载，仍有会话的进程会保留。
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
| `pnpm run build` | 先类型检查，再生成宿主 ESM `dist/index.js` 与前端模块 `dist/client.js` |
| `pnpm run registry:update` | 从[官方目录](https://github.com/agentclientprotocol/registry)重新生成精简快照 |
| `pnpm run icons:update` | 重新下载并清理官方图标，生成 `packages/plugin-dsh/src/ui/icons.json` |
| `pnpm run test:browser` | 设置 `DSH_TEST_URL` 或 `DSH_TEST_LOG` 后，用 Playwright 连接隔离的 DSH Web 实例 |
| `pnpm pack` | 重新构建并生成可分发的 tarball |

工作区采用 pnpm + Turborepo。根目录仍是插件分发入口；原 `src/` 和 `tests/` 仅保留作迁移参考，新代码和测试请放到对应工作区包中。

- [packages/core](packages/core)：独立 ACP 交接库，支持内存和 SQLite 日志，不依赖 DSH。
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
