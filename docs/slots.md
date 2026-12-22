# DSH 的 slot 和 ACP 消息路由

以下对应 DeepSeek Harness 0.3.0-rc.2。插件源码采用 TypeScript，运行时加载构建后的 JS。浏览器部分见 [src/ui/index.tsx](../src/ui/index.tsx)，宿主部分见 [src/host/bridge.ts](../src/host/bridge.ts)。会话切换在 [session-binding.ts](../src/host/session-binding.ts) 中处理，原生回复由 [stream-adapter.ts](../src/host/stream-adapter.ts) 生成。

## 原生界面如何挂载选择器

DSH 的父组件声明 slot 名称、类型和作用域，在 JSX 中调用 `renderSlot`。例如 `ui-conversation` 声明 `conversation.input.left` 为会话级列表，`InputBar.tsx` 在输入框左下角渲染它。

插件用 `ctx.slots.inject` 等待位置出现，向 `ctx.slots.register` 提交 React 组件。下例省略了网络请求和错误处理。

```jsx
const name = 'conversation.input.left'
ctx.slots.inject(name, () => ctx.slots.register({
  name,
  id: 'acp-switch',
  order: 12,
  inject: sessionId => ({ sessionId, choose: agent =>
    rpc('bind', { session: sessionId, agent }) }),
}, Selector))
```

外层 inject 处理 slot 的生命周期。注册选项中的 inject 针对每次挂载提供业务 props，参数由 scope 决定。register 返回的清理函数在插件卸载或父级撤回位置时生效。组件使用宿主的 React，前端没有创建另一个 React 根节点。

| 本插件使用的位置 | 用途 |
| --- | --- |
| conversation.input.left | Agent 下拉选择器，包括 DSH 原生和管理入口 |
| conversation.input.dock | 输入栏上方的审批、表单与错误。管理对话框只配置 Agent 和 ACP 会话 |
| conversation.chat.turnTail | 依据 DSH 会话和轮次补充 ACP 计划、工具结果、diff、终端输出和媒体 |

这些位置都是 list。其余类型包括仅有一个组件的 single、按键选择组件的 keyed、按 priority 运行 select 直到命中的 chain、包裹已有内容的 hoc。自定义输入框可用 composer 的 chain，本插件保留原生输入框。

## 原生模型菜单与 ACP 配置

DSH 的 `conversation.input.model` 是 single。它的子 slot 可定制标签、附加选项和详情页，无法直接替换内置模型列表。插件保留了 DSH 自带的按钮、搜索、键盘操作和推理强度菜单。

