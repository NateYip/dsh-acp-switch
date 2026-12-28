# DSH ACP Switch

English · [简体中文](../README.zh-CN.md) · [Releases](https://github.com/NateYip/dsh-acp-switch/releases/latest) · [Handoff SDK](../packages/core/README.md)

**Switch agents without starting a new DeepSeek Harness chat.** Ask Cursor to run the tests, switch to CodeBuddy to diagnose a failure, then return to Cursor to review the fix. No copying the conversation or configuring one agent as a subagent of another.

The plugin connects to local [ACP v1 stdio](https://agentclientprotocol.com/) agents. DSH keeps your drafts, attachments, stop button and session list. Each agent keeps its own sign-in, models, skills and MCP configuration.

## Install

Requires DSH `^0.3.0-rc.4` or `^0.4.0-alpha.1` and a local ACP agent. Building from source requires Node.js `>=22.15`.

**Desktop:** enter [`dsh-acp-switch`](https://www.npmjs.com/package/dsh-acp-switch) under **Plugins → Add plugin**. **Web:** run:

```sh
dsh plugin --profile web add dsh-acp-switch
```

Reload the plugin or restart DSH. If npm is unavailable, use the prebuilt archive from the [latest GitHub Release](https://github.com/NateYip/dsh-acp-switch/releases/latest).

<details>
<summary>Other options: prebuilt archive, plugin index, local development and Git</summary>

| Method | How |
| --- | --- |
| Prebuilt archive | Download the Release asset `dsh-acp-switch-<version>.tgz` (not **Source code**) and run `dsh plugin --profile web add "/absolute/path/to/package.tgz"`. Installation still downloads dependencies. |
| Local checkout | Build as described below, then run `dsh plugin --profile web add ./` or choose the repository root under **Plugins → Add plugin**. |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>`. Source installs run `prepare` and need a working Node.js `>=22.15`; the DSH Desktop plugin-install environment may not be able to build. Use npm or the prebuilt archive if the build fails. |
| Plugin market | Add `https://nateyip.github.io/dsh-acp-switch/index.json` under **Discover → Add index source**; the index is generated from [docs/index.json](../docs/index.json) |

</details>

> **Review sharing before switching.** Context sync and tool details are on by default. Logs and diffs may contain sensitive data. Without a working history tool, authorized details from missed turns are sent inline in full. You can turn either setting off under **Plugin settings → Preferences**. This cannot recall data already sent.

## Try a handoff

Choose **DSH native → Add agent** at the lower left of the composer. Select two trusted local agents or entries from the [ACP Registry](https://agentclientprotocol.com/get-started/registry). Review their launch commands and sign in. Stay in **one chat and working directory**, wait for each turn to finish, then switch agents without choosing **New session**.

| Agent | Try sending | What to expect |
| --- | --- | --- |
| Cursor | “Run the tests once. Just tell me if they pass.” | The reply stays in DSH. The plugin records tool activity reported by the agent. |
| CodeBuddy | “Don't rerun anything. Check the previous tool output and explain the failure.” | Missed text and tool status arrive automatically. Recorded details can reveal the original error. |
| Cursor | “Propose a fix based on that diagnosis.” | If the original session is available, only the intervening work is added. |
| DSH native | “Summarize both agents’ findings.” | DSH restores the previous model and uses its own chat history and native history tools. |

Support depends on each agent's ACP implementation. The plugin never reruns tools to reconstruct history.

<details>
<summary>Agent setup, sign-in and manual commands</summary>

1. Click the agent button at the lower left of the composer (it shows **DSH native**) and choose **Add agent**.
2. Pick an entry under **Found locally** or **ACP Registry**, then **Review settings** to check the command, arguments and source. Choose **Add only** or **Add and use**.
3. `npx`/`uvx` entries may download third-party code on first use; binary-only entries need installing from their homepage and then **Scan again**. Only run programs you trust.
4. Shortcuts: type `/acp CodeBuddy` in the composer to search the catalog, or ask the native agent in a DSH session (for example, “Help me add Codex”) to get a review card above the composer. **Add manually** accepts one command line such as `codebuddy --acp`.
5. With an agent selected, type `/` for its slash commands, use the model button to change model/effort, and `@./` for ACP attachments. **Agent settings** handles connection status, sign-in, reconnect/force reset and workspace sessions.
6. Switch back to **DSH native** at any time; the previous model and the native history are restored.

Command detection only checks for known executable names in `PATH`, Homebrew, NVM, Volta, Bun and common user `bin` directories. It never runs a candidate: the process starts and the ACP handshake happens only when you use or test the agent.

</details>

## How context travels

The next `session/prompt` includes visible text and tool status the target hasn't seen, without fixed message or character limits. ACP activity linked to an input ID can also include intermediate text, plans and file change summaries. The receiving agent may still reject an oversized prompt.

With sync on, new ACP connections receive a read-only `acp-history` MCP server. During an authorized turn, the agent can query the visible, permitted history of this session, not just the latest changes.

| Tool | How to use it |
| --- | --- |
| `acp_history_list` | Find a record with `hasDetail: true`. One tool call can have several status updates. |
| `acp_history_search` | Search for literal text such as `BUILD_FAILED`. Keep `revision` and pass `next` as `after` for another page. |
| `acp_history_read` | Read by `id`. Use `field: "text"` for text or status, `field: "detail"` for details. Pass `next` as `offset` to continue. |

### Why do I only see `completed`?

- `detailsEnabled: false` means sharing is off, not that output was never recorded. Check **Plugin settings → Preferences → Share tool output, terminal logs and file diffs**. Explicit opt-outs are preserved.
- `NO_DETAIL` means this record has no readable details. Check other updates for the same call. Output the source never reported can't be recovered.
- `HISTORY_INACTIVE` means the current turn has no active grant. Send a new message in this session. If sync was off at connection time, enable it and reconnect.

Explicit new sessions and first-time manual loads or resumes exclude prior DSH history. Handoffs omit private reasoning, raw tool arguments and binary attachments. They can't recover unrecorded content or history removed by deletion or compaction.

## Everyday use

- **Plugin settings:** Go to **Plugins → Installed plugins → ACP agent switch**, or choose **Plugin settings** from the composer menu. Add and edit agents, manage keychain variables and set preferences without opening a session. Saving a default agent puts it first among ACP choices and preselects it for management; it never launches an agent or redirects a conversation. File following can be overridden per session. Hiding subagent activity does not hide approval requests.
- **Commands:** `/` at the start of the composer shows the **Agent name · Agent commands** group; `/acp:` filters Agent commands. A command is sent only when you press send. The group disappears when disconnected or when the agent advertises no commands.
- **Models:** the model button follows the ACP session's configuration options. Effort follows the agent's new config; switching back to native restores the model DSH had before. DSH global defaults are unchanged.
- **Attachments and language:** use `@./` and `@src/main.ts#L5-L20` for files, images, audio and links. The UI follows DSH's language with Simplified Chinese and English support and an English fallback. Agent content stays in its original language.
- **Sessions and files:** text attachments are capped at 256 KB, images/binaries at 10 MB each, audio at 25 MB, 40 MB per turn. Local session titles open a read-only replay; **Load** requests remote replay and **Resume** only resumes context. No old messages are written back into DSH history.
- **Multi-root workspaces:** ACP uses the session's local working directory. Reordering workspace roots does not move a session or automatically grant access to the other roots.
- **Idle release:** Each agent and working directory has an independent 15-minute idle timeout. Set it to 1–1440 minutes in **Plugin settings → Preferences**, or 0 to disable. Running tasks, approvals, sign-ins and active subtasks prevent release. The next message attempts to restore the same session. Agents with live sessions but no resume or load support stay running.

### Data and permissions

- The plugin stores configuration in `agents.json` and sessions, events and replay data in SQLite under `DSH_HOME/acp-switch` (default `~/.dsh/acp-switch`). Credentials use the system keychain.
- **Optional keychain:** Agents that do not need keychain variables work without `@napi-rs/keyring`. If the binding or system keychain is unavailable, agents that need stored credentials fail to start with an error. The plugin never substitutes plain-text settings or same-name environment variables.
- The optional [local HTTP gateway](../docs/local-agent-gateway.md) runs only when enabled in **Plugin settings** for this run. It listens on `127.0.0.1` (default port `39100`). Save a port change before restarting the gateway. Environment-managed gateways are read-only here.
- **Security:** agents run as your system user and their own tools may bypass DSH permission settings. Local file and terminal operations are off by default and approved one by one. Never put credentials into a conversation, launch arguments or JSON; use the keychain instead.

## ACP v1 sessions and tasks

- Text and reasoning stream through DSH as the agent produces them. Tool and subagent activity arrives over SSE. Menus, approvals and the sign-in terminal fetch changes on notification. After a reconnect, the plugin catches up from local history. If DSH runs behind a reverse proxy, disable response buffering for `/api/acp-switch/stream`.
- In **Agent settings**, choose **Rename** beside a local or remote ACP session if the agent supports renaming. The saved title comes from the agent. Live notices appear only in the current session and can be dismissed. They stay out of history.
- Stopping a turn targets its session. If the agent fails to acknowledge cancellation, the plugin isolates that session and leaves other sessions running. If the session cannot be resumed, start a new one or reconnect once other tasks have finished.
- Expand tool calls to inspect file reads, diffs and terminal output. Standard allow and reject decisions use DSH approval cards. Custom choices retain all agent options. Local tools still require opt-in and approval per operation.
- Checklist and Markdown plans update or disappear by ID. Expand **Context compaction** to see the status, summary or error reported by the agent. The agent handles compaction and the plugin retains local history.
- Open **Subagents** above the composer for task states, messages and tool activity. You can answer child approval requests and forms. **Stop subtask** appears only when the agent grants cancellation on the current connection. Replaying history grants no control.
- If the agent and host support interactive login, open **Agent settings → Sign-in and keychain**. Review the program, arguments and additional environment variables before choosing **Open sign-in terminal**. Login uses a separate terminal even when local tools are off. Closing the panel cancels login. A successful exit reconnects the agent in this workspace. Terminal login input and output stay out of chat history.

## Documentation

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

## Contributing

Issues and pull requests are welcome at [NateYip/dsh-acp-switch](https://github.com/NateYip/dsh-acp-switch). The branch naming, Gitflow, merge permission and release policy is in [CONTRIBUTING.md](../CONTRIBUTING.md) (Chinese). Before opening a PR:

1. Run `pnpm run typecheck`, `pnpm test` and `pnpm run build`.
2. Keep [README.md](README.md) and [README.zh-CN.md](../README.zh-CN.md) in sync when changing install, usage or development steps.
3. Regenerate [src/registry.json](../packages/plugin-dsh/src/registry.json) and [src/ui/icons.json](../packages/plugin-dsh/src/ui/icons.json) with their scripts and review the diff before release; official icons are bundled as sanitized inline SVG because the DSH Web CSP blocks remote images.
4. Update [locale/en.json](../locale/en.json), [locale/zh.json](../locale/zh.json) and [docs/index.json](../docs/index.json) when display metadata or the version changes, then verify with `pnpm pack --dry-run`.
5. Never commit credentials, tokens or personal paths; keep owner-only checks and the approval flow intact.

## License

The plugin source is licensed under the [MIT License](../LICENSE).

Interactive login uses the bundled [xterm.js](https://github.com/xtermjs/xterm.js) under the [MIT license](../docs/xterm-LICENSE.txt).

The bundled registry snapshot and official icons derive from the [ACP Registry](https://github.com/agentclientprotocol/registry) and follow [Apache-2.0](../docs/Apache-2.0.txt).
