# 贡献指南

感谢你愿意为 exoskeleton 做贡献！

## 开发环境

- Node.js >= 22
- pnpm 11.25.0（仓库 `packageManager` 已锁定，可用 `corepack enable` 启用）
- 运行完整助手需要 `opencode-ai@1.19.x`，以及你自备的 OpenAI 兼容模型服务

```bash
corepack enable
pnpm install
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

## 提交改动

1. Fork 仓库并从 `main` 创建分支（如 `feat/xxx`、`fix/xxx`）；
2. 保持改动聚焦，一个 PR 只做一件事；不要顺手重排无关文件；
3. 新增/修改能力时同步更新对应 `capabilities.json`、前端实现与测试，`pnpm check:capabilities` 必须通过；
4. 提交前至少跑通 `pnpm lint && pnpm typecheck && pnpm build && pnpm test`；
5. 提交信息建议沿用 Conventional Commits（参考 `git log` 现有风格，如 `feat(demo): ...`、`fix(gateway): ...`）；
6. 发起 Pull Request，说明动机、改动点、验证方式与已知限制。

## 安全与隐私

- 不要在代码、测试、文档、Issue 或提交信息中写入真实密钥、内网地址、个人邮箱或公司内部项目名；
- 示例配置统一使用 `127.0.0.1` / `<your-host>` 占位，测试凭据使用明显的假值（如 `sk-test-example`）；
- 发现安全问题请按 [SECURITY.md](SECURITY.md) 私密报告。

## 日志与文档

- 文档使用中文，代码标识符、命令与路径保持原文；
- 新增行为请同步更新 `docs/` 与 `CHANGELOG.md`；
- 版本发布遵循语义化版本（SemVer），首个公开版本为 `v0.0.1`。
