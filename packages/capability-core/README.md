# capability-core

把 `capabilities.json`（S1 的 `@exoskeleton/capability-spec` 标准）生成与一期同构的分层 wiki 操作地图。
纯函数渲染在 `src/wiki.ts`，只有 `src/generate.ts` 碰文件系统。

## 用法

```bash
pnpm --filter @exoskeleton/capability-core gen -- \
  --spec apps/demo/capabilities/cesium/capabilities.json --out <输出目录>
```

## 产物

```
<out>/
├── SKILL.md                 命令式导航（≤2KB）
├── index.md                 域清单：| 域 | 能力数 | 什么时候进这里 |（≤2KB）
├── domains/<domain>.md      每域能力一行：- [<id>] <name> — <whenToUse>（≤2KB）
├── apis/<id>.md             单能力页（≤400 字）
└── _capability-index.json   {name, version, count, capabilities[]}，供 MCP 做 id 白名单
```

- 分域直接用 `capabilities[].domain`，不猜 path、不合并碎域。
- 域数与每域条数都按 `PAGE_SIZE=40` 分页，超预算时页尾给「下一页」指针。
- md 里出现的 id 与 `_capability-index.json` 的 id 集合由同一份 spec 派生，必然相等（有测试断言）。
- 输出目录非空且无产物标记时拒绝写入，避免误删用户目录。
