# DSH ACP Switch

English | [简体中文](README.zh-CN.md)

Use local [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) agents inside the native DeepSeek Harness conversation. One agent menu at the lower left of the composer switches between **DSH 原生** (native) and any ACP v1 stdio agent; messages, drafts, attachments, the stop button and the session list stay in DSH.

**Requirements:** DeepSeek Harness `>= 0.3.0-rc.4`, an ACP v1 stdio agent on your machine, and Node.js `>= 22.15` only when building from source.

## Features

- Switch agents from one menu; official [ACP Registry](https://agentclientprotocol.com/get-started/registry) snapshot (45 entries) with official icons and a default fallback for manual agents.
- Slash commands advertised by the current ACP session (`/acp:review src`), plus model and reasoning-effort selection through the composer's model button.
- File, image, audio and link references (`@./`, `@src/main.ts#L5-L20`), read-only session replay, and per-workspace ACP sessions.
- Keychain-backed login, per-operation approval for local files and terminals, form/permission interactions, streaming tool activity.
- Local HTTP gateway is off by default. Data stays under `DSH_HOME/acp-switch`.

## Install

| Method | How |
| --- | --- |
| npm (once published) | `dsh plugin --profile <profile> add dsh-acp-switch`, or **Plugins → Add plugin** and enter the package name |
| Local checkout | `dsh plugin --profile web add ./`, or **Plugins → Add plugin** and choose the directory |
| Git | `git+https://github.com/NateYip/dsh-acp-switch.git#<commit>` (pnpm 11 needs build-script approval, then `prepare` builds `dist/`) |
| Plugin market | Add `https://nateyip.github.io/dsh-acp-switch/index.json` under **Discover → Add index source**; the index is generated from [docs/index.json](docs/index.json) |

After installing a new bundle, reload the plugin or restart DSH; after rebuilding a linked checkout, refresh the Web page (there is no automatic dev watcher for this package).

## Quick start

1. Click the agent button at the lower left of the composer (it shows **DSH 原生**) and choose **添加 Agent**.
2. Pick an entry under **本机已找到** (found locally) or **ACP Registry**, then **查看配置** to check the command, arguments and source. Choose **仅添加** (add only) or **添加并使用** (add and use).
3. `npx`/`uvx` entries may download third-party code on first use; binary-only entries need installing from their homepage and then **重新检测**. Only run programs you trust.
4. Shortcuts: type `/acp CodeBuddy` in the composer to search the catalog, or ask the native agent in a DSH session (for example, “帮我添加 Codex”) to get a review card above the composer. **手动添加** accepts one command line such as `codebuddy --acp`.
5. With an agent selected, type `/` for its slash commands, use the model button to change model/effort, and `@./` for ACP attachments. **管理 Agent** covers login, keychain, sessions, advanced options and the local gateway.
6. Switch back to **DSH 原生** at any time; the previous model and the native history are restored.

Command detection only checks for known executable names in `PATH`, Homebrew, NVM, Volta, Bun and common user `bin` directories. It never runs a candidate: the process starts and the ACP handshake happens only when you use or test the agent.

## Usage notes

- **Commands:** `/` at the start of the composer shows the **当前 Agent 名称 · Agent 指令** group; `/acp:` filters Agent commands. A command is sent only when you press send. The group disappears when disconnected or when the agent advertises no commands.
- **Models:** the model button follows the ACP session's configuration options. Effort follows the agent's new config; switching back to native restores the model DSH had before. DSH global defaults are unchanged.
- **Sessions and files:** each DSH session + agent + working directory keeps its own ACP context. Text is capped at 256 KB, images/binaries at 10 MB each, audio at 25 MB, 40 MB per turn. Local session titles open a read-only replay; **加载** requests remote replay and **恢复** only resumes context. No old messages are written back into DSH history.
- **Data and gateway:** configuration lives in `agents.json`, credentials in the system keychain, sessions/events/replay in SQLite under `DSH_HOME/acp-switch` (`~/.dsh/acp-switch` by default). The gateway listens on `127.0.0.1:39100` only for the current run when enabled in **管理 Agent → 连接详情**; see [10-local-agent-gateway.md](docs/ACP/10-local-agent-gateway.md).
- **Security:** agents run as your system user and their own tools may bypass DSH permission settings. Local file and terminal operations are off by default and approved one by one. Never put credentials into a conversation, launch arguments or JSON; use the keychain instead.

## Documentation

- [ACP protocol implementation notes (Chinese)](docs/ACP/01-initialization.md) — initialization, auth, sessions, turns, content, tools, interactions and the gateway, checked against the ACP v1 spec.
- [RPC contract](src/shared/contracts.ts), [Host interface](src/host/dsh.ts), [Client types](src/ui/types.ts), [Host/Client boundary](src/host/bridge.ts).
- [Plugin market index](docs/index.json) and [bundle icon](docs/icons/dsh-acp-switch.svg).

## Development

Requires Node.js `22.19.0` ([.nvmrc](.nvmrc)). From the repository root:

```sh
nvm use
npm ci
npm run build
```

| Command | Purpose |
| --- | --- |
| `npm run typecheck` | Strict TypeScript check of sources, scripts and tests |
| `npm test` | Local mock agent and temporary-directory tests; gateway cases bind a temporary loopback port |
| `npm run build` | Typecheck, then produce host ESM `dist/index.js` and client module `dist/client.js` |
| `npm run registry:update` | Regenerate the trimmed registry snapshot from the [official registry](https://github.com/agentclientprotocol/registry) |
| `npm run icons:update` | Re-download and sanitize official icons into `src/ui/icons.json` |
| `npm run test:browser` | With `DSH_TEST_URL` or `DSH_TEST_LOG`, drive an isolated DSH Web instance with Playwright |
| `npm pack` | Rebuild and produce the distributable tarball |

```text
src/shared          RPC types, Zod validation, events, model mapping
src/host            DSH plugin registration, owner checks, session binding, streaming
src/core            Agent and session management, turn mutex/cancel, forms and approvals
src/infrastructure  ACP SDK, subprocesses, SQLite, keychain, discovery, HTTP gateway
src/ui              React components, state sync, input and model-directory adapters
```

React and the UI primitives are provided by the running DSH, not installed here. Rebuild after any host or client change. For Desktop development keep the local plugin link and `node_modules`; Web development can use `dsh plugin --profile web add ./`. When adding an RPC method, update the matching input schema in [contracts.ts](src/shared/contracts.ts) and the result type.

## Contributing

Issues and pull requests are welcome at [NateYip/dsh-acp-switch](https://github.com/NateYip/dsh-acp-switch). Before opening a PR:

1. Run `npm run typecheck`, `npm test` and `npm run build`.
2. Keep [README.md](README.md) and [README.zh-CN.md](README.zh-CN.md) in sync when changing install, usage or development steps.
3. Regenerate [src/registry.json](src/registry.json) and [src/ui/icons.json](src/ui/icons.json) with their scripts and review the diff before release; official icons are bundled as sanitized inline SVG because the DSH Web CSP blocks remote images.
4. Update [locale/en.json](locale/en.json), [locale/zh.json](locale/zh.json) and [docs/index.json](docs/index.json) when display metadata or the version changes, then verify with `npm pack --dry-run`.
5. Never commit credentials, tokens or personal paths; keep owner-only checks and the approval flow intact.

## License

The bundled registry snapshot and official icons derive from the [ACP Registry](https://github.com/agentclientprotocol/registry) and follow [Apache-2.0](docs/Apache-2.0.txt). The plugin source has no declared license yet — add a `LICENSE` file before treating it as reusable open source.
