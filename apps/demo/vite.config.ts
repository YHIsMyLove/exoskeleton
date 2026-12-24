import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

/**
 * 统一 Demo：2D OpenLayers + 3D Cesium + 对话助手。
 * 生产由 gateway 在 / 托管；开发期 /api、/agui 与 /bridge 代理到 4097。
 */
export default defineConfig({
  plugins: [vue()],
  server: {
    host: "127.0.0.1",
    port: 5175,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:4097",
      "/agui": "http://127.0.0.1:4097",
      "/bridge": { target: "ws://127.0.0.1:4097", ws: true },
      "/voice": { target: "ws://127.0.0.1:4097", ws: true },
    },
  },
});
