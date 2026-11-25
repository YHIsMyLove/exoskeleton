import { defineConfig } from "vite";

/**
 * EXO_BACKEND_BASE 在启动/构建时注入页面；默认空串＝同源（生产由 nginx 反代）。
 * 必须支持绝对地址，联调时直接指向桩服务或 32 上的后端。
 */
const backendBase = process.env.EXO_BACKEND_BASE ?? "";

export default defineConfig({
  define: {
    "import.meta.env.EXO_BACKEND_BASE": JSON.stringify(backendBase),
  },
});
