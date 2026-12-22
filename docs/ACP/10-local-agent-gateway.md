# Local Agent Gateway

Eko Desktop 启动时会同时启动一个本地 HTTP 服务。它根据 `workspacePath` 找到该工作区最近活跃的 Eko conversation，并复用 conversation 已选择的 Agent 和 ACP session。

## 默认配置

- Address: `http://127.0.0.1:39100`
- 默认仅本机可访问
- `GET /health` 不需要鉴权
- 其他接口在配置 Token 后要求 Bearer Token

环境变量：

```text
EKO_GATEWAY_ENABLED=false       # 禁用服务
EKO_GATEWAY_HOST=0.0.0.0        # 开放局域网访问
EKO_GATEWAY_PORT=39100
EKO_GATEWAY_TOKEN=replace-me    # 非 loopback 地址必须设置
```

## 查询

```bash
curl http://127.0.0.1:39100/v1/query \
  -H 'Content-Type: application/json' \
  -d '{
    "workspacePath": "/absolute/path/to/project",
    "query": "这个项目的鉴权模块是怎么工作的？"
  }'
```

配置 Token 后增加：

```text
Authorization: Bearer replace-me
```

成功响应：

```json
{
  "answer": "...",
  "conversationId": "...",
  "requestId": "..."
}
```

## 可用工作区

```bash
curl http://127.0.0.1:39100/v1/workspaces
```

首版只允许查询已经存在 Eko conversation 的工作区。外部请求会作为正常用户消息写入选中的 conversation，从而保留并继续积累上下文。同一个 conversation 同时只能处理一轮 prompt，请求最长执行 300 秒。

## 局域网示例

```bash
EKO_GATEWAY_HOST=0.0.0.0 \
EKO_GATEWAY_TOKEN='a-long-random-token' \
pnpm --filter desktop tauri dev
```

同事随后可以请求：

```text
http://<你的局域网 IP>:39100/v1/query
```

不要将该端口直接暴露到公网。当前版本尚未提供 TLS、细粒度 workspace 白名单和 MCP transport。
