import { resolveInside } from "@exoskeleton/agent-server";
import { describe, expect, it } from "vitest";
import { classifyPath } from "./routing.js";

describe("gateway 单端口分流", () => {
  it("API、桥、地图页、对话页各走各的", () => {
    expect(classifyPath("/api/health")).toBe("api");
    expect(classifyPath("/api/events")).toBe("api");
    expect(classifyPath("/api")).toBe("api");
    expect(classifyPath("/bridge")).toBe("bridge");
    expect(classifyPath("/voice")).toBe("voice");
    expect(classifyPath("/map")).toBe("map");
    expect(classifyPath("/map/")).toBe("map");
    expect(classifyPath("/map/assets/index.js")).toBe("map");
    expect(classifyPath("/")).toBe("chat");
    expect(classifyPath("/assets/index.js")).toBe("chat");
    expect(classifyPath("/config.js")).toBe("chat");
  });

  it("相似前缀不会误判（/apix、/bridge/x、/mapx）", () => {
    expect(classifyPath("/apix")).toBe("chat");
    expect(classifyPath("/bridge/x")).toBe("chat");
    expect(classifyPath("/voice/x")).toBe("chat");
    expect(classifyPath("/mapx")).toBe("chat");
  });
});

describe("静态目录防穿越", () => {
  it("越界路径返回 null，正常子路径留在 root 内", () => {
    const root = "C:/srv/web/chat";
    expect(resolveInside(root, "/index.html")).not.toBeNull();
    expect(resolveInside(root, "/../secret")).toBeNull();
    expect(resolveInside(root, "/..%2fsecret")).toBeNull();
    expect(resolveInside(root, "/%E0%A4%A")).toBeNull();
  });
});
