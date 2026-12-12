export type RouteKind = "api" | "bridge" | "map" | "chat";

/**
 * 单端口（M1）路径分流：
 * - `/api/*`：旧对话 API（health/chat/events/confirm）
 * - `/bridge`：能力桥 WebSocket upgrade
 * - `/map` 与 `/map/*`：地图页静态
 * - 其余：对话页静态（`/`、`/assets/*`、`/config.js` 等）
 */
export function classifyPath(pathname: string): RouteKind {
  if (pathname === "/bridge") return "bridge";
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api";
  if (pathname === "/map" || pathname.startsWith("/map/")) return "map";
  return "chat";
}
