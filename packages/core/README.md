# acp-handoff

Standalone ACP client-side context handoff and read-only history SDK for Node.js 22.15+. No DSH, vendor credentials or model calls required.

独立于 DSH 的 ACP Client 侧上下文交接与只读历史回查 SDK（Node.js 22.15+）。宿主管理连接、会话恢复、权限与用户决策。每个授权范围（用户、工作区、会话、分支）分配独立且不复用的 `scope`。不同 Agent 保留各自的 ACP 会话；交接文本是背景，不是需要重新执行的工具调用。

## 安装 / Install

```sh
pnpm add acp-handoff
# or
npm install acp-handoff
```

### 子路径导出 / Subpath exports

| Import path | Purpose |
| --- | --- |
| `acp-handoff` | `Conversation`, `MemoryJournal`, `checkpoint`, `pending`, `formatHandoff`, `projectEntry` |
| `acp-handoff/acp` | `prompt`, `activityRecorder`, `reconcileReplay`, `appendLateActivity`, `HandoffError` |
| `acp-handoff/sqlite` | `SqliteJournal`, `SqliteHistory` (uses host-owned `node:sqlite` `DatabaseSync`) |
| `acp-handoff/history` | `History`, `HistoryError`, `historyErrorText` |
| `acp-handoff/mcp` | `historyServer`, `serveHistory`, `historyInputs` |
| `acp-handoff/bridge` | `openHistoryBridge` (host-owned per-session stdio MCP bridge) |
| `acp-handoff/relay` | Lightweight stdio-to-socket relay script spawned by local ACP agents |

## 接入已有 ACP Client

同一授权范围的各 Agent 共用一个 `Conversation`。下面的 `connection`、`subscribeToCurrentTurn` 和会话身份由宿主提供。与 DSH 插件的默认偏好不同，SDK 只有在宿主显式提供 `shareToolDetails` 时才记录详情。

```ts
import { Conversation } from 'acp-handoff'
import { prompt } from 'acp-handoff/acp'
import { SqliteJournal } from 'acp-handoff/sqlite'

const source = new SqliteJournal(db, scope)
const conversation = new Conversation(source)
await prompt(conversation, {
  target: { instance, sessionId, generation },
  text,
  async send(request, observe) {
    // 只订阅当前请求的通知，不接入 session/load 的回放。
    const unsubscribe = subscribeToCurrentTurn(observe)
    try {
      return await connection.agent.request('session/prompt', request)
    } finally {
      unsubscribe()
    }
  },
})
```

- `db` 为宿主持有的 `node:sqlite` `DatabaseSync`。`new Conversation()` 默认只存内存。`instance` 是稳定实例标识，不用模型名。恢复原会话保持 `generation`，新建会话复用旧 ID 时更换它。
- 默认记录用户文本、助手可见文本和工具 ID、标题、状态。仅通过 `shareToolDetails(update)` 返回所有参与者均可见的原文字符串。未经筛选的参数、私有输出、凭据及历史回查结果不要传入。工具未上报标准名称时，宿主也要过滤回查结果。
- 请求异常、取消、非 `end_turn` 或本地写入失败时，`conversation.outstanding()` 返回未决投递，阻止下一次发送。宿主必须确认原发送者已停止，再按回放或用户决策调用 `conversation.reconcile(id, { delivered: false })` 释放，或传 `{ delivered: true, entries }` 补入核实的本轮输入和可见活动。不要按超时自动释放。多个进程应指定唯一恢复方。

## 检查点、分支与迟到事件

`target.label` 只负责显示。同名实例用不同的 `instance`，重命名不改变已交付位置。`conversation.branchPoint()` 返回可序列化的版本、范围和已提交边界。`conversation.branch(point, 'fork')` 返回独立会话，只复制截至该边界的共享记录。`'rollback'` 另外停用原分支，旧读取、投递及回执失效。SQLite 可通过旧日志的 `replacementScope()` 找回回退后的范围。回退不是物理删除。

分支不复用原会话的投递位置、迟到事件或授权。宿主须分配新的远端 ACP 会话，保存新 `branchPoint().scope` 并用 `conversation.source` 新建回查桥接；不要将已看到后续内容的旧 Agent 会话直接用于分支。未决投递须先核对。

确认原轮次的唯一来源后，用 `appendLateActivity(conversation, { target, deliveryId, eventId, updates, shareToolDetails })` 补录完整事件批次。`eventId` 是该投递内稳定的事件标识，不能只用会复用的工具 ID。重复批次忽略；其他目标在下一次增量收到。无可靠归属时不要补录。

## 无法完整交接时

有确切传输限制的宿主可实现 `accepts(request)` 检查完整载荷；返回 `false` 时抛出 `HandoffError`，`state` 为 `not-sent`，允许用户启用回查、切换目标或取消。不会裁剪并重发。已经发送但失败、拒绝、达到限制时，`state` 为 `uncertain`，`cause` 保留原始错误或响应，`actions` 提供核对回放、询问用户或保留未决的选项。取消原样返回 `cancelled`，仍须核对。

