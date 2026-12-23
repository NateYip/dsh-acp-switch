> [ACP v1 index](README.md) · [Original page](https://agentclientprotocol.com/protocol/v1/content) · Links adapted for local reading.

# Content

> Understanding content blocks in the Agent Client Protocol

A content block is one piece of user-facing content: text, an image, audio, a link to a resource, or an embedded resource.

Content blocks appear in:

* User prompts sent via [`session/prompt`](06-prompt-turn.md#1-user-message)
* Language model output streamed through [`session/update`](06-prompt-turn.md#3-agent-reports-output) notifications
* Progress updates and results from [tool calls](08-tool-call.md)

## Content types

Content from the Agent is untrusted. See [Rendering Agent Content](22-security.md#rendering-agent-content) and [URIs and Remote Resources](22-security.md#uris-and-remote-resources).

ACP's `ContentBlock` is compatible with, and a superset of, the [Model Context Protocol (MCP) 2025-06-18 `ContentBlock`](https://modelcontextprotocol.io/specification/2025-06-18/schema#contentblock), so Agents can forward content from MCP tool outputs unchanged. ACP adds an optional `uri` on image content.

### Text content

Text may be plain text or Markdown. Clients **SHOULD** render it as Markdown. See [Rendering Agent Content](22-security.md#rendering-agent-content) for raw HTML.

```json theme={null}
{
  "type": "text",
  "text": "What's the weather like today?"
}
```

All Agents **MUST** support text content blocks when included in prompts.

**text** `string` *required*

The text content to display

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).

### Image content&#x20;

Images can be included for visual context or analysis.

```json theme={null}
{
  "type": "image",
  "mimeType": "image/png",
  "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB..."
}
```

&#x20;Requires the `image` [prompt
capability](01-initialization.md#prompt-capabilities) when included in
prompts.

**data** `string` *required*

Base64-encoded image data

**mimeType** `string` *required*

The MIME type of the image (e.g., "image/png", "image/jpeg")

**uri** `string`

Optional URI reference for the image source

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).

### Audio content&#x20;

Audio data for transcription or analysis.

```json theme={null}
{
  "type": "audio",
  "mimeType": "audio/wav",
  "data": "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAAB..."
}
```

&#x20;Requires the `audio` [prompt
capability](01-initialization.md#prompt-capabilities) when included in
prompts.

**data** `string` *required*

Base64-encoded audio data

**mimeType** `string` *required*

The MIME type of the audio (e.g., "audio/wav", "audio/mp3")

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).

### Embedded resource&#x20;

Complete resource contents embedded directly in the message.

```json theme={null}
{
  "type": "resource",
  "resource": {
    "uri": "file:///home/user/script.py",
    "mimeType": "text/x-python",
    "text": "def hello():\n    print('Hello, world!')"
  }
}
```

This is the preferred way to include context in prompts, such as when using @-mentions to reference files or other resources.

By embedding the content directly in the request, Clients can include context from sources that the Agent may not have direct access to.

&#x20;Requires the `embeddedContext` [prompt
capability](01-initialization.md#prompt-capabilities) when included in
prompts.

**resource** `EmbeddedResourceResource` *required*

The embedded resource contents, which can be either:

**Text Resource**

**uri** `string` *required*

The URI identifying the resource

**text** `string` *required*

The text content of the resource

**mimeType** `string`

Optional MIME type of the text content

**Blob Resource**

**uri** `string` *required*

The URI identifying the resource

**blob** `string` *required*

Base64-encoded binary data

**mimeType** `string`

Optional MIME type of the blob

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).

### Resource link

References to resources that the Agent can access.

All Agents **MUST** support resource links when included in prompts.

```json theme={null}
{
  "type": "resource_link",
  "uri": "file:///home/user/document.pdf",
  "name": "document.pdf",
  "mimeType": "application/pdf",
  "size": 1024000
}
```

**uri** `string` *required*

The URI of the resource

**name** `string` *required*

A human-readable name for the resource

**mimeType** `string`

The MIME type of the resource

**title** `string`

Optional display title for the resource

**description** `string`

Optional description of the resource contents

**size** `integer`

Optional size of the resource in bytes

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).

---

> **Local note** — The following section describes Eko and is separate from the ACP specification.

## Eko Implementation

Eko supports all ACP content block kinds across prompt input, session replay, agent output, and tool result rendering.

| Content block   | Prompt input                                  | Agent/tool output              | Capability behavior                                             |
| --------------- | --------------------------------------------- | ------------------------------ | --------------------------------------------------------------- |
| `text`          | Supported                                     | Rendered as Markdown           | Baseline support                                                |
| `image`         | Supported through image picker                | Rendered as image preview      | Requires Agent `promptCapabilities.image` for prompts           |
| `audio`         | Supported through audio file picker           | Rendered with audio controls   | Requires Agent `promptCapabilities.audio` for prompts           |
| `resource`      | Text file mentions and binary resource picker | Rendered as code/file cards    | Requires Agent `promptCapabilities.embeddedContext` for prompts |
| `resource_link` | Used when embedded context is unavailable     | Rendered as resource link card | Baseline support                                                |

Prompt attachments are size-limited before they are encoded into requests:

- Text context: 256 KB
- Images: 10 MB
- Audio: 25 MB
- Binary resources: 10 MB

When an Agent does not support `embeddedContext`, Eko sends file/resource attachments as `resource_link` instead of embedding the payload. Image and audio prompts are rejected when the Agent does not declare the corresponding prompt capability.

Prompt editor behavior:

- `@` path completion behaves like a shell path prompt. Relative paths start from the current conversation working directory, `../` can browse parent directories, and absolute paths are supported. Completion only lists file metadata; content is read after the user selects a file or sends the prompt.
- Prompt text and attachment references are converted in editor order. Text before, between, and after references becomes separate `text` blocks, so the ACP prompt preserves the user's intended flow instead of sending a single text body followed by all attachments.
- Unsent drafts are persisted per conversation as Markdown plus attachment metadata. Large Base64 payloads for images, audio, and binary resources are not stored; local files are read again when the prompt is sent.
