import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

/**
 * 单端口 gateway 下地图页挂在 /map/；开发期仍由 Vite 自己服务，
 * /api、/agui 与 /bridge 代理到 4097，行为与生产同源一致。
 */
export default defineConfig({
  base: "/map/",
  plugins: [vue()],
  server: {
    proxy: {
      "/api": "http://127.0.0.1:4097",
      "/agui": "http://127.0.0.1:4097",
      "/bridge": { target: "ws://127.0.0.1:4097", ws: true },
    },
  },
});
