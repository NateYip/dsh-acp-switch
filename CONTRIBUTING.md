# 贡献与 Gitflow 规范

本仓库采用 Gitflow 和 GitHub Rulesets。`branch-policy` 检查在 PR 入口强制执行命名、来源约束和 CI。个人维护模式下无需他人审批，owner 可在检查通过后合并自己的 PR。

## 长期分支

| 分支 | 用途 | 写入方式 |
| --- | --- | --- |
| `master` | 已发布的稳定代码，默认分支 | 只能通过 `release/*` 或 `hotfix/*` 的 PR 合入；由 owner 使用 merge commit 合并 |
| `develop` | 日常集成分支 | 通过 `feature/*` 的 PR 合入；发布和 hotfix 完成后回合并到此分支 |

`master`、`develop` 禁止删除和强制推送。不要直接提交到这两个分支。

## 分支命名

分支名使用小写 ASCII 字母、数字、`-` 和 `/`，版本号用 `.` 分隔。一个分支只做一件事，合并后删除功能分支，保留受保护的发布和 hotfix 分支。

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
gh pr checks --watch --fail-fast
gh pr merge --merge --match-head-commit "$(git rev-parse HEAD)" --delete-branch
```

合并要求：

1. 先同步 `develop`，解决冲突，并在 PR 描述中说明变更和验证结果。
2. 使用 `package.json` 固定的 pnpm 版本（可用 `corepack pnpm`），在本地跑通 `pnpm install --frozen-lockfile`、`pnpm run build`（包含类型检查）和 `pnpm test`。变更分发内容时再执行 `pnpm pack && pnpm run test:package`。
3. 等待 `branch-policy` 检查通过，再使用 **Create a merge commit** 合并。仓库只允许 merge commit，不使用 squash 或 rebase 合并共享分支。
4. 功能分支合并后删除。不要 force-push 已共享的分支；需要强制更新自己的未合并分支时，先确认不会影响他人的 PR。

禁止 `feature/*` 直接合入 `master`，也禁止把 `develop` 当发布分支直接合入 `master`。

### 提交与检查

每条非合并提交使用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)，例如 `feat(session): 支持恢复会话`。保留 merge commit，因此版本依据提交而非 PR 标题。无需手改版本号。

- `feat!:`、`fix!:` 等带 `!` 的提交，或正文含 `BREAKING CHANGE:` 的提交：major。
- `feat:`：minor；`fix:`、`perf:`、`revert:`：patch。多种变更取最高级别。
- 仅 `docs`、`ci`、`chore`、`test`、`style`、`build`、`refactor` 不发版，除非声明破坏性变更。

PR 只在 Linux 跑 Node 22/24。`branch-policy` 汇总分支规则、commitlint、类型检查、构建、测试、隔离发版演练、禁用安装脚本和可选依赖的装包验证。`pnpm run test:dsh` 只选符合 `engines.dsh` 的最新正式版，没匹配时明确跳过；查询失败会报错。Playwright 仅按需本地运行 `pnpm run test:browser`。Dependabot 每周将依赖和 Actions 更新提到 `develop`，仅允许同仓库 `dependabot[bot]` 使用 `dependabot/*` 分支。

## Release 规范

版本号遵循 [SemVer 2.0.0](https://semver.org/lang/zh-CN/)：破坏性变更升 `major`，向后兼容的新功能升 `minor`，向后兼容的修复升 `patch`。发布标签统一为 `v<major>.<minor>.<patch>`，例如 `v0.8.0`。已发布版本号和标签不可复用、移动或重打。

1. 在同步好的 `develop` 上执行 `git fetch origin --tags`、`pnpm install --frozen-lockfile` 和 `pnpm run release:preview`，查看 release-it 推导的版本和变更说明。发布前核对本地化、Registry 快照、图标与迁移说明。需要更新时先通过功能 PR 合入。
2. `pnpm run release:pr` 从干净的 `develop` 创建 `release/<version>`，生成版本和 `CHANGELOG.md`，再以独立提交更新 `docs/index.json`，使索引指向内容相同的前一个提交。自动推送并通过 `gh` 创建 PR。已有待审发布则只显示链接，不覆盖或追加变更。若推送后创建 PR 失败，检查远端分支后用 `gh pr create --base master --head release/<version> --fill` 恢复。
3. 确认变更、升级说明和检查结果，解决所有评审对话后由 owner 使用 `gh pr merge <PR> --merge`。无需另一个人审批或使用 `--admin`。如需修正已推送的发布分支，从该分支切出同仓 `feature/*`，提交修正后再单独提交索引 SHA 更新，通过 PR 合回原发布分支。
4. 切到 `master` 并 `git pull --ff-only`，安装锁定依赖后执行 `pnpm run release:finish`。校验合入的 PR、索引源码与 master 后，创建 annotated tag、GitHub Release 和 `master → develop` 回合并 PR。不会移动已有标签。等检查通过后用 `gh` 合并回合并 PR，确保下次能从最新标签计算版本。

### 可选：启用云端 Gitflow

未配置时，`gitflow.yml` 在 `develop` 推送后只预览，在 `master` 上提示手动收尾。`NPM_TRUSTED_PUBLISHING` 只控制 npm 发布，不会开启 Gitflow。

1. [注册专用 GitHub App](https://github.com/settings/apps/new)，关闭 Webhook，仅授予仓库 Contents、Pull requests 读写权限，安装时仅选择本仓库。
2. 在仓库 Rulesets 中，仅允许 App 创建 `release/*` 分支和 `v*` 标签。若创建、修改、删除在同一个规则集中，先保留独立的修改和删除保护，再单独配置创建权限。不要让 App 绕过 `master` 更新限制、PR 或 CI 门禁。
3. 在 App 页面生成私钥，先将 PEM 保存到仓库 Actions secret `RELEASE_APP_PRIVATE_KEY`，再设置 Actions 变量 `RELEASE_APP_CLIENT_ID`（使用 Client ID，不是 App ID）。不要提交私钥或将其粘贴到聊天中。

```sh
gh secret set RELEASE_APP_PRIVATE_KEY < /path/to/release-app.pem
gh variable set RELEASE_APP_CLIENT_ID --body '<Client ID>'
gh workflow run gitflow.yml --ref develop
```

启用后，`develop` 推送自动执行 `release:pr`，没有可发布的提交时不升版。发布 PR 仍需 owner 确认后合入 `master`，随后自动执行 `release:finish`，创建标签、GitHub Release 和回合并 PR。移除 `RELEASE_APP_CLIENT_ID` 可恢复预览模式。

### GitHub Release 预构建包

发布正式 GitHub Release 后，`publish.yml` 自动校验 `master`、标签、最新 Release 与清单版本，构建、测试并将 `dsh-acp-switch-<版本>.tgz` 上传到 Release。此步骤不需要 npm 发布权限。工作流会下载附件逐字节比对，再用 `pnpm run test:package --release` 通过公开链接安装并连接测试 Agent。安装命令在 Release 说明中，上传完成后可用。

从 `master` 重试 `gh workflow run publish.yml --ref master` 时，同名附件只校验不覆盖。若内容不符，先检查版本、源码和构建环境；不要移动标签或覆盖已分发的包。若已开启 npm 发布，重试也会执行下方的 npm 流程。

### 使用 pnpm 发布到 npm 公共仓库

首次发包由维护者在 GitHub Release 附件就绪后手动执行。确认 `master`、标签与 `package.json` 对应，复用已验证的附件，核对登录账号和包内容；不要把令牌写入仓库。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm run build
pnpm whoami --registry=https://registry.npmjs.org/
version=$(node -p 'require("./package.json").version')
file="dsh-acp-switch-$version.tgz"
gh release download "v$version" --pattern "$file" --skip-existing &&
gh release download "v$version" --pattern "$file" --output - | cmp - "$file" &&
pnpm run test:package &&
pnpm publish "./$file" --dry-run --access public --registry=https://registry.npmjs.org/ &&
pnpm publish "./$file" --access public --registry=https://registry.npmjs.org/ &&
pnpm run test:package --published
```

之后在 npm 包设置中配置 [Trusted Publisher](https://docs.npmjs.com/trusted-publishers/)：GitHub Actions，仓库 `NateYip/dsh-acp-switch`，文件名 `publish.yml`，不指定 environment，允许 `npm publish`。最后将 Actions 变量 `NPM_TRUSTED_PUBLISHING` 设为 `true`。发布稳定 GitHub Release 后，工作流校验当前 master、最新正式 Release、标签与版本，构建和测试一次，仅发布作业持有 OIDC 权限，使用 pnpm 发布同一 tarball，再核对 SHA-512 并从公共仓库安装验证。

发布作业超时为 15 分钟。npm 接受发布后最多等待 10 分钟，每 15 秒查询一次版本元数据，不重复提交发布。若超时，先确认 `npm view dsh-acp-switch@<版本> version --registry=https://registry.npmjs.org/` 已能查到版本，再从 `master` 重试 `gh workflow run publish.yml --ref master`；已存在的版本只校验，不覆盖。

## Hotfix

生产紧急问题从 `master` 创建 `hotfix/<patch-version>`，只包含必要修复；按 Release 规范的 PR、CI、merge commit、`v<version>` 标签和 GitHub Release 流程发布，然后回合并到 `develop`。不要通过移动已有标签或直接改写 `master` 历史来回滚。

## 合并权限与检查

- `master`：独立的 Restrict updates 规则仅允许 owner 合并。发布 PR 与 CI 规则没有绕过主体，要求 `branch-policy` 通过、评审对话已解决、使用 merge commit，禁止删除和 force-push。`CODEOWNERS` 用于请求评审，不强制审批。
- `develop`：必须走 PR，禁止删除和 force-push；`branch-policy` 检查必须通过。owner 可以在确需维护时绕过。
- `release/*`、`hotfix/*`：只能由 owner 创建；更新必须走同仓 `feature/*` 的 PR，与 `master` 共享必需检查、禁止删除和强推的规则。
- 所有进入 `master` 或 `develop` 的 PR 必须通过 `branch-policy`，来源分支名必须符合上面的正则；`release/*` 和 `hotfix/*` 只能由 owner 创建。
- 所有标签只能由 owner 创建、更新或删除。个人仓库的 Rulesets 也没有原生的标签名正则规则，因此 `vX.Y.Z` 格式由 owner 在发布流程中复核。
- `branch-policy` 校验 PR 的目标与来源是否符合 Gitflow：`master` 只接收同一仓库的 `release/*` 或 `hotfix/*`；`develop` 接收 `feature/*`、同一仓库的 `release/*`/`hotfix/*`，以及用于回合并的 `master`。

仓库规则可在 [Rules](https://github.com/NateYip/dsh-acp-switch/rules) 查看。规则集是服务端强制执行；本文件与 `.github/workflows/pr-policy.yml` 一起解释并补充其中的 Gitflow 约束。
