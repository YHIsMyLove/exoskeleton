# 能力地图（apps/map）

OpenLayers 全屏地图 + 通过 `window.exoMap` 暴露 8 个纯函数能力 + WebSocket 桥客户端。
用途：验证「无标准的前端能力，通过 capabilities.json + wiki + MCP 能被小模型发现并真实调用」。

## 运行

```bash
pnpm --filter @exoskeleton/map dev   # http://localhost:5175
```

## 能力清单

见 [`capabilities.json`](./capabilities.json)。`window.exoMap` 的键与 `capabilities[].id` 完全一致：

`zoom_in` `zoom_out` `add_layer` `remove_layer` `draw_start` `draw_clear` `locate` `switch_basemap`

`pnpm check:capabilities`（仓库根）会校验这里的键、`capabilities.json`、生成的 wiki 与 system prompt 能力目录是否一致；漏项或改名残留直接失败。

每个函数签名 `(params?: Record<string, unknown>) => { ok, result?, message }`，参数名与 `params` 一致（如 `zoom_in({ delta: 2 })`）。

## WS 桥协议

页面启动即连 `ws://localhost:8099`，断线 2s 重连。服务端下发请求：

```json
{ "id": "t1", "name": "zoom_in", "params": { "delta": 2 } }
```

页面回传结果（`id` 原样带回）：

```json
{ "id": "t1", "ok": true, "result": { "zoom": 6 }, "message": "放大 2 级，当前 4 → 6" }
```

未知 `name` 不会抛错，回 `{ ok: false, message: "未知能力: xxx" }`。

## 底图

本机实测：OSM 瓦片超时、CartoDB 需 API key，因此默认 **ArcGIS World Street**（免 key、WGS84，与页面经纬度一致）。
可切到高德（免 key、中文，但 GCJ-02，坐标有数百米偏移）与 OSM（本机不可达，保留备选）。

## 侧栏日志

每次调用（AI 经 WS、人工点按钮、控制台直调）都追加一行，最新在最上：

```
[19:21:33] locate() → ok 定位到 116.391, 39.907
[19:21:26] zoom_in({"delta":2}) → ok 放大 2 级，当前 4 → 6
```
