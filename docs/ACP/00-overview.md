> [ACP v1 index](README.md) · [Original page](https://agentclientprotocol.com/protocol/v1/overview) · Links adapted for local reading.

# Overview

> How the Agent Client Protocol works

The Agent Client Protocol allows [Agents](#agent) and [Clients](#client) to communicate by exposing methods that each side can call and sending notifications to inform each other of events.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **NOT RECOMMENDED**, **MAY**, and **OPTIONAL** in the protocol pages and schema descriptions are to be interpreted as described in [RFC 2119](https://datatracker.ietf.org/doc/html/rfc2119) and [RFC 8174](https://datatracker.ietf.org/doc/html/rfc8174) when, and only when, they appear in all capitals, as shown here.

## Communication Model

The protocol follows the [JSON-RPC 2.0](https://www.jsonrpc.org/specification) specification with two types of messages:

* Methods are request-response pairs that expect a result or error.
* Notifications are one-way messages that don't expect a response.

## Message flow

A typical flow follows this pattern:

**1. Initialization Phase**

* Client → Agent: `initialize` to establish connection
* Client: completes an advertised authentication flow if required. For example,
  `authenticate` for an Agent-handled method or launch and reconnect for a
  terminal method

**2. Session Setup - either:**

* Client → Agent: `session/new` to create a new session
* Client → Agent: `session/load` to resume an existing session if supported

**3. Prompt Turn**

* Client → Agent: `session/prompt` to send user message
* Agent → Client: `session/update` notifications for progress updates and user-facing notices
* Agent → Client: File operations or permission requests as needed
* Client → Agent: `session/cancel` to interrupt processing if needed
* Turn ends and the Agent sends the `session/prompt` response with a stop reason

## Agent

Agents are programs that use generative AI to autonomously modify code. They typically run as subprocesses of the Client.

### Baseline methods

**initialize**

[Negotiate versions and exchange capabilities](01-initialization.md).

**authenticate**

Authenticate with the Agent (if required).

**session/new**

[Create a new conversation
session](03-session-setup.md#creating-a-session).

**session/prompt**

[Send user prompts](06-prompt-turn.md#1-user-message) to the Agent.

### Optional methods

**session/load**

[Load an existing session](03-session-setup.md#loading-sessions)
(requires `loadSession` capability).

**session/list**

[List known sessions](04-session-list.md) (requires
`agentCapabilities.sessionCapabilities.list` capability).

**session/resume**

[Resume an existing session without replaying
history](03-session-setup.md#resuming-sessions) (requires
`agentCapabilities.sessionCapabilities.resume` capability).

**session/close**

[Close an active session](03-session-setup.md#closing-active-sessions)
(requires `agentCapabilities.sessionCapabilities.close` capability).

**session/delete**

[Delete a session](05-session-delete.md) (requires
`agentCapabilities.sessionCapabilities.delete` capability).

**logout**

[End the current authenticated state](02-authentication.md#logging-out)
(requires `agentCapabilities.auth.logout` capability).

**auth/status**

[Query the Agent's authentication
status](02-authentication.md#authentication-status) (requires
`agentCapabilities.auth.status` capability).

**session/set\_mode**

[Switch between agent operating
modes](15-session-modes.md#setting-the-current-mode).

**session/set\_config\_option**

[Change a session configuration
option](14-session-config-options.md#from-the-client).

**session/options**

[Get the config options a session would start
with](14-session-config-options.md#options-before-a-session-exists)
(requires `agentCapabilities.sessionCapabilities.options` capability).

**session/set\_title**

[Set the title of a session](10-session-titles.md) (requires
`agentCapabilities.sessionCapabilities.title` capability).

### Notifications

**session/cancel**

[Cancel ongoing operations](06-prompt-turn.md#cancellation) (no
response expected).

## Client

Clients provide the interface between users and agents. They are typically code editors (IDEs, text editors) but can also be other UIs for interacting with agents. Clients manage the environment, handle user interactions, and control access to resources.

### Baseline methods

**session/request\_permission**

[Request user authorization](08-tool-call.md#requesting-permission)
for tool calls.

### Optional methods

**fs/read\_text\_file**

[Read file contents](12-file-system.md#reading-files) (requires
`fs.readTextFile` capability).

**fs/write\_text\_file**

[Write file contents](12-file-system.md#writing-files) (requires
`fs.writeTextFile` capability).

**terminal/create**

[Create a new terminal](13-terminals.md) (requires `terminal`
capability).

**terminal/output**

Get terminal output and exit status (requires `terminal` capability).

**terminal/release**

Release a terminal (requires `terminal` capability).

**terminal/wait\_for\_exit**

Wait for terminal command to exit (requires `terminal` capability).

**terminal/kill**

Kill terminal command without releasing (requires `terminal` capability).

**elicitation/create**

[Request structured information from the user](09-elicitation.md)
(requires the matching `elicitation` mode capability).

### Notifications

**elicitation/complete**

[Report completion of an out-of-band URL
interaction](09-elicitation.md#url-completion) (no response expected).

**auth/status\_update**

[Report a change to the Agent's authentication
status](02-authentication.md#status-updates) (no response expected).

**session/update**

[Send session updates](06-prompt-turn.md#3-agent-reports-output) to
inform the Client of changes (no response expected). This includes:

* [Message chunks](07-content.md) (agent, user, thought)
* [Tool calls and updates](08-tool-call.md)
* [Plans](11-agent-plan.md)
* [Available commands updates](16-slash-commands.md#advertising-commands)
* [Mode changes](15-session-modes.md#from-the-agent)
* [Config option updates](14-session-config-options.md#from-the-agent)
* [Session info updates](04-session-list.md#updating-session-metadata)
* [Session usage updates](06-prompt-turn.md#session-usage-updates)
* [User-facing notices](06-prompt-turn.md#session-notices)
* [Context compactions](06-prompt-turn.md#session-compaction)
* [Subagent sessions](17-subagents.md)

## Argument requirements

* All file paths in the protocol **MUST** be absolute.
* Line numbers are 1-based

## Error handling

All methods follow standard JSON-RPC 2.0 [error handling](https://www.jsonrpc.org/specification#error_object):

* Successful responses include a `result` field
* Errors include an `error` object with `code` and `message`
* Notifications never receive responses (success or error)

See [Errors](20-error.md) for the error codes ACP uses and when to use them.

## Conventions

Unless explicitly defined otherwise in the schema, ACP-defined JSON object property keys use `camelCase`. String values carried by discriminator fields use `snake_case`. The JSON-RPC envelope fields (`jsonrpc`, `id`, `method`, `params`, `result`, and `error`) follow the JSON-RPC 2.0 specification.

## Extensibility

Implementations can extend the protocol without breaking compatibility:

* Add custom data using `_meta` fields
* Create custom methods by prefixing their name with underscore (`_`)
* Advertise custom capabilities during initialization

See [Extensibility](21-extensibility.md) for details.

## Next steps

* [Security Considerations](22-security.md) covers the trust model. Read it before shipping an Agent or Client.
* [Initialization](01-initialization.md) covers version and capability negotiation.
* [Session Setup](03-session-setup.md) covers creating and loading sessions.
* [Prompt Turn](06-prompt-turn.md) covers the prompt turn lifecycle.
* [Extensibility](21-extensibility.md) covers custom data, methods, and capabilities.
* The [Test Compatibility Kit](https://agentclientprotocol.com/libraries/testing.md) checks an Agent implementation against the protocol.
