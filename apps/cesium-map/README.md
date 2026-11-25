# 能力地图（apps/cesium-map）

Cesium 渲染器的**能力适配位**：这里只放能力声明，不写页面代码。

## 现状

- 能力真源：[`capabilities.json`](./capabilities.json)（29 条 = 26 条上游搬运 + 本轮 3 条 IO 能力）。
- 已实现 **15 条**并在 hello 自报：camera 6 / layer 6 / `layer_load` + `layer_unload` + `poi_search`。
- 其余（measure 4 / draw 4 / query 3 / data 3）待接。
- 域分布：camera 6 / layer 8 / poi 1 / measure 4 / draw 4 / query 3 / data 3。

## 新增 3 条 IO 能力（2026-11-25）

| id | kind | 后端 | 说明 |
| --- | --- | --- | --- |
| `layer_load` | mutation | `POST /api/t-base-layer-plan/layers` | 现拉图层树目录 → 按 `layerId` 找定义 → 影像加 `imageryLayers`、3DTiles 加 `scene.primitives`；不在目录 `INVALID_PARAMS`，后端挂了 `UPSTREAM_UNREACHABLE`，都不碰场景 |
| `layer_unload` | mutation | — | 按 `exoId` 从场景移除并 `destroy()`；不在场景 `INVALID_PARAMS` |
| `poi_search` | readonly | `POST /cimServer/cim/poi/findByName`（FormData `name/pageSize/current`） | 返回最多 5 条 `{name,lon,lat}` + 总命中数；0 条返回空数组，不编坐标；只给候选，定位仍由 `camera_fly_to` 完成 |

- `EXO_BACKEND_BASE`：后端基地址，默认空串＝同源（生产由 nginx 反代）；支持绝对地址，联调时直接指向桩服务或 32。由 `vite.config.ts` 在启动/构建时注入。
- 图层树每次 `layer_load` 现拉（启动时只是预取打日志），保证后端停了立刻报不可达，不拿缓存假装可用。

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
