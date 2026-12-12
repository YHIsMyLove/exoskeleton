/**
 * 运行时配置：打包后也能改（前提是构建时把本文件纳入）。
 * endpoint 默认同源：gateway 的 CopilotKit runtime 路由，不要指向跨域地址。
 */
export const exoUiConfig = {
  endpoint: "/agui/agent/exo/run",
  locale: "zh-CN" as "zh-CN" | "en",
  title: "地图助手",
};
