import { defineConfig } from "vite";

/** 对话页挂在 /；开发期把 /api 与 /bridge 代理到单端口 gateway（4097）。 */
export default defineConfig({
  server: {
    proxy: {
      "/api": "http://127.0.0.1:4097",
      "/bridge": { target: "ws://127.0.0.1:4097", ws: true },
    },
  },
});
