# 自定义能力描述标准（capability-spec）

极简的「前端能力描述标准」，借鉴 WebMCP 的字段思路（id / name / description / whenToUse / params / example），但不依赖它。
目的：让没有标准接口的前端能力，用一份 JSON 就能被 wiki 生成器与 MCP 工具发现并调用。

除下述 `loadSpec` / `validateSpec` 的旧式 spec 外，当前网关注册表（`EXO_REGISTRY_MODE=descriptor`）以 **descriptor 格式**为真源：在原有字段基础上增加 `source`、`sourceType`、`risk`（`read`/`write`/`destructive`）、`danger`、`approval` 等字段，由 `loadDescriptor` 校验并归一化为多来源注册表；旧式 spec 仍兼容，会按所在目录推导来源。

## 数据格式

```json
{
  "name": "<系统名>",
  "version": "1.0",
  "capabilities": [
    {
      "id": "zoom_in",
      "name": "放大地图",
      "domain": "view",
      "description": "把地图放大一级",
      "whenToUse": "用户想看清某个区域、说'放大''靠近'时",
      "params": [{ "name": "delta", "type": "number", "required": false, "description": "放大级数，默认1" }],
      "example": "放大一点"
    }
  ]
}
```

字段约束：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 全文件唯一，`^[a-z][a-z0-9_]*$`，与前端 `window.exoMap` 的键同名 |
| `name` | 是 | 人类可读名 |
| `domain` | 是 | 分组（view / layer / draw / nav / basemap…） |
| `description` | 是 | 能力做什么 |
| `whenToUse` | 是 | 何时该调用——小模型选工具主要看这条 |
| `params[].name` / `params[].type` | 是 | type 仅 `string` / `number` / `boolean` |
| `params[].required` / `params[].description` | 否 | 缺省视为非必填 |
| `example` | 否 | 一句自然语言示例 |

## 用法

```ts
import { loadSpec, validateSpec } from "@exoskeleton/capability-spec";

const result = loadSpec("apps/demo/capabilities/cesium/capabilities.json");
if (result.ok) console.log(result.spec.capabilities.length);
else console.error(result.errors);

// 只有原始值时可单独校验
validateSpec(someJson); // { ok, errors }
```

零运行时依赖（validate 手写，不引 zod：规则只有必填/唯一/枚举几条，zod 会带一个 12KB 依赖却没换来更少的代码）。
