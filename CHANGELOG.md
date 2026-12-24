# Changelog

## [1.4.0](https://github.com/NateYip/dsh-acp-switch/compare/v1.3.0...v1.4.0) (2026-12-24)

### Features

* release idle ACP processes and support DSH 0.4 alpha ([95328fc](https://github.com/NateYip/dsh-acp-switch/commit/95328fce0541ee34097f0df25cf9a6364232377a))
* stream ACP responses natively and replace UI polling with SSE ([7fb64f0](https://github.com/NateYip/dsh-acp-switch/commit/7fb64f0c0ac4535e52ff45350be9984c00c6ac2c))

### Upgrade notes

* No configuration or history migration is required. Disable reverse-proxy buffering for `/api/acp-switch/stream`.
* Idle processes are released after 15 minutes by default. Set the timeout to `0` to disable idle release.
* The pnpm package includes prebuilt modules. The native keyring is optional; agents using saved secrets still require a working OS keychain.
