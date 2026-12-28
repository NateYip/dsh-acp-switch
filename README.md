# DSH ACP Switch

Switch coding agents **in the same DeepSeek Harness chat**. Ask one agent to run a test, let another inspect the failure, then switch back for review. Each agent keeps its own ACP session, sign-in, skills and tools.

[English guide](https://github.com/NateYip/dsh-acp-switch/blob/master/.github/README.md) · [简体中文指南](https://github.com/NateYip/dsh-acp-switch/blob/master/README.zh-CN.md) · [Releases](https://github.com/NateYip/dsh-acp-switch/releases/latest)

## Install

In **Plugins → Add plugin**, enter `dsh-acp-switch`. For the Web profile:

```sh
dsh plugin --profile web add dsh-acp-switch
```

Reload DSH, then choose **DSH native → Add agent** in the composer. Review the launch command before using it. `npx` and `uvx` entries may download third-party software. Requires DSH `^0.3.0-rc.4` or `^0.4.0-alpha.1` and a local [ACP v1](https://agentclientprotocol.com/) stdio agent.

## What gets shared?

On the next message, the selected agent receives missed visible conversation text and tool status. With a connected history MCP server, it can search and read recorded output, logs and diffs in pages. Without it, the plugin includes authorized details of missed turns inline. The receiving agent may reject oversized prompts.

**Context sync and tool details are on by default.** Logs and file changes may contain sensitive data. Before switching agents, review **Plugin settings → Preferences**. Turning sharing off cannot recall content already sent.

## 中文速览

在 DSH 的 **插件 → 添加插件** 中输入 `dsh-acp-switch`，重新加载后，从输入框左下角选择 **DSH 原生 → 添加 Agent**。在同一对话中切换 Agent，下一条消息会补齐缺失的可见正文和工具状态。切回原 Agent 时，保留它自己的会话。

**自动同步和工具详情共享默认开启。** 回查工具不可用时，缺失轮次中的工具输出、终端日志和文件差异会随对话全文发送。切换前请在 **插件设置 → 通用偏好** 检查共享范围。

MIT · [Source and support](https://github.com/NateYip/dsh-acp-switch)
