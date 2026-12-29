/**
 * 运行时配置：打包后也能改（前提是构建时把本文件纳入）。
 * runtimeUrl 默认同源：gateway 的 CopilotKit runtime 入口，不要指向跨域地址。
 */
export const exoUiConfig = {
  runtimeUrl: "/agui",
  agentId: "exo",
  title: "地图助手",
};
