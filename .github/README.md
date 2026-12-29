# <img src="../docs/icons/dsh-acp-switch.png" width="40" height="40" alt=""> DSH ACP Switch

[![npm version](https://img.shields.io/npm/v/dsh-acp-switch)](https://www.npmjs.com/package/dsh-acp-switch)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](../LICENSE)

English · [简体中文](../README_zh-CN.md) · [Releases](https://github.com/NateYip/dsh-acp-switch/releases/latest) · [SDK](../packages/core/README.md) · [Contributing](../CONTRIBUTING.md)

DSH ACP Switch is a [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/DeepSeek-Harness) plugin for switching between the native agent and local [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) agents in a single conversation.

- **One conversation:** Switch agents in the composer. DSH retains the conversation, drafts, attachments and stop control.
- **Independent sessions:** Each ACP agent uses its own authentication, models, skills and MCP configuration.
- **Context handoff:** The next agent can use prior messages and inspect recorded tool output without rerunning commands.

## Installation

Requires DSH `^0.3.0-rc.4` or `^0.4.0-alpha.1` and a local ACP v1 agent that supports stdio. Building from source requires Node.js `>=22.15`.

**Desktop:** Open **Plugins → Add plugin** and enter `dsh-acp-switch`.

**Web profile:**

```sh
dsh plugin --profile web add dsh-acp-switch
```

Reload the plugin or restart DSH. Installing the npm package as a project dependency does not register it with DSH.

<details>
<summary>Other options: prebuilt archive, plugin index, local development and Git</summary>

| Method | How |
| --- | --- |
| Prebuilt archive | Download `dsh-acp-switch-<version>.tgz` from the [latest release](https://github.com/NateYip/dsh-acp-switch/releases/latest) and run `dsh plugin --profile web add "/absolute/path/to/package.tgz"`. Installation still downloads dependencies. |
| Local checkout | Build as described below, then run `dsh plugin --profile web add ./` or choose the repository root under **Plugins → Add plugin**. |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`. Source installs run `prepare` and need a working Node.js `>=22.15`; the DSH Desktop plugin-install environment may not be able to build. Use npm or the prebuilt archive if the build fails. |
| Plugin market | Add `https://nateyip.github.io/dsh-acp-switch/index.json` under **Discover → Add index source**; the index is generated from [docs/index.json](../docs/index.json) |

</details>

## Quick start

> [!IMPORTANT]
> **Context sync and tool detail sharing are enabled by default.** Logs and diffs may contain sensitive data. If history tools are unavailable, permitted details from missed turns are sent in full with the next message. Review both settings in **Plugin settings → Preferences** before switching. Disabling sharing cannot recall data already sent.

1. Select **DSH native → Add agent** at the lower left of the composer.
2. Choose an agent under **Found locally** or [ACP Registry](https://agentclientprotocol.com/get-started/registry). In **Review settings**, verify the executable, arguments and source. `npx` and `uvx` may download third-party code.
3. Select **Add and use** and sign in if required. To configure an agent without starting it, select **Add only**.
4. After the turn ends, select another agent in the same conversation and working directory. Do not select **New session** to continue an existing task.

### Example: diagnosing a test failure

| Agent | Task | Context available |
| --- | --- | --- |
| Cursor | Run the test suite. | DSH displays the reply and the plugin records reported tool activity. |
| CodeBuddy | Identify the failing assertion from the recorded output. | With sharing enabled, CodeBuddy receives the missing conversation and can inspect the test log. |
| Cursor | Propose a fix based on the diagnosis. | If the original session is available, Cursor receives only the intervening work. |
| DSH native | Summarize the findings. | DSH restores its previous model and uses its native history. |

Available features depend on the agent's ACP implementation. The plugin never reruns tools to reconstruct history.

<details>
<summary>Agent discovery and manual configuration</summary>

- Search the registry with `/acp CodeBuddy`, or ask the native agent to add Codex and review the proposed configuration above the composer.
- **Add manually** accepts a command such as `codebuddy --acp`. For binary-only agents, install the executable from the publisher and select **Scan again**.
- Discovery checks known executable names in `PATH`, Homebrew, NVM, Volta, Bun and common user `bin` directories. It starts a process only when testing or using an agent.
- **Agent settings** provides connection status, sign-in, reconnect, force reset and workspace session management.

</details>

## Context sharing

With sync enabled, the next `session/prompt` includes visible text and tool status the selected agent has not received. ACP activity linked to an input ID can also include intermediate text, plans and file change summaries. The plugin imposes no fixed message or character limit, but the receiving agent may reject oversized prompts.

Explicitly creating a session or manually loading or resuming one for the first time excludes earlier DSH history. Handoffs exclude private reasoning, raw tool arguments and binary attachments. Deleted, replaced or unrecorded content cannot be reconstructed.

<details>
<summary>Read-only history tools and troubleshooting</summary>

With sync enabled, new ACP connections receive a read-only `acp-history` MCP server. During an authorized turn, the agent can query the permitted history of the current session, including earlier turns.

| Tool | How to use it |
| --- | --- |
| `acp_history_list` | Find a record with `hasDetail: true`. One tool call can have several status updates. |
| `acp_history_search` | Search for literal text such as `BUILD_FAILED`. Keep `revision` and pass `next` as `after` for another page. |
| `acp_history_read` | Read by `id`. Use `field: "text"` for text or status, `field: "detail"` for details. Pass `next` as `offset` to continue. |

If a tool record shows only `completed`, check the following fields:

- `detailsEnabled: false` means sharing is off, not that output was never recorded. Check **Plugin settings → Preferences → Share tool output, terminal logs and file diffs**. Explicit opt-outs are preserved.
- `NO_DETAIL` means this record has no readable details. Check other updates for the same call. Output the source never reported can't be recovered.
- `HISTORY_INACTIVE` means the current turn has no active grant. Send a new message in this session. If sync was off at connection time, enable it and reconnect.

</details>

## Configuration

Open **Plugins → Installed plugins → ACP agent switch** or **Plugin settings** in the composer menu to manage agents, keychain variables and preferences without opening a session.

| Setting | Behavior |
| --- | --- |
| Default agent | Appears first in the ACP list and is preselected for management when no agent is bound. It does not start automatically or redirect conversations. |
| Commands | Enter `/` at the start of the composer to list commands or `/acp:` to filter agent commands. Commands run only on send. The group is hidden when disconnected or when the agent provides no commands. |
| Models | The active ACP session supplies model and reasoning effort options. Switching back restores the previous native model without changing DSH defaults. |
| Initial options | Connect an agent supporting `session/options`. Under **Agent settings → ACP sessions**, enable **Choose options before creating, loading or resuming a session**, then choose an operation. Only edits are sent; the agent's response determines the actual settings. Edit active sessions directly. |
| MCP | Stdio servers require absolute executable paths. Older configurations remain editable. HTTP and SSE require agent support. |
| Attachments | Reference files with `@./` or `@src/main.ts#L5-L20`. Limits per attachment: 256 KB for text, 10 MB for images or binaries, 25 MB for audio. The total limit is 40 MB per turn. |
| Language | The interface follows DSH in English and Simplified Chinese, with English as the fallback. Agent content stays in its original language. |
| Session history | Select a local session title for read-only replay. **Load** requests remote replay; **Resume** continues the context only. Neither writes old messages into DSH history. |
| Workspace | Each session uses its own local working directory. Reordering workspace roots does not change that directory or expand access. |
| Activity | File following can be overridden per session. Hiding subagent activity does not hide approval requests. |

**Idle timeout:** Each agent and working directory has an independent 15-minute timeout. Set it to 1–1440 minutes in **Plugin settings → Preferences**, or `0` to disable. Tasks, approvals, sign-ins and active subtasks prevent release. The next message attempts to restore the same session. Agents with live sessions but no resume or load support stay running.

After a user accepts a URL interaction, the plugin waits up to 15 minutes for the optional `elicitation/complete` notification. Expiry only releases the idle timer hold; it does not indicate success or failure.

## Data storage and permissions

- The plugin stores configuration in `agents.json` and sessions, events and replay data in SQLite under `DSH_HOME/acp-switch` (default `~/.dsh/acp-switch`). Credentials use the system keychain.
- **Optional keychain:** Agents that do not need keychain variables work without `@napi-rs/keyring`. If the binding or system keychain is unavailable, agents that need stored credentials fail to start with an error. The plugin never substitutes plain-text settings or same-name environment variables.
- The optional [local HTTP gateway](../docs/local-agent-gateway.md) runs only when enabled in **Plugin settings** for this run. It listens on `127.0.0.1` (default port `39100`). Save a port change before restarting the gateway. Environment-managed gateways are read-only here.
- **Security:** New and existing agents can request supported local operations, even if the old setting was off. Each file read, file write or terminal creation through the plugin still requires separate approval. Agents run as your system user and their own tools may bypass DSH permission settings. Never put credentials into a conversation, launch arguments or JSON; use the keychain instead.

<details>
<summary>ACP v1 sessions, tasks and interactive sign-in</summary>

- Text and reasoning stream through DSH as the agent produces them. Tool and subagent activity arrives over SSE. Menus, approvals and the sign-in terminal fetch changes on notification. After a reconnect, the plugin catches up from local history. If DSH runs behind a reverse proxy, disable response buffering for `/api/acp-switch/stream`.
- In **Agent settings**, choose **Rename** beside a local or remote ACP session if the agent supports renaming. The saved title comes from the agent. Live notices appear only in the current session and can be dismissed. They stay out of history.
- Stopping a turn targets its session. If the agent fails to acknowledge cancellation, the plugin isolates that session and leaves other sessions running. If the session cannot be resumed, start a new one or reconnect once other tasks have finished.
- Expand tool calls to inspect file reads, diffs and terminal output. During a turn, one-shot allow/deny decisions prefer DSH's approval service. Paired persistent choices use the DSH question service's approval mode; the agent owns persistence. Custom choices retain their ACP controls. Native denial, cancellation or failure never triggers a second prompt.
- Text, boolean, single- and multiple-choice questions prefer DSH's native question UI. Defaults, constrained fields, numbers and URL confirmations keep the ACP controls. Ordinary question answers never authorize tool execution.
- On each connection the plugin advertises the file and terminal capabilities the host supports. Requests to read or write files or create terminals require an active DSH turn. Files use the host filesystem with the available session sandbox policy on writes. Terminals use managed subprocesses. Denied calls never retry via Node.js. This does not expose the entire DSH tool registry or run subprocesses through the Bash sandbox.
- Checklist and Markdown plans update or disappear by ID. Expand **Context compaction** to see the status, summary or error reported by the agent. The agent handles compaction and the plugin retains local history.
- Open **Subagents** above the composer for task states, messages and tool activity. You can answer child approval requests and forms. **Stop subtask** appears only when the agent grants cancellation on the current connection. Replaying history grants no control.
- If the agent and host support interactive login, open **Agent settings → Sign-in and keychain**. Review the program, arguments and additional environment variables before choosing **Open sign-in terminal**. Login uses a separate terminal. Closing the panel cancels login. A successful exit reconnects the agent in this workspace. Terminal login input and output stay out of chat history.

</details>

## Reference

- [Local ACP reference notes](../docs/ACP/) cover initialization, authentication, sessions, prompt turns, content, tool calls and elicitation. See the [ACP v1 specification](https://agentclientprotocol.com/protocol/v1/overview) for protocol requirements.
- [RPC contract](../packages/plugin-dsh/src/shared/contracts.ts), [Host interface](../packages/plugin-dsh/src/host/dsh.ts), [Client types](../packages/plugin-dsh/src/ui/types.ts), [Host/Client boundary](../packages/plugin-dsh/src/host/bridge.ts).
- [Plugin market index](../docs/index.json) and [bundle icon](../docs/icons/dsh-acp-switch.svg).

## Development

Use Node.js `22.19.0` ([.nvmrc](../.nvmrc)) and the pnpm version pinned in `package.json`. With Corepack, from the repository root:

```sh
nvm use
corepack pnpm install --frozen-lockfile
corepack pnpm run build
```

<details>
<summary>Workspace structure and verification commands</summary>

| Command | Purpose |
| --- | --- |
| `pnpm run typecheck` | Strict TypeScript check of sources, scripts and tests |
| `pnpm test` | Local mock agent and temporary-directory tests; gateway cases bind a temporary loopback port |
| `pnpm run build` | Typecheck and build host `dist/index.js`, client `dist/client.js` and history relay `dist/relay.js` |
| `pnpm run registry:update` | Regenerate the trimmed registry snapshot from the [official registry](https://github.com/agentclientprotocol/registry) |
| `pnpm run icons:update` | Re-download and sanitize official icons into `packages/plugin-dsh/src/ui/icons.json` |
| `pnpm run test:browser` | With `DSH_TEST_URL` or `DSH_TEST_LOG`, drive an isolated DSH Web instance with Playwright |
| `pnpm pack && pnpm run test:package` | Install the archive in a temporary project and check tool registration and cross-process history reads |
| `pnpm run test:core-package` | Install the Core archive outside the workspace and run the standalone ACP example and tests |

The pnpm/Turborepo workspace keeps the root as the plugin distribution entry point. Root `src/` and `tests/` are reference copies. Change the workspace packages instead:

- [packages/core](../packages/core/README.md): standalone ACP client library with memory and SQLite journals. Currently available as a workspace package or local archive only. The plugin doesn't require a separate SDK install.
- [packages/plugin-dsh](../packages/plugin-dsh): host, ACP processes, UI and plugin tests.
- [examples/standalone](../examples/standalone): three independent mock ACP processes. After building, run `pnpm --filter @acp-switch/standalone test`.

React and the UI primitives are provided by the running DSH, not installed here. Rebuild after any host or client change. For Desktop development keep the local plugin link and `node_modules`; Web development can use `dsh plugin --profile web add ./`. When adding an RPC method, update the matching input schema in [contracts.ts](../packages/plugin-dsh/src/shared/contracts.ts) and the result type.

</details>

## Contributing

Report bugs in the [issue tracker](https://github.com/NateYip/dsh-acp-switch/issues). Include the DSH version, agent and steps to reproduce. Remove credentials and sensitive logs before posting. See [CONTRIBUTING.md](../CONTRIBUTING.md) (Chinese) for Gitflow and release policy.

Before opening a PR, run `pnpm run typecheck`, `pnpm test` and `pnpm run build`. Keep the [npm overview](../README.md), this guide and the [Chinese guide](../README_zh-CN.md) in sync.

## License

The plugin source is licensed under the [MIT License](../LICENSE).

Interactive login uses the bundled [xterm.js](https://github.com/xtermjs/xterm.js) under the [MIT license](../docs/xterm-LICENSE.txt).

The bundled registry snapshot and official icons derive from the [ACP Registry](https://github.com/agentclientprotocol/registry) and follow [Apache-2.0](../docs/Apache-2.0.txt).
