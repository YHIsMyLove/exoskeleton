/**
 * 运行时配置注入：把只能来自本机 .env.local 的敏感配置（如天地图浏览器端 Key）
 * 在网关响应 /config.js 时追加到 window.__EXO_CONFIG__，不写进仓库与构建产物。
 */

/** 天地图浏览器端 Key 环境变量名；值只留在 .env.local / 部署环境。 */
export const TIANDITU_TK_ENV = "EXO_TDT_TK";

export type RuntimeConfigEnv = Record<string, string | undefined>;

/** 无 Key 时原样返回；有 Key 时在脚本末尾追加合并赋值。 */
export function injectRuntimeConfig(
  baseScript: string,
  env: RuntimeConfigEnv = process.env,
): string {
  const tk = (env[TIANDITU_TK_ENV] ?? "").trim();
  if (!tk) return baseScript;
  const overrides = JSON.stringify({ tiandituTk: tk });
  return `${baseScript.trimEnd()}\nwindow.__EXO_CONFIG__ = Object.assign(window.__EXO_CONFIG__ || {}, ${overrides});\n`;
}
