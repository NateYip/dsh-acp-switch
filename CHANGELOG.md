# Changelog

## [1.11.1](https://github.com/NateYip/dsh-acp-switch/compare/v1.11.0...v1.11.1) (2027-01-01)

### Maintenance

* **publish:** include root `package.json` in `core-package` artifact so `publish-core` resolves the pinned pnpm version ([bf220bd](https://github.com/NateYip/dsh-acp-switch/commit/bf220bd))
* **release:** automatically derive and bump `acp-handoff` version when `packages/core` has releasable changes ([451c20e](https://github.com/NateYip/dsh-acp-switch/commit/451c20e))

## [1.11.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.10.0...v1.11.0) (2027-01-01)

### Features

* **core:** prepare acp-handoff as public npm SDK and unify workspace catalog ([52965ed](https://github.com/NateYip/dsh-acp-switch/commit/52965ed4ec2b06755690d238acd81d951fd53746))

## [1.10.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.9.0...v1.10.0) (2026-12-29)

### Features

* **ui:** 支持输入框模式切换，优化会话管理与审批交互 ([255b9a0](https://github.com/NateYip/dsh-acp-switch/commit/255b9a0f8c83a7c7848281d511cedbb0fb593dbf))

## [1.9.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.8.0...v1.9.0) (2026-12-29)

### Features

* **acp:** support session options and initial configuration on new, load and resume ([cc44dfc](https://github.com/NateYip/dsh-acp-switch/commit/cc44dfc78a1f3c18faed799658e5917634c45f6d))

## [1.8.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.7.4...v1.8.0) (2026-12-29)

### Features

* **dsh:** use native approvals, questions and local tools for ACP agents ([f3643fb](https://github.com/NateYip/dsh-acp-switch/commit/f3643fbf6f47641dd615af4d6b7826811a061ffa))

## [1.7.4](https://github.com/NateYip/dsh-acp-switch/compare/v1.7.3...v1.7.4) (2026-12-28)

### Bug Fixes

* **package:** prevent README.zh-CN.md from shadowing README.md on npm ([b3f7cda](https://github.com/NateYip/dsh-acp-switch/commit/b3f7cdaf04f0c5567a12a7f1801308bfdb79a920))

## [1.7.3](https://github.com/NateYip/dsh-acp-switch/compare/v1.7.2...v1.7.3) (2026-12-28)

### Bug Fixes

* **auth:** 区分 ACP 登录与会话认证错误，避免误报登录成功 ([20fc13f](https://github.com/NateYip/dsh-acp-switch/commit/20fc13f74d3c6a7a91181e31b0a7f53269433832))

## [1.7.2](https://github.com/NateYip/dsh-acp-switch/compare/v1.7.1...v1.7.2) (2026-12-28)

### Bug Fixes

* **compat:** 放宽 DSH 0.4 版本匹配范围 ([e09af8a](https://github.com/NateYip/dsh-acp-switch/commit/e09af8a6e901d3a7dc20a50914cd21bf7dabba2e))

## [1.7.1](https://github.com/NateYip/dsh-acp-switch/compare/v1.7.0...v1.7.1) (2026-12-28)

### Bug Fixes

* **ui:** 修复浅色主题下 Agent 切换和重连按钮的深灰色背景 ([b322f9b](https://github.com/NateYip/dsh-acp-switch/commit/b322f9bdeb0c787be3f33ceff4bd409eb18db67f))

## [1.7.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.6.0...v1.7.0) (2026-12-25)

### Features

* **handoff:** 完成 ACP 交付恢复、分支隔离和只读 MCP 历史回查 ([949a2e3](https://github.com/NateYip/dsh-acp-switch/commit/949a2e37dbba28e7a181ceca56288970237ff31f))
* **handoff:** 抽离独立 ACP 交接核心并接入 DSH 工作区插件 ([1370dbf](https://github.com/NateYip/dsh-acp-switch/commit/1370dbf202351c9b56cd50d860e3f9989ac20712))
* **handoff:** 接入 DSH 跨 Agent 上下文交接与按轮授权的历史回查 ([7d13054](https://github.com/NateYip/dsh-acp-switch/commit/7d13054bed953e14228df0faa85d699c1b972fec))

### Bug Fixes

* **history:** 默认共享可见工具详情并区分权限和记录缺失 ([4208caf](https://github.com/NateYip/dsh-acp-switch/commit/4208cafcbf36ac4b3ac06e619adfdf838f806dec))

## [1.6.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.5.0...v1.6.0) (2026-12-25)

### Features

* **session:** sync missed conversation context when switching agents ([1fd3f9d](https://github.com/NateYip/dsh-acp-switch/commit/1fd3f9debd72c46c5c083aaf918346d01cab7614))

## [1.5.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.4.1...v1.5.0) (2026-12-25)

### Features

* **session:** surface live status, manual reconnect and force reset ([f8e00bf](https://github.com/NateYip/dsh-acp-switch/commit/f8e00bf09f17440e663dbe03c6c77c4847eb07e5))

### Bug Fixes

* **stream:** advertise pass-through context window for ACP models ([53e7637](https://github.com/NateYip/dsh-acp-switch/commit/53e7637466b4455b6ed511aed481219a1fffcd7a))

## [1.4.1](https://github.com/NateYip/dsh-acp-switch/compare/v1.4.0...v1.4.1) (2026-12-25)

### Bug Fixes

* **stream:** restore interleaved sse timeline and final native handoff ([f66fe3e](https://github.com/NateYip/dsh-acp-switch/commit/f66fe3e0ada31571ed41744a8d9832749315989d))
* **ui:** use document base uri for desktop sse stream ([1c1a74f](https://github.com/NateYip/dsh-acp-switch/commit/1c1a74f33ceee1ed7d9cdfa25b727a6c12fe7819))

## [1.4.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.3.0...v1.4.0) (2026-12-24)

### Features

* release idle ACP processes and support DSH 0.4 alpha ([95328fc](https://github.com/NateYip/dsh-acp-switch/commit/95328fce0541ee34097f0df25cf9a6364232377a))
* stream ACP responses natively and replace UI polling with SSE ([7fb64f0](https://github.com/NateYip/dsh-acp-switch/commit/7fb64f0c0ac4535e52ff45350be9984c00c6ac2c))

### Upgrade notes

* No configuration or history migration is required. Disable reverse-proxy buffering for `/api/acp-switch/stream`.
* Idle processes are released after 15 minutes by default. Set the timeout to `0` to disable idle release.
* The pnpm package includes prebuilt modules. The native keyring is optional; agents using saved secrets still require a working OS keychain.
