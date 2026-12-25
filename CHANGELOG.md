# Changelog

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
