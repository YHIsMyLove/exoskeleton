# 搜索与暴露策略（事项 42）

> 2026-12-12｜分支 `feat/search-exposure`
> 口径：`call_capability` **不对外暴露，仅宿主内部使用**；其余三项按竞品路线落地。

## 结论

1. 目录切换：能力数 `≤80` 走 flat（全量平铺），`>80` 走 top-k（按本轮原话召回）。
2. `searchCapabilities` 的 top-k 扩到 system prompt：每轮按用户原话召回，只注入命中的条目。
3. `call_capability` 从对外 MCP 工具面移除；保留宿主内部调用链，内部读/写/破坏性仍按三级闸门 + 全量审计执行。
4. 200+ 规模实验**需单独立 KR**，本单不实现、不做实验。

## 一、目录切换

| 落点 | 变更 |
|---|---|
| `packages/capability-core/src/search.ts` | 新增 `FLAT_DIRECTORY_MAX = 80`、`DirectoryMode`、`directoryMode(count)` |
| `packages/capability-core/src/wiki.ts` | 新增 `renderFlatIndex(capabilities)`；`renderSkill(title, mode)` 按模式换导航文案 |
| `packages/capability-core/src/generate.ts` | `mode = directoryMode(count)`；flat 写平铺 `index.md`，top-k 写现有域表；`GenerateResult.mode` |

产物差异：

- flat：`index.md` 直接列出全部能力（`- [id] name — whenToUse`），仍保留 `domains/` 与 `apis/` 详情页。
- top-k：`index.md` 保持域表（`| 域 | 能力数 | 什么时候进这里 |`），由 prompt 侧做召回。

失败处理：`groupByDomain` 对非法 id 继续抛错；分页沿用现有 `PAGE_MAX_BYTES` / `PAGE_SIZE` 预算。

## 二、top-k 召回进 system prompt

| 落点 | 变更 |
|---|---|
| `packages/capability-core/src/catalog.ts`（新） | `buildPromptCatalog(entries, query, opts)` → `{ mode, entries, text }`；`renderCatalogEntry(entry)` |
| `apps/map-chat-server/src/opencode.ts` | `buildSystemPrompt(query)` 每轮读取 `_capability-index.json`，flat 全量 / top-k 召回后拼 prompt；`SYSTEM_PROMPT` 保留为兼容默认值 |
| `apps/map-chat-server/src/index.ts` | `/api/chat` 用 `buildSystemPrompt(message)`，不再用模块级常量 |
| `packages/capability-mcp/src/capability-index.ts` | 参数条目透出 `type`，供 prompt 目录渲染 |

数据流：用户原话 → `searchCapabilities`（同义词打分）→ top-k 命中 → 渲染 `id｜名称｜参数｜whenToUse` → system prompt。

失败处理：

- 零命中：prompt 退化到只读能力集（与工具层白名单兜底一致）。
- 索引缺失/损坏：stderr 报错并按空目录处理；工具层仍 fail-closed，拒绝一切调用。
- 空 query：走 `DEFAULT_IDS` 默认集，仍受 k 截断。

## 三、`call_capability`：内部调用链 + 三级闸门

### 对外暴露面

- **默认零工具**：`createMcpServer()` 的 `tools/list` 返回 `[]`；任何 `call_capability` 调用被拒绝，并写 stderr。
- 只有宿主显式 `exposeCallCapability: true`（进程内 MCP）或 `EXO_EXPOSE_CALL_CAPABILITY=1`（宿主自己拉起的子进程）才挂载该工具。
- 本单不新增任何对外能力工具；未来对外能力必须另行走宿主认证与白名单，不在本单范围。

### 内部调用方式

1. 进程内（默认）：`apps/map-chat-server` 的 `startMcpHost()` 创建 `createToolRuntime(bridge, index)`，`createMcpServer({ runtime, exposeCallCapability: true })` 只绑 `127.0.0.1` 临时端口。
2. 子进程兜底（`EXO_MCP_INPROC=0`）：宿主在 `mcp.exo-cap.environment` 显式注入 `EXO_EXPOSE_CALL_CAPABILITY=1`，stdio 只连宿主。
3. 确认执行：`/api/confirm` → `runtime.runConfirmed(token, params, { actor, receipt })`。

### 三级闸门

| 级别 | 判定 | 行为 |
|---|---|---|
| read | `kind=readonly` / `long_running` | 自动放行（仍受本轮白名单 + 限流约束） |
| write | `kind=mutation` / `danger:true` / kind 缺失或未知 | 返回 `NEEDS_CONFIRM` + 一次性 token，`runConfirmed` 才下发 |
| destructive | `kind=destructive` | 额外签发 `receipt`；`runConfirmed` 必须原样回传，否则 `INVALID_RECEIPT` 且 token 作废 |

补充约束：

- 本轮白名单：沿用 `searchCapabilities` 按用户原话限定 id；零命中退化为只读全集。
- 参数白名单：未声明参数 `INVALID_PARAMS`。
- 限流：`EXO_RATE_LIMIT_PER_MIN`（默认 120，0 = 关闭），按能力 id 滑动窗口。

### 审计

- 落点：`packages/capability-mcp/src/audit.ts`，`createAuditSink(file?)`。
- 字段：`at`（时间）、`actor`（决策人：`policy` / `user:<sessionId>`）、`operation`（能力 id）、`input`（参数）、`level`、`result`（allowed/denied/pending/failed）、`code`、`detail`。
- 覆盖：允许、被拒（白名单/参数/不存在/限流/token/回执）、待确认、执行失败，全部留痕。
- 去向：默认 stderr（systemd journal 可收）；`EXO_AUDIT_LOG` 指向文件时追加 JSONL；写审计失败退到 stderr，不阻断调用。

### 新增模块签名

```ts
// policy.ts
export type ExposureLevel = "read" | "write" | "destructive";
export function exposureLevel(entry: { kind?: string; danger?: boolean }): ExposureLevel;
export function createRateLimiter(limit: number, windowMs?: number, now?: () => number): RateLimiter;

// audit.ts
export type AuditResult = "allowed" | "denied" | "pending" | "failed";
export interface AuditRecord { at: string; actor: string; operation: string; input: unknown;
  level: ExposureLevel; result: AuditResult; code?: string; detail?: string; }
export type AuditSink = (record: AuditRecord) => void;
export function createAuditSink(file?: string): AuditSink;
```

## 四、200+ 规模

需单独立 KR；本单不实现、不做实验。

## 测试

- `packages/capability-core/src/catalog.test.ts`：80/81 切换、top-k 召回、同义词、空 query、零命中只读兜底。
- `packages/capability-core/src/generate.test.ts`：80 条 flat 与 81 条 top-k 的产物差异。
- `packages/capability-mcp/src/call-capability.test.ts`：对外零工具、读/写/破坏性矩阵、一次性回执、审计字段、限流。

## 遗留与风险

- 前端确认卡片尚未回传 `receipt`：破坏性操作会停在 `NEEDS_CONFIRM`，直到确认 UI 原样回传签发值。
- 写操作现在也需确认（之前仅 `danger`/`destructive`），前端需要能处理更多 `NEEDS_CONFIRM` 卡片。
- `long_running` 归读以保持现有量算/绘制行为；若后续出现真正改数据的长任务，需改判为写。
