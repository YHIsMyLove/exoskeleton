# exo onboard（spike）

把「一个现有项目」变成可被 Agent 调用的第一步：从 OpenAPI 3 JSON 生成

- `capabilities.json` 草稿（id / name / domain / description / whenToUse / kind / params）
- `bridge.ts` 页面适配器骨架（WS 连接 + hello 自报 + dispatch + 通用 HTTP 调用）
- `onboard-report.json`：字段推断统计与逐条 TODO

生成后会立刻用现有 `@exoskeleton/capability-spec` 做结构校验，并用
`@exoskeleton/capability-core` 试生成一次 wiki；任一步失败 CLI 退出非 0。

## 用法

```bash
# 仓库根；自动构建 capability-core（含 capability-spec）
pnpm onboard examples/onboard-openapi
# 或指定输出目录
pnpm onboard examples/onboard-openapi --out /tmp/ticket-onboard
```

输入可以是项目目录（找 `openapi.json`）或直接给 JSON 文件。输出默认在
`onboard-out/<项目名>/`（已 gitignore），确认后再人工搬进目标项目。

`bridge.ts` 导出 `OnboardCapabilities` 接口（字段名 = 能力 id）和 hello 清单。
把草稿与 bridge 落进目标项目后，在仓库根 `exo.projects.json` 增加一条 target，
`frontendFiles` 指向这份 `bridge.ts`、`interfaceName` 填 `OnboardCapabilities`，
即可复用 `pnpm check:capabilities`，无需再改校验器代码。target 若有自己的
system prompt，加 `promptFile`；没有就沿用根级共享 prompt。

## 推断规则与自动化率

| 字段 | 来源 | 推断不出时 |
|---|---|---|
| `id` | `operationId` 或 `method + path` 转 snake_case | — |
| `name` | `summary` | 用 operationId 占位并记 TODO |
| `domain` | 第一个 `tag` | `default` + TODO |
| `description` | `description` → `summary` | `TODO: 补充能力说明` |
| `whenToUse` | `summary` 套「用户想「…」时」 | `TODO: 补充触发场景` |
| `kind` | GET=readonly / DELETE=destructive / 其余 mutation | — |
| `params` | path、query、JSON requestBody（支持本地 `$ref`） | 类型非 string/number/boolean 时降级 string + TODO |

统计只算需要人判断或推断的字段（id 由路径派生，不计入）。`whenToUse` 的
模板句式是启发式，不能替代人工确认。

## 本 spike 明确没做（TODO）

- **OpenAPI YAML**：只认 JSON，给 YAML 会直接报错。
- **TS 导出的 API 对象**（如 `apps/map` 的 `ExoApi`）：最常见的入口，尚未实现；
  需要在 TS AST 上取导出对象键、函数签名与 JSDoc。
- **header / cookie 参数**：不暴露到能力层。
- **非 `application/json` 的 requestBody**、响应 schema、鉴权：未处理。
- **搜索/暴露策略**：`packages/capability-core/src/search.ts` 的 `SYNONYMS` /
  `DEFAULT_IDS` 仍是硬编码，本单按红线未改，应由事项 42 收敛；否则新项目的能力
  在口语检索里可能永远不命中。
- 能力桥握手鉴权不在本单（事项 44）。

## 自检

```bash
pnpm test:onboard
```

覆盖：OpenAPI→草稿的 id/kind/参数/统计、bridge 模板的 TS 语法与 dispatch 分支、
草稿过 `validateSpec` 且能被 `generate` 消费、CLI 端到端产物。
