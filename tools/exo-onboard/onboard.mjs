/**
 * OpenAPI 3 JSON → capabilities 草稿 + 页面 bridge 模板。
 * 纯函数，不碰文件系统；推断不出的字段写 TODO 并计入 stats。
 *
 * TODO（本 spike 未做）：OpenAPI YAML、TS 导出的 API 对象（如 apps/map 的 ExoApi）。
 */

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

/** OpenAPI 基础类型 → 能力参数类型；其余（array/object/未声明）暂降级为 string 并记 TODO。 */
const PARAM_TYPES = { integer: "number", number: "number", boolean: "boolean", string: "string" };

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/** 只解本地 $ref；解不到或成环时回退空 schema，交给调用方记 TODO。 */
const deref = (openapi, schema, seen = new Set()) => {
  if (!isObject(schema) || typeof schema.$ref !== "string") return isObject(schema) ? schema : {};
  if (seen.has(schema.$ref)) return {};
  seen.add(schema.$ref);
  const node = schema.$ref
    .replace(/^#\//, "")
    .split("/")
    .reduce((current, key) => (isObject(current) ? current[key] : undefined), openapi);
  return deref(openapi, node, seen);
};

const snake = (value) =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();

const idOf = (op, method, path) => {
  const operationId = text(op.operationId);
  const base = (operationId ? snake(operationId) : snake(`${method}_${path}`)) || "capability";
  // 校验器用 interface 字段名提取 id，必须以小写字母开头。
  return /^[a-z]/.test(base) ? base : `cap_${base}`;
};

const uniqueId = (used, base) => {
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}_${n}`;
  used.add(id);
  return id;
};

/** 统计口径：只算需要人或推断产生的能力字段；id 由路径派生，不计入。 */
const createStats = () => {
  const todos = [];
  let total = 0;
  let inferred = 0;
  return {
    mark(capId, field, done) {
      total += 1;
      if (done) inferred += 1;
      else todos.push(`${capId}.${field}`);
    },
    result() {
      return {
        total,
        inferred,
        todo: todos.length,
        inferredRatio: total === 0 ? 0 : Math.round((inferred / total) * 1000) / 1000,
        todos,
      };
    },
  };
};

const addParam = (params, seen, name, schema, required, description, capId, stats) => {
  if (seen.has(name)) return;
  seen.add(name);
  const rawType = schema.type;
  const type = PARAM_TYPES[rawType];
  const typeNote = type ? undefined : `TODO: OpenAPI 类型 ${rawType ?? "未声明"} 未映射，暂用 string`;
  const param = {
    name,
    type: type ?? "string",
    required,
    description: [description, typeNote].filter(Boolean).join("；") || "TODO: 补充参数说明",
  };
  if (Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.every((v) => typeof v === "string")) {
    param.enum = schema.enum;
  }
  if (!required) delete param.required;
  stats.mark(capId, `params.${name}.type`, Boolean(type));
  stats.mark(capId, `params.${name}.description`, Boolean(description));
  params.push(param);
};

const buildParams = (openapi, sharedParams, operation, requestBody, capId, stats) => {
  const params = [];
  const seen = new Set();
  // operation 级参数优先于 path 级（OpenAPI 允许 operation 覆盖同名参数）。
  const declared = [...(Array.isArray(operation.parameters) ? operation.parameters : []), ...sharedParams];
  for (const raw of declared) {
    const param = deref(openapi, raw);
    if (!isObject(param) || typeof param.name !== "string") continue;
    // header/cookie 不暴露给能力层：能力参数只映射 path/query/body。
    if (param.in !== "path" && param.in !== "query") continue;
    const schema = deref(openapi, param.schema);
    addParam(
      params,
      seen,
      param.name,
      schema,
      param.required === true,
      text(param.description),
      capId,
      stats,
    );
  }

  const body = deref(openapi, requestBody);
  const json = isObject(body.content) ? body.content["application/json"] : undefined;
  const schema = deref(openapi, json?.schema);
  const requiredFields = new Set(Array.isArray(schema.required) ? schema.required : []);
  if (isObject(schema.properties)) {
    for (const [name, rawSchema] of Object.entries(schema.properties)) {
      const property = deref(openapi, rawSchema);
      addParam(
        params,
        seen,
        name,
        property,
        body.required !== false && requiredFields.has(name),
        text(property.description),
        capId,
        stats,
      );
    }
  }
  return params;
};

/**
 * 生成草稿。routes 记录 id → method/path，供 bridge 模板使用。
 * @returns {{ spec: object, stats: object, routes: Record<string, {method: string, path: string}> }}
 */
export function buildSpec(openapi) {
  if (!isObject(openapi) || typeof openapi.openapi !== "string" || !isObject(openapi.paths)) {
    throw new Error("不是 OpenAPI 3 JSON：缺少 openapi/paths（Swagger 2.0 与 YAML 暂不支持）");
  }
  const info = isObject(openapi.info) ? openapi.info : {};
  const specName = text(info.title);
  const specVersion = text(info.version);
  const used = new Set();
  const stats = createStats();
  const routes = {};
  const capabilities = [];

  stats.mark("spec", "name", Boolean(specName));
  stats.mark("spec", "version", Boolean(specVersion));

  for (const [path, pathItem] of Object.entries(openapi.paths)) {
    if (!isObject(pathItem)) continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!isObject(operation)) continue;

      const id = uniqueId(used, idOf(operation, method, path));
      const summary = text(operation.summary);
      const description = text(operation.description) ?? summary;
      const domain = Array.isArray(operation.tags) ? text(operation.tags[0]) : undefined;
      const whenToUse = summary ? `用户想「${summary}」时` : "TODO: 补充触发场景";

      stats.mark(id, "name", Boolean(summary));
      stats.mark(id, "domain", Boolean(domain));
      stats.mark(id, "description", Boolean(description));
      stats.mark(id, "whenToUse", Boolean(summary));
      // kind 由 HTTP 方法推断，保守：DELETE 视为 destructive，其余非 GET 为 mutation。
      stats.mark(id, "kind", true);

      capabilities.push({
        id,
        name: summary ?? text(operation.operationId) ?? `${method.toUpperCase()} ${path}`,
        domain: domain ?? "default",
        description: description ?? "TODO: 补充能力说明",
        whenToUse,
        kind: method === "get" ? "readonly" : method === "delete" ? "destructive" : "mutation",
        params: buildParams(openapi, sharedParams, operation, operation.requestBody, id, stats),
      });
      routes[id] = { method: method.toUpperCase(), path };
    }
  }

  if (capabilities.length === 0) throw new Error("OpenAPI 里没有可用的操作（GET/POST/PUT/PATCH/DELETE）");
  const servers = Array.isArray(openapi.servers) ? openapi.servers : [];
  return {
    spec: {
      name: specName ?? "TODO: 项目名",
      version: specVersion ?? "0.0.0",
      capabilities,
    },
    stats: stats.result(),
    routes,
    baseUrl: text(isObject(servers[0]) ? servers[0].url : undefined) ?? "TODO: 改成实际后端地址",
  };
}

/**
 * 页面 bridge 适配器模板：hello 自报 + dispatch 骨架 + 通用 HTTP 调用。
 * 生成物故意保留 TODO：真实项目多半要换成页面内已有函数，而不是直接 fetch。
 */
export function renderBridge({ app, spec, routes, baseUrl, source }) {
  const hello = spec.capabilities
    .map((capability) => `  { id: ${JSON.stringify(capability.id)}, kind: ${JSON.stringify(capability.kind)} },`)
    .join("\n");
  const interfaceKeys = spec.capabilities
    .map((capability) => `  ${capability.id}: CapabilityFn;`)
    .join("\n");
  const implementations = spec.capabilities
    .map(
      (capability) =>
        `  ${capability.id}: (params) => callApi(${JSON.stringify(routes[capability.id].method)}, ${JSON.stringify(routes[capability.id].path)}, params),`,
    )
    .join("\n");

  return `/**
 * 由 \`exo onboard\` 从 ${source} 生成的页面 bridge 适配器骨架。
 * 能力 ${spec.capabilities.length} 条；所有 TODO 必须人工确认后再接入。
 */
export interface CapabilityReply {
  ok: boolean;
  result?: unknown;
  code?: string;
  message?: string;
}

export type CapabilityFn = (params: Record<string, unknown>) => Promise<CapabilityReply>;

const APP = ${JSON.stringify(app)}; // TODO: 与 bridge 侧 app 配置保持一致
const WS_URL = "ws://127.0.0.1:8099"; // TODO: 改成实际能力桥地址
const BASE_URL = ${JSON.stringify(baseUrl)};

/** 键必须与 capabilities.json 的 id 一致；check:capabilities 从这个接口提取。 */
export interface OnboardCapabilities {
${interfaceKeys}
}

const implementations: OnboardCapabilities = {
${implementations}
};

const HELLO_CAPABILITIES = [
${hello}
];

const SAFE_METHODS = new Set(["GET", "DELETE"]);

/** 路径参数填进 URL；GET/DELETE 其余参数进 query，其余方法进 JSON body。 */
async function callApi(
  method: string,
  path: string,
  params: Record<string, unknown>,
): Promise<CapabilityReply> {
  const rest: Record<string, unknown> = { ...params };
  const filled = path.replace(/\\{(\\w+)\\}/g, (_match: string, key: string) => {
    const value = rest[key];
    delete rest[key];
    return encodeURIComponent(String(value));
  });
  const query = new URLSearchParams();
  if (SAFE_METHODS.has(method)) {
    for (const [key, value] of Object.entries(rest)) query.set(key, String(value));
  }
  const suffix = query.size > 0 ? "?" + query.toString() : "";
  const url = BASE_URL.replace(/\\/$/, "") + filled + suffix;
  try {
    const response = await fetch(url, {
      method,
      headers: SAFE_METHODS.has(method) ? undefined : { "content-type": "application/json" },
      body: SAFE_METHODS.has(method) ? undefined : JSON.stringify(rest),
    });
    const body = await response.text();
    let result: unknown = body;
    try {
      result = JSON.parse(body);
    } catch {
      // 非 JSON 响应原样返回
    }
    return response.ok
      ? { ok: true, result }
      : { ok: false, code: "HTTP_" + response.status, message: body.slice(0, 200) };
  } catch (error: unknown) {
    return {
      ok: false,
      code: "NETWORK",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function dispatch(name: string, params: Record<string, unknown>): Promise<CapabilityReply> {
  const fn = implementations[name as keyof OnboardCapabilities];
  return fn ? fn(params) : { ok: false, code: "UNKNOWN_CAPABILITY", message: "未知能力: " + name };
}

/** 连能力桥、hello 自报、按 id 分发；重连策略与 apps/cesium-map/src/client.ts 一致。 */
export function connectBridge(): void {
  const connect = (): void => {
    const ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "hello", role: "page", app: APP, capabilities: HELLO_CAPABILITIES }));
    };
    ws.onclose = () => setTimeout(connect, 2000);
    ws.onerror = () => ws.close();
    ws.onmessage = async (event) => {
      let message: { id?: string | number; name?: string; params?: unknown; type?: string };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type !== undefined || typeof message.name !== "string" || message.id === undefined) return;
      const params = typeof message.params === "object" && message.params !== null
        ? (message.params as Record<string, unknown>)
        : {};
      const reply = await dispatch(message.name, params);
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: message.id, ...reply }));
    };
  };
  connect();
}
`;
}
