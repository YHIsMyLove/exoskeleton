# @exoskeleton/core

把 OpenAPI spec 变成可检索 wiki 的核心库：spec 解析、操作归一化、wiki 数据生成。

当前仅搬入 4 个可直接复用的模块（`openapi-parser`、`http-executor`、`auth-binder`、`response-handler`），wiki 生成器尚未实现。

## 生成导航树

```bash
pnpm --filter @exoskeleton/core gen -- --spec <openapi.json|yaml> --out <目录>
```

产物：`SKILL.md`（入口，≤2KB）、`index.md`（域清单）、`domains/*.md`（每页 ≤40 条，超出拆 `-2`）、`apis/<id>.md`（每份 ≤400 字）。分域三档降级：path 第一段 → 过大域退到第二段 → 再退到 tag（档位写在 `index.md` 末尾的 `分组方式：`）；单接口的顶层域并入 `misc`。
