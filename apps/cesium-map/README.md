# 能力地图（apps/cesium-map）

Cesium 渲染器的**能力适配位**：这里只放能力声明，不写页面代码。

## 现状

- 能力真源：[`capabilities.json`](./capabilities.json)（26 条，来自 `sjswzxyy` 现有能力声明，机械搬运，未改语义）。
- 实现 **待接**：目前没有 `src/`，没有依赖，没有可运行页面。
- 域分布：camera 6 / layer 6 / measure 4 / draw 4 / query 3 / data 3。

## 规矩

- **不在此处发明新能力**。要加能力，先在上游（`sjswzxyy` 能力层）定义并落地实现，再同步搬运过来。
- 参数 `type` 只允许 `string | number | boolean`；对象/数组结构写进 `description`。
- `id` 与上游一字不差，便于和实现侧一一对应。

## 生成自己的 wiki

`pnpm gen`（在 `apps/cesium-map` 下）→ 读 `./capabilities.json`，写到 `./.cap-wiki`（与 `apps/map` 的 wiki 互不覆盖；可用 `EXO_SPEC` / `EXO_WIKI_OUT` 覆盖默认路径）。

## Cesium 静态资源（不走 CDN）

页面用 `window.CESIUM_BASE_URL = "/cesium/"`，样式也是 `/cesium/Widgets/widgets.css`，全部本地相对路径。
部署/联调前把资源拷进去（`public/cesium` 已 gitignore，不入库）：

```bash
mkdir -p public/cesium && cp -r node_modules/cesium/Build/Cesium/{Workers,ThirdParty,Assets,Widgets} public/cesium/
```
