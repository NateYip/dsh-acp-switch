# 贡献与 Gitflow 规范

本仓库采用经典 Gitflow 和 GitHub Rulesets。规则集保护长期分支和发布分支；`branch-policy` 检查在 PR 入口强制执行命名与来源约束。仓库管理员 `@NateYip` 是保护规则中唯一的绕过主体，仅用于确需的仓库维护和紧急处理。

## 长期分支

| 分支 | 用途 | 写入方式 |
| --- | --- | --- |
| `master` | 已发布的稳定代码，默认分支 | 只能通过 `release/*` 或 `hotfix/*` 的 PR 合入；由 owner 审批并使用 merge commit 合并 |
| `develop` | 日常集成分支 | 通过 `feature/*` 的 PR 合入；发布和 hotfix 完成后回合并到此分支 |

`master`、`develop` 禁止删除和强制推送。除 owner 绕过外，不得直接提交到这两个分支。

## 分支命名

名称只能使用小写 ASCII 字母、数字、`-` 和 `/`，不要使用空格、中文、下划线或大写字母。一个分支只做一件事，合并后删除短生命周期分支。

| 类型 | 命名格式 | 从哪来 | 合到哪 |
| --- | --- | --- | --- |
| 功能 | `feature/<issue>-<slug>`；没有 issue 时用 `feature/<slug>` | `develop` | `develop` |
| 发布 | `release/<major>.<minor>.<patch>` | `develop` | `master`，发布后回合并到 `develop` |
| 紧急修复 | `hotfix/<major>.<minor>.<patch>` | `master` | `master`，发布后回合并到 `develop` |

示例：`feature/123-add-login`、`feature/login-timeout`、`release/0.8.0`、`hotfix/0.8.1`。不要把 `v` 放进分支名，不要使用 `feature/登录`、`feature/add_login`、`release/v0.8.0` 或 `bugfix/login`。

分支命名和 `branch-policy` 检查使用以下正则，`master`、`develop` 和所有短生命周期分支都必须匹配：

```text
^(master|develop|feature/(?:[0-9]+-)?[a-z0-9]+(?:-[a-z0-9]+)*|release/(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)|hotfix/(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*))$
```

`release/*` 和 `hotfix/*` 只能由 owner 创建。对于仓库内分支和 fork 里的 PR 来源分支，`branch-policy` 都会校验分支名和 Gitflow 路径。GitHub 个人仓库的 Rulesets 不提供原生的分支名正则元数据规则，所以命名规范通过这个必需状态检查在合并入口强制执行，而不是在创建分支时拒绝。

## 日常开发

```sh
git switch develop
git pull --ff-only
git switch -c feature/123-add-login
# 开发并提交
git push -u origin feature/123-add-login
gh pr create --base develop --fill
```

合并要求：

1. 先同步 `develop`，解决冲突，并在 PR 描述中说明变更和验证结果。
2. 使用 `package.json` 固定的 pnpm 版本（可用 `corepack pnpm`），在本地跑通 `pnpm install --frozen-lockfile`、`pnpm run typecheck`、`pnpm test` 和 `pnpm run build`；改动会影响打包内容时再运行 `pnpm pack --dry-run`。
3. 等待 `branch-policy` 检查通过，再使用 **Create a merge commit** 合并。仓库只允许 merge commit，不使用 squash 或 rebase 合并共享分支。
4. 功能分支合并后删除。不要 force-push 已共享的分支；需要强制更新自己的未合并分支时，先确认不会影响他人的 PR。

禁止 `feature/*` 直接合入 `master`，也禁止把 `develop` 当发布分支直接合入 `master`。

## Release 规范

