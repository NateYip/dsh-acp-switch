# ACP 交接迭代记录

## 2026-12-25 · P0 规划完成

- 从干净的 `develop`（`9321558`）创建本地 `feature/acp-context-handoff`。
- 已形成 [迭代计划与验收矩阵](task_plan.md) 和 [选型依据](findings.md)。优先验收独立 ACP 客户端，再让 DSH 作为宿主接入。未改动运行时代码、依赖、锁文件或发布流程。
- 验证：默认 Node 20.19.4 缺少 `node:sqlite`，改用 `.nvmrc` 指定的 Node 22.19.0 执行 `node --import tsx --test tests/context-handoff.test.ts`，现有 3 项通过。其中一项要求旧逻辑裁剪，不能当作新交接已通过的证据。
- 尚未进行：独立多 Agent 实验、MCP 互操作、工作区迁移、全量回归和分发验证。下一步从 P1 的独立 ACP 夹具开始。

## 2026-12-25 · 第一轮实现

- 范围调整：保留根 `src/`、`tests/`，复制到 `packages/plugin-dsh` 再适配。根脚本走工作区副本，不做旧库迁移或旧版兼容矩阵。
- P1/P2 完成：pnpm workspace + Turbo 2.11.17；`@acp-switch/core` 独立导出通用会话、ACP 投影和 SQLite 适配。`examples/standalone` 用三个独立模拟进程复用相同的 ACP session ID，核验 A → A → B → C → A 实际收包。
- P3 部分完成：内存与 SQLite 日志、目标进度、事务提交、重开数据库、分页、拒绝并发与过期写入。只在 `end_turn` 记录 ACP 成功轮次；尚无不确定交付恢复、迟到事件或跨进程重放对账。
- P5 提前接入部分能力：新插件共享 Core 的交接格式、活动投影和进度匹配。通过本轮输入 ID 索引同会话同目录的 ACP 中间消息、工具状态与文件变更概况；最终正文走宿主历史，避免重复。移除主动截断，排除 `runtime-context`。没有稳定 ID 时不猜测活动归属。尚未向 Agent 提供原始日志、附件和 Diff 的 MCP 回查。
- Node 22.19.0：冻结锁文件安装、根类型检查、构建、全工作区 121 项测试（116 插件 + 4 Core + 1 stdio）及两个本地 tarball 打包通过。隔离安装 Core 首次离线缺少 SDK 缓存，用 `--prefer-offline` 补齐依赖后，三个公共入口和 SQLite A → B 冒烟通过。未发布、未使用真实厂商 Agent。
