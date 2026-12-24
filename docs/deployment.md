# 部署说明

## 1. 目标形态

一个 `exo-gateway` 进程、一个监听端口（默认 `4097`），同时服务：

| 路径 | 内容 |
| --- | --- |
| `/` | 统一 Demo 静态页（`apps/demo/dist`，对应生产包 `web/demo`） |
| `/api/*` | 对话、健康检查、确认、语音等接口 |
| `/agui/*` | CopilotKit AG-UI（`EXO_AGUI=0` 时整段 404） |
| `/bridge` | 能力桥 WebSocket（普通 HTTP 访问返回 426） |
| `/api/audit`、`/api/registry*` | 审计查询 / 注册表（仅本机回环） |

opencode 作为受管子进程由 gateway 监督；MCP host 只绑定 `127.0.0.1` 临时端口。

## 2. 前置条件

- Node.js >= 22；pnpm 11.25.0
- **opencode-ai 1.19.x**：运行时校验 `EXO_OPENCODE_MIN_VERSION`（默认 `1.19.3`），`>= 2.0.0` 会拒绝启动
  - 安装示例：`npm i opencode-ai@1.19.3 --prefix C:\exo\oc1193`
  - 将 `exo.config.json` 的 `opencode.binDir` 或环境变量 `EXO_OPENCODE_BIN_DIR` 指向 `...\opencode-ai\bin`
- 任意 OpenAI 兼容模型服务：在 `.env.local` 填写 `EXO_BASE_URL` / `EXO_MODEL` / `EXO_API_KEY`
- 可选：天地图 Key（`TIANDITU_API_KEY`）、语音服务 Key（`DASHSCOPE_API_KEY`）

## 3. 本地运行

```powershell
corepack enable
pnpm install
Copy-Item .env.example .env.local   # 填入你的模型地址 / 模型 / 密钥，以及 OPENCODE_BIN
pnpm build
pnpm start                          # 或双击 start.bat
```

启动后访问 `http://127.0.0.1:4097/`。首次启动会生成能力 wiki 并等待 `/api/health` 就绪（默认超时 120s，可用 `EXO_START_TIMEOUT_MS` 调整）。

## 4. 主要开关

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| `EXO_PORT` / `EXO_HOST` | `4097` / `127.0.0.1` | 唯一对外端口与监听地址 |
| `EXO_SERVER_API_KEY` | 空 | 非回环监听时 `/api/*` 必须的 `X-API-Key`（未配置则拒绝启动） |
| `EXO_AGUI` | 开 | `0/false/off` 关闭 `/agui*` |
| `EXO_REGISTRY_MODE` | `descriptor` | `legacy` 只读旧单 spec |
| `EXO_REGISTRY_RELOAD` | 关 | `1` 开放本机 `POST /api/registry/reload`（默认关） |
| `EXO_POLICY_MODE` | `v2` | `legacy` 退回按 `kind` 判定 |
| `EXO_AUDIT_DIR` | `.audit` | 审计 JSONL 目录 |
| `EXO_AUDIT_RETENTION_DAYS` | `90` | 审计保留天数 |
| `EXO_AUDIT_FAIL_OPEN` | 关（fail-closed） | `1` 审计写失败不阻断调用（仅紧急恢复） |
| `EXO_RATE_LIMIT_PER_MIN` | 120 | 能力调用限流（0 = 关闭） |

更多配置见 [configuration.md](./configuration.md)。

## 5. 审计

- 唯一落点：`<EXO_AUDIT_DIR>/audit-YYYY-MM-DD.jsonl`（UTC 日期），一行一条 `AuditRecord`。
- 脱敏：`input.params` 递归脱敏，用户原话截断 500 字符；审批 token 只存 SHA-256。
- 默认保留 90 天，启动时与每 24 小时清理过期日文件。
- 查询：`GET /api/audit?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=200`（仅本机回环，最多 1000 条）。

## 6. 离线包与发布

- 打包脚本：`pwsh -File tools/pack-offline.ps1`（Windows x64）。
  - 需要 `node.exe`、`pnpm`，以及 `opencode-ai@1.19.3` 的 bin 目录（`-OpenCodeBinDir` 指定，默认 `runtime\opencode\bin`）。
  - 打包前会执行全仓测试与能力一致性校验，产物为 zip 及其 `.sha256`。
- GitHub Release 由 `.github/workflows/release.yml` 在 `v*` tag 时创建；发布前请确认 CI 全绿。

## 7. 已知限制

- 仅对 `main` 最新提交提供支持；旧版 Demo 与多端口启动模式已移除。
- registry 重载只更新网关侧索引/wiki，opencode 的工具白名单需重启网关才完整生效。
- CopilotKit 相关依赖锁定在预发布版本 `2.0.0-rc.75`，升级前需重跑对话与审批用例。
- Angular 未验证、不提供 `ui-angular` 包，仅支持 Vue 3。
