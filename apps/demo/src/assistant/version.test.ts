/**
 * 版本锁：AG-UI 客户端只在 @ag-ui/client / @ag-ui/core 1.0.5 上验证过。
 * 升级必须重跑页面对话/审批用例。
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const versionOf = (name: string): string =>
  (require(`${name}/package.json`) as { version: string }).version;

describe("Vue island 依赖版本", () => {
  it("@ag-ui/client 与 @ag-ui/core 精确锁定", () => {
    expect(versionOf("@ag-ui/client")).toBe("1.0.5");
    expect(versionOf("@ag-ui/core")).toBe("1.0.5");
  });
});
