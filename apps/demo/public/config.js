// 前端运行时配置：改完刷新页面即生效，不用重新构建。
// 两个字段都可省略；省略时按同源推断（单端口 gateway，ws://当前主机/bridge）。
window.__EXO_CONFIG__ = {
  // 地图页连能力桥的地址；省略 = ws(s)://当前主机/bridge（生产经 gateway 4097）。
  // mapWsUrl: "ws://127.0.0.1:8099",
  // 对话页调后端的地址；省略 = 同源（生产经 gateway 4097）。
  // apiBaseUrl: "http://127.0.0.1:4098",
  // 天地图浏览器端 Key：本地放在仓库根 .env.local 的 EXO_TDT_TK，由网关响应 /config.js 时注入；
  // 不要写进本文件或任何入库文件。缺省时三维底图回退内置网格。
  // tiandituTk: "请在 .env.local 配置 EXO_TDT_TK",
};