## 用回放恢复未决轮次

`send(request, observe, deliveryId)` 的第三个参数是本次投递 ID。支持可靠回执的适配器应保存它与远端轮次的关联。原发送者已停止、`session/load` 成功后，调用 `reconcileReplay(conversation, { target, updates, receipt, shareToolDetails })`（从 `acp-handoff/acp` 导入）。`updates` 只收集本次加载的 `session/update`；传入与正常交接相同的授权投影。

`receipt` 由可信适配器提供，包含 `deliveryId`、回放用户消息的 `messageId`、`stopReason` 和完整回放标志 `complete`。只有原目标、原代次、投递 ID、末轮消息、完整输入和 `end_turn` 都吻合才返回 `recovered`。重复调用返回 `no-pending`；其他结果保留未决，不能因没找到消息就重发。ACP v1 不保证这些证据，不能将当前未决 ID 填进未知来源的回执。[`examples/standalone/replay-agent.mjs`](https://github.com/NateYip/dsh-acp-switch/blob/master/examples/standalone/replay-agent.mjs) 的 `_meta` 只用于模拟支持回执的实现。

## 只读回查

`acp-handoff/history` 的 `new History(source, authorized)` 绑定一份追加式日志快照，每次调用复查权限。`source` 可用 `MemoryJournal`、只读连接上的 `SqliteHistory` 或自行实现 `HistorySource`（连续、从 1 起的 ID）。`acp-handoff/mcp` 提供 `historyServer(history)` 和 `serveHistory(history)`，后者使用标准 stdio。不要将私有数据库交给 Agent 启动的子进程；使用受控服务或仅含获准记录的隔离副本。

`acp_history_list` 和 `acp_history_search` 返回记录 ID，传 `next` 到 `after` 并保留原 `revision` 翻页。`acp_history_read` 的 `field` 选 `text` 或 `detail`，传 `next` 到 `offset` 读到末尾。偏移按 UTF-16 计，分页不拆代理对。搜索是字面匹配，返回每条记录的首个命中位置。

本地 Node 宿主可用 `acp-handoff/bridge` 在宿主进程里提供 MCP。每个 ACP 会话单独创建桥接，`source` 必须是构造 `Conversation` 时的同一个实例：

```ts
import { openHistoryBridge } from 'acp-handoff/bridge'

const history = await openHistoryBridge(source, isStillAuthorized)
try {
  const { sessionId } = await connection.agent.request('session/new', {
    cwd, mcpServers: [...configuredServers, history.server],
  })
  const target = { instance, sessionId, generation }
  history.bind(target)
  // 保持桥接直到整个会话结束；每次 prompt 都传同一个 history。
  await prompt(conversation, { target, history, text, send, shareToolDetails })
} finally {
  await history.close()
}
```

Agent 启动的是一次性本地 stdio 转发进程，不接收数据库路径（Electron 等非标准 Node 宿主可通过 `options.node` 指定 Node 可执行文件路径）。宿主观察 `tools/list` 是否列出了 `acp_history_read`，每轮检查目标、日志来源和授权并更新可读上界。发现工具不表示模型一定使用它。未发现工具或连接已断、且仍获准共享时，详情直接内联。授权失败、错绑和关闭后拒绝投递。撤权时宿主应主动关闭，重连或换代时创建新桥接。仅用于受信任的本机进程，不是对同一系统账户下其他程序的沙箱；不要记录或共享转发端点。

## 仓库内本地验证

在仓库根目录执行：

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm run test:core-package
```

脚本会构建并在工作区外模拟外部消费者安装打包产物，运行两个独立示例：

1. [内存示例](https://github.com/NateYip/dsh-acp-switch/blob/master/examples/standalone/quickstart.mjs) 模拟 `session/update`，验证 A → B → A 增量背景与授权诊断回查。
2. [stdio 示例](https://github.com/NateYip/dsh-acp-switch/blob/master/examples/standalone/handoff.test.mjs) 启动独立模拟 Agent，验证三进程交接、MCP 分页读取日志和 Diff、撤权、无 MCP 内联详情及重启恢复。

可选实测：`OPENCODE_BIN=/absolute/path/to/opencode pnpm --filter @acp-switch/standalone test:interop` 使用真实 OpenCode 进程验证 A → B → 重启 A；`node examples/standalone/probe.mjs cursor-agent acp` 或 `node examples/standalone/probe.mjs codebuddy --acp` 可探测本地 ACP CLI 握手与加载能力。

[Source](https://github.com/NateYip/dsh-acp-switch/tree/master/packages/core) · [Issue tracker](https://github.com/NateYip/dsh-acp-switch/issues) · [MIT License](https://github.com/NateYip/dsh-acp-switch/blob/master/packages/core/LICENSE)
