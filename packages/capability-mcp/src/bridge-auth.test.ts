import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { type LiveBridge, startBridge } from "./bridge.js";
import { ConfigError, loadConfig } from "./config.js";

const TOKEN = "s3cret-token-42";

type HandshakeResult = { ok: true; socket: WebSocket } | { ok: false; status: number | undefined };

/** 浏览器式握手：Origin 与令牌都从握手请求带过去；拒绝时拿 HTTP 状态码。 */
async function handshake(
  port: number,
  options: { origin?: string; token?: string } = {},
): Promise<HandshakeResult> {
  const query = options.token === undefined ? "" : `?token=${encodeURIComponent(options.token)}`;
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`, { origin: options.origin });
  // 被拒后 ws 会再发一个 error 事件，先挂监听避免未处理异常
  socket.on("error", () => {});
  return new Promise((resolve) => {
    socket.once("open", () => resolve({ ok: true, socket }));
    socket.once("unexpected-response", (_req, res) => {
      res.resume();
      resolve({ ok: false, status: res.statusCode });
    });
  });
}

/** 让出两个 macrotask，确保 hello 已被处理。 */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

let bridge: LiveBridge | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await bridge?.close();
  bridge = undefined;
});

describe("能力桥 WS 握手鉴权", () => {
  it("本机同源页面默认免令牌可连，hello 与调用链路照旧", async () => {
    bridge = await startBridge(0, 5000);
    const result = await handshake(bridge.port, { origin: "http://localhost:5176" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const socket = result.socket;
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as { id?: string; name?: string };
      if (typeof message.name !== "string" || message.id === undefined) return;
      socket.send(JSON.stringify({ id: message.id, ok: true, result: { from: "page" } }));
    });
    socket.send(
      JSON.stringify({ type: "hello", role: "page", app: "map", capabilities: [], visible: true }),
    );
    await tick();
    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "page" });
    socket.terminate();
  });

  it("非白名单 Origin 在握手阶段被拒（403）", async () => {
    bridge = await startBridge(0, 5000);
    expect(await handshake(bridge.port, { origin: "http://evil.example" })).toEqual({
      ok: false,
      status: 403,
    });
  });

  it("缺令牌/错令牌被拒（401），正确令牌放行", async () => {
    bridge = await startBridge(0, 5000, { requireToken: true, token: TOKEN });
    expect(await handshake(bridge.port)).toMatchObject({ ok: false, status: 401 });
    expect(await handshake(bridge.port, { token: "wrong-token" })).toMatchObject({
      ok: false,
      status: 401,
    });
    const result = await handshake(bridge.port, { origin: "http://127.0.0.1:5176", token: TOKEN });
    expect(result.ok).toBe(true);
    if (result.ok) result.socket.terminate();
  });

  it("显式白名单 + 正确令牌通过；白名单外的本机来源也被拒", async () => {
    bridge = await startBridge(0, 5000, {
      requireToken: true,
      token: TOKEN,
      allowedOrigins: ["http://cesium.example"],
    });
    expect(
      await handshake(bridge.port, { origin: "http://localhost:5176", token: TOKEN }),
    ).toMatchObject({ ok: false, status: 403 });
    const result = await handshake(bridge.port, {
      origin: "http://cesium.example",
      token: TOKEN,
    });
    expect(result.ok).toBe(true);
    if (result.ok) result.socket.terminate();
  });

  it("令牌不出现在日志与 stderr", async () => {
    const written: string[] = [];
    const collect = (...args: unknown[]): void => {
      written.push(args.map((arg) => String(arg)).join(" "));
    };
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    vi.spyOn(console, "log").mockImplementation(collect);
    vi.spyOn(console, "error").mockImplementation(collect);

    bridge = await startBridge(0, 5000, { requireToken: true, token: TOKEN });
    const ok = await handshake(bridge.port, { origin: "http://localhost:5176", token: TOKEN });
    expect(ok.ok).toBe(true);
    if (ok.ok) ok.socket.terminate();
    await handshake(bridge.port, { token: `${TOKEN}-wrong` });

    expect(written.join("\n")).not.toContain(TOKEN);
  });
});

describe("WS 鉴权配置", () => {
  it("非本机监听缺令牌拒绝启动；有令牌则强制鉴权", () => {
    expect(() => loadConfig({ EXO_WS_HOST: "0.0.0.0" })).toThrow(ConfigError);
    const config = loadConfig({ EXO_WS_HOST: "0.0.0.0", EXO_SERVER_API_KEY: TOKEN });
    expect(config.host).toBe("0.0.0.0");
    expect(config.requireToken).toBe(true);
    expect(config.token).toBe(TOKEN);
  });

  it("本机默认免令牌，监听地址回落到 EXO_HOST", () => {
    const config = loadConfig({ EXO_HOST: "localhost" });
    expect(config.host).toBe("localhost");
    expect(config.requireToken).toBe(false);
    expect(config.token).toBeUndefined();
  });

  it("EXO_WS_ORIGINS 逗号分隔并去空白；空值走默认策略", () => {
    expect(
      loadConfig({ EXO_WS_ORIGINS: " http://a.example , http://b.example " }).allowedOrigins,
    ).toEqual(["http://a.example", "http://b.example"]);
    expect(loadConfig({ EXO_WS_ORIGINS: " , " }).allowedOrigins).toBeUndefined();
  });
});
