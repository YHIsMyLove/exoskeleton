/**
 * Vue island 挂载点：只有调用方动态 import 这个模块时，Vue 运行时才会进包。
 * 地图页本身仍是 vanilla TS，window.cesiumViewer / WS 桥不受影响。
 */
import { createApp } from "vue";
import AssistantPanel from "./AssistantPanel.vue";

export function mountAssistant(root: HTMLElement): void {
  root.hidden = false;
  createApp(AssistantPanel).mount(root);
}
