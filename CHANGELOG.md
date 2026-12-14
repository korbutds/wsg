# Changelog

## [0.9.22](https://github.com/korbutds/wsg/compare/v0.9.21...v0.9.22) (2026-12-14)


### Features

* **codes:** stable task codes TASK-NNNN ([#42](https://github.com/korbutds/wsg/issues/42)) ([1ce3c77](https://github.com/korbutds/wsg/commit/1ce3c77d9756114f9befa2f884d3bf8573e82fe8))

## [0.9.21](https://github.com/korbutds/wsg/compare/v0.9.20...v0.9.21) (2026-12-14)


### Bug Fixes

* **checklist:** report a checklist hidden by an unclosed comment or code fence ([#44](https://github.com/korbutds/wsg/issues/44)) ([fc00987](https://github.com/korbutds/wsg/commit/fc0098768cf2566c2db884f6f65e153d10609994))

## [0.9.20](https://github.com/korbutds/wsg/compare/v0.9.19...v0.9.20) (2026-12-14)


### Features

* **stage:** spec as a model stage (wsg stage set --stage spec) ([#43](https://github.com/korbutds/wsg/issues/43)) ([32fd6d1](https://github.com/korbutds/wsg/commit/32fd6d1b1cd601bcae7473c3884bb08d86aa890c))

## [0.9.19](https://github.com/korbutds/wsg/compare/v0.9.18...v0.9.19) (2026-12-11)


### Features

* **stage:** keep a task's current stage in wsg (wsg stage current) ([#40](https://github.com/korbutds/wsg/issues/40)) ([d43a3cd](https://github.com/korbutds/wsg/commit/d43a3cd9fd485595d78f022e7ebc2001b77d8323))

## [0.9.18](https://github.com/korbutds/wsg/compare/v0.9.17...v0.9.18) (2026-12-11)


### Features

* **lang:** write human-facing files in the interface language ([#38](https://github.com/korbutds/wsg/issues/38)) ([ea33e1c](https://github.com/korbutds/wsg/commit/ea33e1cd83dc2b8a806cb3adcfd2846ad12dd5e0))

## [0.9.17](https://github.com/korbutds/wsg/compare/v0.9.16...v0.9.17) (2026-12-11)


### Bug Fixes

* **memory:** resolve epic rules, keep the hit in excerpts, tighten replacement marks ([#35](https://github.com/korbutds/wsg/issues/35)) ([465e1da](https://github.com/korbutds/wsg/commit/465e1dabaa770b423b118a7f55a58248b5ed3222))

## [0.9.16](https://github.com/korbutds/wsg/compare/v0.9.15...v0.9.16) (2026-12-11)


### Bug Fixes

* **mcp:** let Codex turn off a global server named like a Claude-only epic server ([#34](https://github.com/korbutds/wsg/issues/34)) ([3afe9a9](https://github.com/korbutds/wsg/commit/3afe9a95709a4b4ebe69a17a62378758b0d0e190))

## [0.9.15](https://github.com/korbutds/wsg/compare/v0.9.14...v0.9.15) (2026-12-10)


### Features

* **memory:** search an epic's notes and decisions ([#32](https://github.com/korbutds/wsg/issues/32)) ([6cf63c1](https://github.com/korbutds/wsg/commit/6cf63c1a6a74c7b0a8826e13c179f705f5d6f664))

## [0.9.14](https://github.com/korbutds/wsg/compare/v0.9.13...v0.9.14) (2026-12-10)


### Features

* **title:** add wsg title command ([#30](https://github.com/korbutds/wsg/issues/30)) ([4002bb8](https://github.com/korbutds/wsg/commit/4002bb8a3d9d2b577bdc91615ce0ad27a0e5877b))

## [0.9.13](https://github.com/korbutds/wsg/compare/v0.9.12...v0.9.13) (2026-12-08)


### Features

* **queue:** add task waves, dependencies and next-task selection ([#28](https://github.com/korbutds/wsg/issues/28)) ([80c5ef3](https://github.com/korbutds/wsg/commit/80c5ef3574800e9bf4c398dd8cfabb2994009b96))

## [0.9.12](https://github.com/korbutds/wsg/compare/v0.9.11...v0.9.12) (2026-12-08)


### Features

* configure models by task stage ([#26](https://github.com/korbutds/wsg/issues/26)) ([165c985](https://github.com/korbutds/wsg/commit/165c985eab600bf7c316f09e3b9ac80c867a9c96))

## [0.9.11](https://github.com/korbutds/wsg/compare/v0.9.10...v0.9.11) (2026-12-07)


### Features

* **mcp:** project MCP servers for Codex ([#24](https://github.com/korbutds/wsg/issues/24)) ([b69533f](https://github.com/korbutds/wsg/commit/b69533f993b29b510c2af8625715d377b84c4835))

## [0.9.10](https://github.com/korbutds/wsg/compare/v0.9.9...v0.9.10) (2026-12-03)


### Features

* wsg upgrade brings a 0.1 task to the current format in place ([#22](https://github.com/korbutds/wsg/issues/22)) ([59e3f7b](https://github.com/korbutds/wsg/commit/59e3f7b366199580250993336bb3694ba9ce4e7f))

## [0.9.9](https://github.com/korbutds/wsg/compare/v0.9.8...v0.9.9) (2026-11-30)


### Features

* tracker drafts carry the ticket text; wsg hide ([#20](https://github.com/korbutds/wsg/issues/20)) ([738fb40](https://github.com/korbutds/wsg/commit/738fb400ac63963ecea5fdd6fb75dac423009f78))

## [0.9.8](https://github.com/korbutds/wsg/compare/v0.9.7...v0.9.8) (2026-11-30)


### Bug Fixes

* fetch only the branches a task needs, with a 120s limit ([#18](https://github.com/korbutds/wsg/issues/18)) ([04bedcc](https://github.com/korbutds/wsg/commit/04bedccba710e935a12ebbce3b865807839f2fb9))

## [0.9.7](https://github.com/korbutds/wsg/compare/v0.9.6...v0.9.7) (2026-11-28)


### Bug Fixes

* report rollback none when a failed run changed nothing ([#16](https://github.com/korbutds/wsg/issues/16)) ([fc687d4](https://github.com/korbutds/wsg/commit/fc687d452fe7386eaffd089134c20aae575b0979))

## [0.9.6](https://github.com/korbutds/wsg/compare/v0.9.5...v0.9.6) (2026-11-28)


### Bug Fixes

* **refresh:** roll back a partial write and answer step_failed ([#14](https://github.com/korbutds/wsg/issues/14)) ([8e8c35d](https://github.com/korbutds/wsg/commit/8e8c35d5046ee7a4cd7cd60e7add445d3c97481a))

## [0.9.5](https://github.com/korbutds/wsg/compare/v0.9.4...v0.9.5) (2026-11-26)


### Features

* describe a task for the owner (wsg describe) ([#9](https://github.com/korbutds/wsg/issues/9)) ([045ec62](https://github.com/korbutds/wsg/commit/045ec62af6c52176ed87a59610c3c3fd9e27073a))
* fetch before choosing the base of a task branch ([#11](https://github.com/korbutds/wsg/issues/11)) ([a0f2b9b](https://github.com/korbutds/wsg/commit/a0f2b9bbd0e6109c5e7cead74460a72897293ea3))

## [0.9.4](https://github.com/korbutds/wsg/compare/v0.9.3...v0.9.4) (2026-11-26)


### Features

* add wsg studio install ([#7](https://github.com/korbutds/wsg/issues/7)) ([dc532f3](https://github.com/korbutds/wsg/commit/dc532f38a95c9bb4029f55e95be57fb77cb19687))

## [0.9.3](https://github.com/korbutds/wsg/compare/v0.9.2...v0.9.3) (2026-11-25)


### Features

* release through release-please and publish to npm with provenance ([#2](https://github.com/korbutds/wsg/issues/2)) ([b17662f](https://github.com/korbutds/wsg/commit/b17662f39c8691157f5a0345243f1619b57eeb69))
