import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

/**
 * ui-vue 以库形式发布：只打包组件与 composable，Vue 由宿主提供。
 * CSS 从 index.ts 引入，Vite 会抽成 dist/theme.css（package exports ./theme.css）。
 */
export default defineConfig({
  plugins: [vue()],
  build: {
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
      fileName: "index",
      cssFileName: "theme",
    },
    rollupOptions: {
      external: [
        "vue",
        "@copilotkit/vue",
        "@copilotkit/vue/generative-ui",
        "@exoskeleton/voice-core",
      ],
    },
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
  },
});
