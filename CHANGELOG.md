# Changelog

本项目的所有重要变更都记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.0.1] - 2026-12-24

首个公开版本。

### Added

- 统一本地 Demo：`apps/demo` 集成 OpenLayers 二维地图、Cesium 三维地球与 AG-UI 对话助手。
- 单端口网关：`apps/gateway` 在 4097 端口聚合静态页、`/api/*`、`/agui`、`/bridge`。
- 能力体系：descriptor 校验、注册表合并、wiki/索引、prompt 目录（flat / top-k）、工具视图。
- 能力运行时：三级审批（read / write / destructive）、一次性确认 token 与 receipt、限流、JSONL 审计。
- 前端组件与脚手架：`@exoskeleton/ui-core`、`@exoskeleton/ui-vue`、`@exoskeleton/cli`。
- 可选扩展：天地图 MCP 聚合、通义千问语音能力（ASR/TTS）。
- 开源工程化：Apache-2.0 协议、README、贡献/安全/行为准则、CI 与 Release 工作流。

### Changed

- 清理历史 Demo 与内部文档，仓库只保留通用能力与统一 Demo。
- 模型配置改为通用 `.env.local` 环境变量，不再内置任何服务地址或模型默认值。
