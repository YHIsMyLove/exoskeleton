/**
 * 换肤证据：组件样式不含硬编码颜色，全部走 theme.css 的 CSS 变量；
 * 只替换 theme.css 的变量块（模拟用户改主题），同一份 DOM 的 token 值随之变化。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// .vue 用 Vite 的 ?raw；.css 会被 Vite 的 CSS 插件接管（?raw 得到空串），所以走文件系统。
import shellSource from "./assistant/ExoAssistantShell.vue?raw";

const themePath = (): string => {
  const candidates = [
    ...(import.meta.url.startsWith("file:")
      ? [join(dirname(fileURLToPath(import.meta.url)), "theme.css")]
      : []),
    join(process.cwd(), "src/theme.css"),
    join(process.cwd(), "packages/ui-vue/src/theme.css"),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error(`找不到 theme.css，尝试过：${candidates.join(", ")}`);
  return found;
};

const themeCss = readFileSync(themePath(), "utf8");

const styleBlock = (): string => {
  const matched = /<style scoped>([\s\S]*?)<\/style>/.exec(shellSource);
  if (!matched?.[1]) throw new Error("ExoAssistantShell.vue 缺少 scoped style");
  return matched[1];
};

const tokensOf = (css: string): Map<string, string> => {
  const tokens = new Map<string, string>();
  for (const matched of css.matchAll(/(--exo-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens.set(matched[1] as string, (matched[2] as string).trim());
  }
  return tokens;
};

describe("theme.css 换肤", () => {
  it("theme.css 只有 token，没有组件布局规则", () => {
    const rules = themeCss.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    expect(rules.startsWith(".exo-assistant {")).toBe(true);
    // 除 .exo-assistant 的变量块外不应再有选择器
    expect((rules.match(/\{/g) ?? []).length).toBe(1);
    expect(tokensOf(themeCss).size).toBeGreaterThanOrEqual(10);
  });

  it("组件样式不硬编码颜色/圆角/间距，全部 var(--exo-*)", () => {
    const style = styleBlock();
    expect(style).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(style).not.toMatch(/\brgba?\(/i);
    expect(style).toContain("var(--exo-color-bg)");
    expect(style).toContain("var(--exo-color-primary)");
    expect(style).toContain("var(--exo-radius)");
  });

  it("只改变量块即可换肤：同一份 DOM 解析到新的 token 值", () => {
    const defaults = tokensOf(themeCss);
    const themed = themeCss
      .replace("--exo-color-bg: #0f1a22;", "--exo-color-bg: #0b1020;")
      .replace("--exo-color-primary: #f5b14c;", "--exo-color-primary: #e11d48;");

    const style = document.createElement("style");
    style.textContent = `${themed}\n.exo-assistant { background: var(--exo-color-bg); color: var(--exo-color-primary); }`;
    document.head.append(style);
    const root = document.createElement("div");
    root.className = "exo-assistant";
    document.body.append(root);

    const computed = getComputedStyle(root);
    expect(computed.getPropertyValue("--exo-color-bg").trim()).toBe("#0b1020");
    expect(computed.getPropertyValue("--exo-color-primary").trim()).toBe("#e11d48");
    // 未覆盖的 token 保持默认值
    expect(computed.getPropertyValue("--exo-color-text").trim()).toBe(
      defaults.get("--exo-color-text"),
    );

    root.remove();
    style.remove();
  });
});