版本号遵循 [SemVer 2.0.0](https://semver.org/lang/zh-CN/)：破坏性变更升 `major`，向后兼容的新功能升 `minor`，向后兼容的修复升 `patch`。发布标签统一为 `v<major>.<minor>.<patch>`，例如 `v0.8.0`。已发布版本号和标签不可复用、移动或重打。

1. 确认 `develop` 已包含本次发布内容，且工作区干净。由 owner 从 `develop` 创建 `release/<version>`。
2. 只在该分支做发布收尾：更新 `package.json` 版本，以及所有随版本变化的元数据（`locale/en.json`、`locale/zh.json`、`docs/index.json` 和发布说明）。不要在 release 分支引入新功能。
3. 向 `master` 发起 `release/<version>` 的 PR，完成发布清单并取得 owner 的 code owner 批准；确认 `branch-policy` 通过后，以 merge commit 合入。
4. owner 在刚合入的 `master` 提交上创建 `v<version>` 标签和 GitHub Release。建议使用 annotated tag 并检查 GitHub 自动生成的 release notes：

   ```sh
   git switch master
   git pull --ff-only
   git tag -a v0.8.0 -m "v0.8.0"
   git push origin v0.8.0
   gh release create v0.8.0 --verify-tag --generate-notes --title v0.8.0
   ```

   发布说明至少列出：变更摘要、升级或迁移注意事项、验证结果，以及完整提交或 PR 范围。
5. 将 `release/<version>` 回合并到 `develop`（`master` 回合并到 `develop` 也可以），再删除 release 分支。合并后再次确认 `develop` 未丢失发布分支上的版本号和元数据。
6. 不从 feature 分支或本地临时分支打发布标签；不在 `master` 之外发布稳定版本。npm 等外部制品发布必须基于对应 GitHub Release 的 `master` 提交。

### 使用 pnpm 发布到 npm 公共仓库

在上述 GitHub Release 就绪后，确认 `master` 当前提交、标签与 `package.json` 版本一致。核对登录账号和包内容（含 `LICENSE`、`dist/index.js` 和 `dist/client.js`），再发布。不要把令牌写入仓库。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm run build
pnpm whoami --registry=https://registry.npmjs.org/
pnpm publish --dry-run --access public
pnpm publish --access public
```

## Hotfix

生产紧急问题从 `master` 创建 `hotfix/<patch-version>`，只包含必要修复；按 Release 规范的 PR、审批、merge commit、`v<version>` 标签和 GitHub Release 流程发布，然后回合并到 `develop` 并删除 hotfix 分支。不要通过移动已有标签或直接改写 `master` 历史来回滚。

## 合并权限与检查

- `master`：必须走 PR；需要 1 个有效批准，且 `.github/CODEOWNERS` 指定的 owner 必须批准；新提交会使旧批准失效；要求所有 review 对话已解决；只允许 merge commit；禁止删除和 force-push。规则集还启用了 Restrict updates，只有 owner 能更新 `master`；其他人的 PR 即使已获批准，也由 owner 执行最终合并。owner 是唯一可绕过这些规则的用户。
- `develop`：必须走 PR，禁止删除和 force-push；`branch-policy` 检查必须通过。owner 可以在确需维护时绕过。
- `release/*`、`hotfix/*`：只能由 owner 创建；禁止删除和 force-push；非 owner 的改动必须走 PR 并经 owner 批准。
- 所有进入 `master` 或 `develop` 的 PR 必须通过 `branch-policy`，来源分支名必须符合上面的正则；`release/*` 和 `hotfix/*` 只能由 owner 创建。
- 所有标签只能由 owner 创建、更新或删除。个人仓库的 Rulesets 也没有原生的标签名正则规则，因此 `vX.Y.Z` 格式由 owner 在发布流程中复核。
- `branch-policy` 校验 PR 的目标与来源是否符合 Gitflow：`master` 只接收同一仓库的 `release/*` 或 `hotfix/*`；`develop` 接收 `feature/*`、同一仓库的 `release/*`/`hotfix/*`，以及用于回合并的 `master`。

仓库规则可在 [Rules](https://github.com/NateYip/dsh-acp-switch/rules) 查看。规则集是服务端强制执行；本文件与 `.github/workflows/pr-policy.yml` 一起解释并补充其中的 Gitflow 约束。
