# DSH ACP Switch

[English](README.md) | 简体中文

在 DeepSeek Harness 原生聊天里使用本机 [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) Agent。输入框左下角一个 Agent 菜单即可在 **DSH 原生**与支持 ACP v1 stdio 的 Agent 之间切换；消息、草稿、附件、停止按钮和会话列表继续使用 DSH。

**环境要求：** DeepSeek Harness `>= 0.3.0-rc.4`、本机已有一个 ACP v1 stdio Agent；仅从源码构建时需要 Node.js `>= 22.15`。

## 功能

- 一个菜单切换 Agent；随插件打包[官方 ACP Registry](https://agentclientprotocol.com/get-started/registry) 快照（45 项），目录项显示官方图标，手动添加的 Agent 使用默认兜底。
- 当前 ACP 会话公布的斜杠指令（`/acp:review src`），以及通过输入框模型按钮切换模型与推理强度。
- 文件、图片、音频和链接引用（`@./`、`@src/main.ts#L5-L20`）、只读会话回放、按工作区隔离的 ACP 会话。
- 钥匙串登录、本机文件与终端操作逐次审批、表单与权限交互、流式工具活动。
- 本地 HTTP 网关默认关闭；数据保存在 `DSH_HOME/acp-switch`。

## 安装

| 方式 | 操作 |
| --- | --- |
| npm（发布后） | `dsh plugin --profile <profile> add dsh-acp-switch`，或在**插件 → 添加插件**里填包名 |
| 本地目录 | `dsh plugin --profile web add ./`，或在**插件 → 添加插件**里选目录 |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`（pnpm 11 需先放行构建脚本，再由 `prepare` 构建 `dist/`） |
| 插件索引 | 在**发现 → 添加索引源**里填 `https://nateyip.github.io/dsh-acp-switch/index.json`，索引来自 [docs/index.json](docs/index.json) |

安装新组合包后重新加载插件或重启 DSH；本地链接的目录重新构建后需刷新 Web 页面（本项目没有自动 dev watcher）。

## 快速开始

1. 点击输入框左下角的 Agent 按钮（显示 **DSH 原生**），选择 **添加 Agent**。
2. 在 **本机已找到** 或 **ACP Registry** 分组选一项，点 **查看配置** 核对程序、参数和来源，再选 **仅添加** 或 **添加并使用**。
3. `npx`/`uvx` 项目首次运行可能联网下载第三方包；只发布二进制的项目需先按主页说明安装，再点 **重新检测**。只运行可信程序。
4. 快捷方式：在输入框输入 `/acp CodeBuddy` 搜索目录，或在 DSH 原生会话里说「帮我添加 Codex」拿到输入框上方的建议卡；**手动添加** 接受一行命令，例如 `codebuddy --acp`。
5. 选中 Agent 后，输入 `/` 使用其斜杠指令，用模型按钮切换模型/推理强度，输入 `@./` 添加 ACP 附件。**管理 Agent** 集中了登录、钥匙串、会话、高级选项和本地网关。
6. 随时切回 **DSH 原生**，会恢复切出前的模型与原生历史。

「本机已找到」只检查 `PATH`、Homebrew、NVM、Volta、Bun 和常用用户级 `bin` 目录中的已知可执行名，不会执行候选程序；只有在使用或测试连接时才启动进程并进行 ACP 握手。

## 使用说明

- **指令：** 输入框行首输入 `/` 显示 **当前 Agent 名称 · Agent 指令** 分组，`/acp:` 过滤 Agent 指令；按发送键才会执行。断线或 Agent 未公布指令时该分组隐藏。
- **模型：** 模型按钮跟随 ACP 会话的配置选项；推理强度按 Agent 返回的新配置走，切回原生会恢复本会话先前的模型，DSH 全局默认值不变。
- **会话与文件：** 每个 DSH 会话 + Agent + 工作目录组合保留自己的 ACP 上下文。文本上限 256 KB，图片和二进制各 10 MB，音频 25 MB，每轮合计 40 MB。本地会话标题可查看只读回放，**加载** 请求远端回放，**恢复** 只接续上下文，不会向 DSH 历史补写旧消息。
- **数据与网关：** 配置存 `agents.json`，凭据存系统钥匙串，会话/事件/回放存 SQLite，目录为 `DSH_HOME/acp-switch`（默认 `~/.dsh/acp-switch`）。在 **管理 Agent → 连接详情** 启用网关后，仅本次运行监听 `127.0.0.1:39100`；见 [10-local-agent-gateway.md](docs/ACP/10-local-agent-gateway.md)。
- **安全：** Agent 以当前系统用户权限运行，其自带工具可能独立于 DSH 权限设置。本机文件与终端操作默认关闭并逐次审批。不要在对话、启动参数或 JSON 中填写凭据，请用钥匙串。

## 文档

- [ACP 协议实现对照（中文）](docs/ACP/01-initialization.md)：初始化、认证、会话、轮次、内容、工具、交互与网关，按 ACP v1 规范逐项核对。
- [RPC 契约](src/shared/contracts.ts)、[宿主接口](src/host/dsh.ts)、[前端接口](src/ui/types.ts)、[宿主/前端边界](src/host/bridge.ts)。
- [插件索引](docs/index.json) 与 [组合包图标](docs/icons/dsh-acp-switch.svg)。

## 参与开发

需要 Node.js `22.19.0`（[.nvmrc](.nvmrc)）。在项目根目录执行：

```sh
nvm use
npm ci
npm run build
```

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 严格检查源码、脚本和测试的 TypeScript 类型 |
| `npm test` | 本地模拟 Agent 与临时目录测试；网关用例监听本机临时端口 |
| `npm run build` | 先类型检查，再生成宿主 ESM `dist/index.js` 与前端模块 `dist/client.js` |
| `npm run registry:update` | 从[官方目录](https://github.com/agentclientprotocol/registry)重新生成精简快照 |
| `npm run icons:update` | 重新下载并清理官方图标，生成 `src/ui/icons.json` |
| `npm run test:browser` | 设置 `DSH_TEST_URL` 或 `DSH_TEST_LOG` 后，用 Playwright 连接隔离的 DSH Web 实例 |
| `npm pack` | 重新构建并生成可分发的 tarball |

```text
src/shared          RPC 类型、Zod 校验、事件与模型映射
src/host            DSH 插件注册、owner 校验、会话绑定、流式回复
src/core            Agent 与会话管理、轮次互斥与取消、表单与审批
src/infrastructure  ACP SDK、子进程、SQLite、钥匙串、Agent 发现、HTTP 网关
src/ui              React 组件、状态同步、输入与模型目录适配
```

React 和 UI 组件由运行中的 DSH 提供，不在本仓库安装。宿主或前端代码改动后都要重新构建；桌面版开发保留本地插件链接和 `node_modules`，Web 版可用 `dsh plugin --profile web add ./`。新增 RPC 方法时，同步更新 [contracts.ts](src/shared/contracts.ts) 里的输入校验与返回类型。

## 贡献

欢迎到 [NateYip/dsh-acp-switch](https://github.com/NateYip/dsh-acp-switch) 提 issue 和 PR。提交 PR 前：

1. 跑通 `npm run typecheck`、`npm test` 和 `npm run build`。
2. 改动安装、使用或开发步骤时，同步维护 [README.md](README.md) 与 [README.zh-CN.md](README.zh-CN.md)。
3. 发布前用相应脚本重新生成 [src/registry.json](src/registry.json) 与 [src/ui/icons.json](src/ui/icons.json) 并检查差异；官方图标经白名单清理后以内联 SVG 打包，因为 DSH Web 的 CSP 不允许加载远程图片。
4. 展示元信息或版本变化时，更新 [locale/en.json](locale/en.json)、[locale/zh.json](locale/zh.json) 和 [docs/index.json](docs/index.json)，再用 `npm pack --dry-run` 核对文件列表。
5. 不要提交凭据、令牌或个人路径；保留 owner 校验与审批流程。

## 许可

随包附带的目录快照与官方图标来自 [ACP Registry](https://github.com/agentclientprotocol/registry)，遵循 [Apache-2.0](docs/Apache-2.0.txt)。插件源码尚未声明许可，若要作为开源项目被复用，请先补一份 `LICENSE`。
