# DSH ACP Switch

English | [简体中文](../README.zh-CN.md)

Use local [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) agents inside the native DeepSeek Harness conversation. One agent menu at the lower left of the composer switches between **DSH native** and any ACP v1 stdio agent; messages, drafts, attachments, the stop button and the session list stay in DSH.

**Requirements:** DeepSeek Harness `^0.3.0-rc.4` or `0.4.0-alpha.1`, an ACP v1 stdio agent on your machine, and Node.js `>= 22.15` when building the plugin from source.

## Features

- The interface follows DSH's language setting. It supports English and Simplified Chinese, with English fallback for other built-in languages. Agent messages, model names and command descriptions stay in their original language.
- Switch agents from one menu; official [ACP Registry](https://agentclientprotocol.com/get-started/registry) snapshot (45 entries) with official icons and a default fallback for manual agents.
- Slash commands advertised by the current ACP session (`/acp:review src`), plus model and reasoning-effort selection through the composer's model button.
- File, image, audio and link references (`@./`, `@src/main.ts#L5-L20`), read-only session replay, and per-workspace ACP sessions.
- Keychain and interactive terminal login, DSH approval cards, file previews, diffs and terminal output.
- ACP session renaming, live notices, multiple checklist and Markdown plans, compaction summaries and subagent interactions.
- Local HTTP gateway is off by default. Data stays under `DSH_HOME/acp-switch`.

## Install

| Method | How |
| --- | --- |
| [Prebuilt GitHub Release (recommended)](https://github.com/NateYip/dsh-acp-switch/releases/latest) | Copy the install command from the release notes, or download `dsh-acp-switch-<version>.tgz` (not **Source code**) and run `dsh plugin --profile web add "/absolute/path/to/package.tgz"`. No compilation required; installation still downloads dependencies. |
| [Public npm registry](https://www.npmjs.com/package/dsh-acp-switch) (once published) | `dsh plugin --profile <profile> add dsh-acp-switch`, or **Plugins → Add plugin** and enter the package name. The package published with pnpm includes prebuilt modules. |
| Local checkout | `dsh plugin --profile web add ./`, or **Plugins → Add plugin** and choose the directory |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>` (pnpm 11 needs build-script approval, then `prepare` builds `dist/`) |
| Plugin market | Add `https://nateyip.github.io/dsh-acp-switch/index.json` under **Discover → Add index source**; the index is generated from [docs/index.json](../docs/index.json) |

After installing a new bundle, reload the plugin or restart DSH; after rebuilding a linked checkout, refresh the Web page (there is no automatic dev watcher for this package).

## Quick start

1. Click the agent button at the lower left of the composer (it shows **DSH native**) and choose **Add agent**.
2. Pick an entry under **Found locally** or **ACP Registry**, then **Review settings** to check the command, arguments and source. Choose **Add only** or **Add and use**.
3. `npx`/`uvx` entries may download third-party code on first use; binary-only entries need installing from their homepage and then **Scan again**. Only run programs you trust.
4. Shortcuts: type `/acp CodeBuddy` in the composer to search the catalog, or ask the native agent in a DSH session (for example, “Help me add Codex”) to get a review card above the composer. **Add manually** accepts one command line such as `codebuddy --acp`.
5. With an agent selected, type `/` for its slash commands, use the model button to change model/effort, and `@./` for ACP attachments. **Agent settings** handles connection status, sign-in, reconnect/force reset and workspace sessions.
6. Switch back to **DSH native** at any time; the previous model and the native history are restored.

Command detection only checks for known executable names in `PATH`, Homebrew, NVM, Volta, Bun and common user `bin` directories. It never runs a candidate: the process starts and the ACP handshake happens only when you use or test the agent.

## Usage notes

- **Plugin settings:** Go to **Plugins → Installed plugins → ACP agent switch**, or choose **Plugin settings** from the composer menu. Add and edit agents, manage keychain variables and set preferences without opening a session. Saving a default agent puts it first among ACP choices and preselects it for management; it never launches an agent or redirects a conversation. File following can be overridden per session. Hiding subagent activity does not hide approval requests.
- **Commands:** `/` at the start of the composer shows the **Agent name · Agent commands** group; `/acp:` filters Agent commands. A command is sent only when you press send. The group disappears when disconnected or when the agent advertises no commands.
- **Models:** the model button follows the ACP session's configuration options. Effort follows the agent's new config; switching back to native restores the model DSH had before. DSH global defaults are unchanged.
- **Handoff:** each DSH session + agent + working directory keeps its own ACP context. Native → ACP and ACP → ACP send missed visible text and tool status via `session/prompt` without fixed count or length cuts. ACP activity linked by input ID includes intermediate text, plans and change metadata. Switching back to native uses DSH's existing messages. Explicit new sessions and first-time manual loads/resumes exclude earlier DSH history. Private reasoning, raw tool arguments, binary attachments and data no longer visible after deletion or compaction are not transferred.
- **History tools:** with context sync on, new ACP connections receive a read-only `acp-history` MCP server. Use `acp_history_list`, `acp_history_search` and `acp_history_read` for paged access. The main DSH agent can use the same native tools after switching back. Disabling sync blocks further reads, not information already sent. Reconnect if you first connected with sync off.
- **Tool details (on by default):** with context sync on, agents can read earlier visible tool results, terminal logs and diffs. These may contain sensitive data. Without a working history tool, missed details are sent inline in full and oversized prompts may be rejected. Before switching to an untrusted agent, turn off **Share tool output, terminal logs and file diffs** in **Plugin settings → Preferences**. Explicit opt-outs are preserved.
- **History diagnostics:** `detailsEnabled: false` means sharing is off, not that output was never recorded. When enabled, read `field: "detail"` on a record with `hasDetail: true`. Look for the final update of the same tool call. `NO_DETAIL` means this record has no readable details; `HISTORY_INACTIVE` means the current turn has no active grant.
- **Sessions and files:** text attachments are capped at 256 KB, images/binaries at 10 MB each, audio at 25 MB, 40 MB per turn. Local session titles open a read-only replay; **Load** requests remote replay and **Resume** only resumes context. No old messages are written back into DSH history.
- **Multi-root workspaces:** ACP uses the session's local working directory. Reordering workspace roots does not move a session or automatically grant access to the other roots.
- **Idle release:** Each agent and working directory has an independent 15-minute idle timeout. Set it to 1–1440 minutes in **Plugin settings → Preferences**, or 0 to disable. Running tasks, approvals, sign-ins and active subtasks prevent release. The next message attempts to restore the same session. Agents with live sessions but no resume or load support stay running.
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
| `pnpm run build` | Typecheck, then produce host ESM `dist/index.js` and client module `dist/client.js` |
| `pnpm run registry:update` | Regenerate the trimmed registry snapshot from the [official registry](https://github.com/agentclientprotocol/registry) |
| `pnpm run icons:update` | Re-download and sanitize official icons into `packages/plugin-dsh/src/ui/icons.json` |
| `pnpm run test:browser` | With `DSH_TEST_URL` or `DSH_TEST_LOG`, drive an isolated DSH Web instance with Playwright |
| `pnpm pack` | Rebuild and produce the distributable tarball |

The pnpm/Turborepo workspace keeps the root as the plugin distribution entry point. Root `src/` and `tests/` are reference copies. Change the workspace packages instead:

- [packages/core](../packages/core): standalone ACP handoff library with memory and SQLite journals, no DSH dependency.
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
