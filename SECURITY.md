# 安全策略

## 支持的版本

仅对默认分支 `main` 的最新提交提供安全修复；旧版本请先升级到最新 `main` 或最新 Release。

## 报告漏洞

**请不要在公开 Issue、Discussion 或 PR 中披露漏洞细节、PoC 或任何密钥。**

请通过 GitHub 的私密漏洞报告提交：

1. 打开仓库的 **Security → Report a vulnerability**（GitHub Security Advisories）；
2. 描述受影响的文件/版本、复现步骤与影响范围；
3. 如涉及凭据，请只提供脱敏后的片段，不要贴出完整 token。

我们会在收到报告后尽快确认，并在修复发布前与你保持沟通。修复完成后，会在 Release Notes / Advisory 中致谢（如你愿意）。

## 密钥与配置

- 仓库不包含任何真实密钥；`.env*` 已被 `.gitignore` 排除，唯一入库的是空的 `.env.example`。
- 真实模型令牌只放在 `.env.local`、环境变量或部署平台的 Secret 中，不要提交到仓库。
- 仓库已开启 GitHub **Secret scanning** 与 **Push protection**；提交疑似凭据会被拦截。
- 如果你的 token 曾出现在公开仓库、日志或截图中，请**立即轮换/吊销**，仅删除提交不能使已泄露的凭据重新安全。

## 运行时安全默认值

- 非本机监听（`EXO_HOST` 不是回环地址）时，`/api/*` 必须配置 `EXO_SERVER_API_KEY` / `EXO_API_KEY`，否则拒绝启动。
- 能力桥 `/bridge` 支持 Origin 白名单与握手令牌（非本机访问时强制）。
- 写操作返回 `NEEDS_CONFIRM` + 一次性 token；破坏性操作额外要求 receipt；token 只存 SHA-256。
- 审计按 UTC 日期写入 JSONL，默认保留 90 天；写/破坏性操作审计失败默认 fail-closed。
- 对外 MCP 默认零工具，`call_capability` 仅进程内使用。