1. [会话目录适配](../src/ui/adapters/model-directory.ts) 通过 `ctx.modelDirectories.directoryFor(sessionId)` 取得原生菜单和 `/model` 共用的目录。绑定期间仅临时替换这个实例的 `load` 和 `select`，将 ACP 列表发布到它的 `store`。原生模型目录刷新时，插件继续呈现当前 ACP 配置。切回或组件卸载时释放订阅，恢复方法并重新载入原生目录。
2. [模型映射](../src/shared/model-options.ts) 从 [ACP 会话配置](https://agentclientprotocol.com/protocol/v1/session-config-options) 读取 `model` 和 `thought_level`，保留分组及原始 ID。未提供分类时也识别常见的模型和推理选项 ID。菜单里的默认模型仅用于显示，不向 Agent 写入占位值。
3. 选择结果经插件 RPC 传给当前会话。宿主校验绑定、空闲状态、配置版本和候选值，调用 `session/set_config_option`。返回值和 `config_option_update` 都按完整列表处理。旧菜单不能修改新配置。此路径不调用会修改 DSH 全局默认值的原生选模 RPC。

目录适配依赖 DSH 0.3.0-rc.2 的实例接口。升级 DSH 时应复查 `ui-model-selection` 的 `service.ts`、`directory.ts` 和 `index.ts`。如果目录存在但无法接入，模型和推理配置会保留在「管理 Agent」。

## ACP 斜杠命令

插件在 DSH 的 `ctx.inputTriggers` 注册会话级候选来源 [acp-command](../src/ui/adapters/slash-commands.ts)，沿用原生菜单、命令标签、参数提示、附件和草稿。该来源只处理行首的 `/`。普通命令继续交给 DSH 分派，选择 Agent 分组中的命令或输入 `/acp:名称` 才明确使用 ACP。

- [ACP 连接](../src/infrastructure/acp/link.ts) 按 sessionId 接收 `available_commands_update`，每次用完整列表替换旧值，包括空列表。新建、加载或恢复期间到达的通知也会保留。重连后只采纳新连接的通知。
- 菜单状态请求携带上次收到的指令版本，列表变化时才返回指令描述和 `input.hint`。通过 `subscribeLexicon` 通知 DSH 更新已打开的菜单。指令版本和模型配置版本相互独立。
- [宿主](../src/host/bridge.ts) 在提交时核对当前绑定、工作区、指令版本和名称，将 `/acp:review src` 还原为 `/review src`，交给 `sessionController.prompt`。这条用户消息通过原有的队列和适配器进入 ACP 的 `session/prompt`。失效的命令会报错并保留草稿。

## 为什么还要写宿主端

Slot 只负责呈现。选择器通过 DSH 的 `connection.rpc` 传递当前会话 ID 和目标 Agent。宿主校验 owner 身份后，在会话空闲时连接目标 Agent，使用 `agent.model.select` 指定当前会话的适配器，保存之前的模型以便切回。不会改写 DSH 全局默认模型。

1. DSH 用户照常点击发送，原生队列接收消息。宿主在 `agent/inbox/claimed` 核对路由。到 `agent/pre-step` 时本轮路由已固定。
2. 插件只取本轮用户提交的内容，按 Agent 能力准备附件。ACP 按 DSH 会话、工作目录和 Agent 维护独立的远端 sessionId。
3. `ctx.llm.registerAdapter` 注册的适配器将回复、思考转换为 DSH 的 block-start、delta、block-end、finish。原生消息记录、渲染、复制和停止按钮仍由 DSH 管理。
4. ACP 的工具已经由外部 Agent 执行。插件仅展示记录，避免 DSH 再执行一次。原生停止信号会触发 ACP 的 session/cancel。
5. 切回 DSH 原生后，DSH 仍能使用本会话的可见历史。切到其他 ACP Agent 时只发送本轮输入，不自动分享过去的聊天内容。

在 [DSH 源码](https://github.com/deepseek-ai/deepseek-harness) 中可从 ui-slots、ui-renderer、ui-conversation 的 contract/slots.ts 与 skeleton/InputBar.tsx 追踪前端挂载，从 agent-loop/src/agent.ts 和 llm/src/index.ts 追踪宿主分派。

## 原生交互

选择器在输入框左下角使用 DSH 的 Button 和 Menu。菜单通过 portal 脱离输入框的裁剪区域。添加与管理使用 Modal，搜索和选项复用 Input、Switch、Checkbox 和 Tag。构建把 `@deepseek-ai/dsh-client-ui-primitives/client` 标为外部模块，运行时由 DSH 模块加载器提供。主题色跟随宿主的 `--dsw-*` 变量。

- 宿主通过 `ctx.tools.register` 向原生 Agent 提供 `acp_agents`。search 只返回目录匹配结果和本机可用性。propose 将建议暂存在发起请求的 DSH 会话下。工具没有保存、安装、运行命令的参数或权限。
- `conversation.input.dock` 从当前会话状态读取建议、待处理交互和运行进度。只有 owner 可以通过 RPC 保存或使用配置。目录添加会重新核对启动路径和参数。DSH 的 `turnTail` 在轮次结束后发布，插件用它展示该轮的最终工具记录。
- `ctx.inputTriggers.registerSource` 为原生编辑器挂上 `/acp` 命令和 `@` 文件候选。「ACP 附件」由原生编辑器保存引用元数据，序列化时在当前绑定下登记选中的文件，宿主只解析已登记的引用。普通文字和网关输入里的路径不会直接触发插件读取。
- 文件点击沿用 DSH 侧栏的文件资源地址及行号参数。自动跟随需手动开启，宿主会先解析真实路径并检查工作区边界。
