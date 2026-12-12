/**
 * 版本锁：Vue 路径只在 @copilotkit/vue 2.0.0-rc.75 上验证过。
 * rc.76 依赖缺失（@copilotkit/markdown@2.0.0-rc.76 不存在），升级必须重跑页面对话/审批用例。
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const versionOf = (name: string): string =>
  (require(`${name}/package.json`) as { version: string }).version;

describe("Vue island 依赖版本", () => {
  it("@copilotkit/vue 与 @ag-ui/client 精确锁定", () => {
    expect(versionOf("@copilotkit/vue")).toBe("2.0.0-rc.75");
    expect(versionOf("@ag-ui/client")).toBe("1.0.5");
    expect(versionOf("@ag-ui/core")).toBe("1.0.5");
  });
});
