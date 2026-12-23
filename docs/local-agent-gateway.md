# 本地 HTTP 网关（DSH ACP Switch 可选扩展）

这组 HTTP 接口由插件提供，独立于 [ACP v1 协议](https://agentclientprotocol.com/protocol/v1/overview)。正常使用 ACP Agent 无需开启网关。

## 在 DSH 中启用

网关默认关闭。在 **插件 → 已安装插件 → ACP Agent 切换** 中打开 **本次启用本地网关**，然后点击 **复制令牌**。插件仅在本次运行期间监听 `127.0.0.1:39100`。可在通用偏好中指定端口（1024–65535），保存后下次启动网关生效。持有令牌的程序可以列出工作区并向已有会话发送任务。

下例用 `$TOKEN` 表示本次运行的令牌。`GET /health` 无需令牌。

```bash
curl http://127.0.0.1:39100/health
curl http://127.0.0.1:39100/v1/workspaces \
  -H "Authorization: Bearer $TOKEN"
```

## 查询

从 `/v1/workspaces` 返回的 `workspaces` 中选择一个绝对路径。插件使用该工作区最近活跃且已绑定 ACP 的 DSH 会话，查询和回答会出现在会话历史中。

```bash
curl http://127.0.0.1:39100/v1/query \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "workspacePath": "/absolute/path/to/project",
    "query": "这个项目的鉴权模块是怎么工作的？"
  }'
```

请求成功时，网关返回回答、会话 ID 和请求 ID。

```json
{
  "answer": "...",
  "conversationId": "...",
  "requestId": "..."
}
```

没有可用会话时返回 `404`，会话忙碌时返回 `409`，等待 300 秒超时后返回 `504`。

## 启动环境变量

插件沿用了原有的 `EKO_GATEWAY_*` 变量名。指定 `EKO_GATEWAY_ENABLED` 或提供非空的 `EKO_GATEWAY_TOKEN` 后，网关由启动环境管理，界面不再提供开关。

| 变量 | 行为 |
| --- | --- |
| `EKO_GATEWAY_ENABLED` | `false` 明确禁用，`true` 请求启动 |
| `EKO_GATEWAY_TOKEN` | 设置 Bearer 令牌。非空时自动启动，除非明确禁用 |
| `EKO_GATEWAY_HOST` | 默认 `127.0.0.1`。非回环地址必须配置令牌 |
| `EKO_GATEWAY_PORT` | 默认 `39100` |

仅设置 `EKO_GATEWAY_ENABLED=true` 而未设置令牌时，本机程序可直接提交任务。建议保留回环地址并使用令牌。
