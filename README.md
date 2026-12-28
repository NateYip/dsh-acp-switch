# DSH ACP Switch

[User guide](https://github.com/NateYip/dsh-acp-switch/blob/master/.github/README.md) · [简体中文](https://github.com/NateYip/dsh-acp-switch/blob/master/README_zh-CN.md) · [Releases](https://github.com/NateYip/dsh-acp-switch/releases/latest)

DSH ACP Switch is a [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) plugin for switching between the native agent and local [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) agents in one conversation. Each agent retains its own session, authentication and tools.

## Installation

Requires DSH `^0.3.0-rc.4` or `^0.4.0-alpha.1` and a local ACP v1 agent that supports stdio.

**Desktop:** Open **Plugins → Add plugin** and enter `dsh-acp-switch`.

**Web profile:**

```sh
dsh plugin --profile web add dsh-acp-switch
```

Reload the plugin and select **DSH native → Add agent** in the composer. Review the launch command before signing in. Agents run with your system permissions, and `npx` or `uvx` may download third-party software.

## Context sharing

For example, Cursor can run a test suite and CodeBuddy can inspect the recorded failure without rerunning it. Switch agents after the turn ends, in the same chat and working directory.

**Context sync and tool detail sharing are enabled by default.** The next message includes visible text and tool status the selected agent has missed. The agent can query recorded output, logs and diffs through the read-only `acp-history` MCP server. If history tools are unavailable, permitted details from missed turns are included in full. Large prompts may exceed the agent's context limit.

Logs and diffs may contain sensitive data. Review both options in **Plugin settings → Preferences** before switching. Disabling sharing cannot recall data already sent.

## 中文说明

DSH ACP Switch 支持在同一 DeepSeek Harness 对话中切换原生 Agent 与本机 ACP Agent。桌面版在 **插件 → 添加插件** 中输入 `dsh-acp-switch`，Web 版使用上方命令。重新加载插件后，在输入框选择 **DSH 原生 → 添加 Agent**，核对启动命令和来源。

**自动同步与工具详情共享默认开启。** 切换后的下一条消息会附带目标 Agent 尚未收到的可见正文和工具状态。若无法使用历史回查工具，获准共享的工具输出、终端日志和文件差异会随消息全文发送。此类内容可能包含敏感信息，请在 **插件设置 → 通用偏好** 中确认共享范围。已发送的内容无法撤回。

[Source](https://github.com/NateYip/dsh-acp-switch) · [Issue tracker](https://github.com/NateYip/dsh-acp-switch/issues) · [MIT License](https://github.com/NateYip/dsh-acp-switch/blob/master/LICENSE)
