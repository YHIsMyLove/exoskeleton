import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

/** AG-UI 事件源地址；构建/启动时注入，默认本机 4099。 */
const aguiUrl = process.env.EXO_AGUI_URL ?? "http://127.0.0.1:4099/agui";

export default defineConfig({
  plugins: [vue()],
  define: {
    __EXO_AGUI_URL__: JSON.stringify(aguiUrl),
  },
});
