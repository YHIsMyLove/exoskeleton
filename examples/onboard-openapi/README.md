# OpenAPI 样例：工单服务

非地图的最小样本，专门用来验证 `exo onboard` 不靠现有 map 项目自证。5 个操作覆盖
查询/创建/详情/更新/删除，包含 tag、枚举、路径参数、`$ref` requestBody，并故意
缺几处参数描述和数组类型，用来观察 TODO 统计。

```bash
pnpm onboard examples/onboard-openapi --out /tmp/onboard-openapi
```
