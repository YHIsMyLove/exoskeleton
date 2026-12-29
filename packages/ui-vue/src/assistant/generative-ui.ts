/**
 * 生成式 UI catalog：官方 standardUI（长文本/表格/列表/卡片等）+ 地图组件覆写。
 * 不 fork 官方内盒：只通过 createGenerativeUI 的 overrides 换 Map 的渲染器，schema/描述不变。
 */
import { createGenerativeUI, type GenerativeUI, standardUI } from "@copilotkit/vue/generative-ui";
import ExoMapCard from "./ExoMapCard.vue";

export const EXO_GENERATIVE_UI_ID = "exoskeleton/map@1";

export const exoGenerativeUI: GenerativeUI = createGenerativeUI({
  id: EXO_GENERATIVE_UI_ID,
  extends: [standardUI],
  overrides: {
    Map: { component: ExoMapCard },
  },
  components: {},
});
