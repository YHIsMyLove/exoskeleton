/**
 * descriptor 是 M2 的注册表真源：一个来源一份 JSON。
 * 旧的 `{name, version, capabilities}`（capabilities.json）不重写，
 * 由 normalizeLegacySpec 在加载时包装成 descriptor。
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Capability, CapabilityKind, CapabilitySpec } from "./types.js";
import { type ValidationResult, validateSpec } from "./validate.js";

export const DESCRIPTOR_VERSION = "1.0";
export const SOURCE_ID_RE = /^[a-z][a-z0-9_-]*$/;

export const SOURCE_TYPES = ["openapi", "frontend", "manual"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const RISK_LEVELS = ["read", "write", "destructive"] as const;
export type RiskLevel = (typeof RISK_LEVELS)[number];

export const APPROVAL_MODES = ["auto", "confirm", "deny"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export const CAPABILITY_STATUSES = ["active", "draft", "disabled"] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export interface DescriptorSource {
  id: string;
  type: SourceType;
  name?: string;
  version?: string;
  /** 规范化内容的 SHA-256；同 source 同版本不同 digest 视为冲突。 */
  digest?: string;
  origin?: string;
}

/** 能力级新字段全部可选：旧 capabilities.json 不写也能加载。 */
export interface DescriptorCapability extends Capability {
  risk?: RiskLevel;
  approval?: ApprovalMode;
  version?: string;
  status?: CapabilityStatus;
  /** 旧 id → 新 id；在同一来源内解析。 */
  aliasOf?: string;
  deprecated?: boolean;
}

export interface CapabilityDescriptor {
  descriptorVersion: string;
  source: DescriptorSource;
  capabilities: DescriptorCapability[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFilledString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * risk 是审批与审计的唯一等级源；旧文件没写时按 kind / danger 推导。
 * long_running 暂归 read（与 M3 口径一致）。
 */
export function riskOf(cap: Pick<DescriptorCapability, "risk" | "kind" | "danger">): RiskLevel {
  if (cap.risk !== undefined) return cap.risk;
  if (cap.danger === true) return "destructive";
  if (cap.kind === "destructive") return "destructive";
  if (cap.kind === "mutation") return "write";
  return "read";
}

/** read → auto；write/destructive → confirm；显式 approval 优先（可收紧）。 */
export function approvalOf(
  cap: Pick<DescriptorCapability, "approval" | "risk" | "kind" | "danger">,
): ApprovalMode {
  if (cap.approval !== undefined) return cap.approval;
  return riskOf(cap) === "read" ? "auto" : "confirm";
}

export function statusOf(cap: Pick<DescriptorCapability, "status">): CapabilityStatus {
  return cap.status ?? "active";
}

/** kind 是旧协议字段；缺省由 risk 推导，显式值优先（long_running 只能显式写）。 */
export function kindOf(
  cap: Pick<DescriptorCapability, "kind" | "risk" | "danger">,
): CapabilityKind {
  if (cap.kind !== undefined) return cap.kind;
  switch (riskOf(cap)) {
    case "destructive":
      return "destructive";
    case "write":
      return "mutation";
    default:
      return "readonly";
  }
}

/** 稳定序列化（对象键排序），保证同一内容在不同机器上 digest 一致。 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

export function digestOfCapabilities(capabilities: unknown): string {
  const text = JSON.stringify(canonical(capabilities));
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

/** 是否是 descriptor 形状（有 source 对象）；否则按旧 spec 处理。 */
export function isDescriptor(raw: unknown): raw is CapabilityDescriptor {
  return isObject(raw) && isObject(raw.source);
}

export function validateDescriptor(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObject(raw)) return { ok: false, errors: ["root 必须是对象"] };

  if (raw.descriptorVersion !== DESCRIPTOR_VERSION) {
    errors.push(`descriptorVersion 必须是 "${DESCRIPTOR_VERSION}"`);
  }

  if (!isObject(raw.source)) {
    errors.push("source 必填（对象）");
  } else {
    errors.push(...validateSource(raw.source));
  }

  if (!Array.isArray(raw.capabilities)) {
    errors.push("capabilities 必须是数组");
    return { ok: errors.length === 0, errors };
  }
  if (raw.capabilities.length === 0) {
    errors.push("capabilities 不能为空");
    return { ok: errors.length === 0, errors };
  }

  // 能力级沿用旧校验（必填字段/参数/kind/danger），再叠加 descriptor 新字段。
  const legacy = validateSpec({
    name: "descriptor",
    version: "1",
    capabilities: raw.capabilities,
  });
  errors.push(...legacy.errors);
  if (legacy.ok) errors.push(...validateDescriptorCapabilities(raw.capabilities));

  return { ok: errors.length === 0, errors };
}

function validateSource(source: Record<string, unknown>): string[] {
  const errors: string[] = [];
  if (!isFilledString(source.id) || !SOURCE_ID_RE.test(source.id)) {
    errors.push("source.id 必填且形如 ^[a-z][a-z0-9_-]*$");
  }
  if (!SOURCE_TYPES.includes(source.type as SourceType)) {
    errors.push(`source.type 非法: ${String(source.type)}（允许 ${SOURCE_TYPES.join("/")}）`);
  }
  for (const field of ["name", "version", "origin"] as const) {
    if (source[field] !== undefined && !isFilledString(source[field])) {
      errors.push(`source.${field} 必须是非空字符串`);
    }
  }
  if (source.digest !== undefined && !/^sha256:[0-9a-f]{64}$/.test(String(source.digest))) {
    errors.push("source.digest 必须是 sha256:<64 位小写十六进制>");
  }
  return errors;
}

function validateDescriptorCapabilities(items: unknown[]): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();

  items.forEach((item, i) => {
    const at = `capabilities[${i}]`;
    if (!isObject(item)) return;
    const cap = item as Record<string, unknown>;
    const id = typeof cap.id === "string" ? cap.id : "";
    if (id !== "") ids.add(id);

    if (cap.risk !== undefined && !RISK_LEVELS.includes(cap.risk as RiskLevel)) {
      errors.push(`${at}.risk 非法: ${String(cap.risk)}（允许 ${RISK_LEVELS.join("/")}）`);
    }
    if (cap.approval !== undefined && !APPROVAL_MODES.includes(cap.approval as ApprovalMode)) {
      errors.push(
        `${at}.approval 非法: ${String(cap.approval)}（允许 ${APPROVAL_MODES.join("/")}）`,
      );
    }
    if (cap.status !== undefined && !CAPABILITY_STATUSES.includes(cap.status as CapabilityStatus)) {
      errors.push(
        `${at}.status 非法: ${String(cap.status)}（允许 ${CAPABILITY_STATUSES.join("/")}）`,
      );
    }
    if (cap.version !== undefined && !isFilledString(cap.version)) {
      errors.push(`${at}.version 必须是非空字符串`);
    }
    if (cap.aliasOf !== undefined) {
      if (!isFilledString(cap.aliasOf)) errors.push(`${at}.aliasOf 必须是非空字符串`);
      else if (cap.aliasOf === id) errors.push(`${at}.aliasOf 不能指向自己`);
    }
    if (cap.deprecated !== undefined && typeof cap.deprecated !== "boolean") {
      errors.push(`${at}.deprecated 必须是布尔值`);
    }

    // 审批只能收紧：write/destructive 不能配 auto
    if ((cap.risk === "write" || cap.risk === "destructive") && cap.approval === "auto") {
      errors.push(`${at}.approval=auto 不能用于 risk=${String(cap.risk)}（只允许收紧）`);
    }
    if (cap.danger === true && cap.approval === "auto") {
      errors.push(`${at}.approval=auto 不能用于 danger=true 的能力`);
    }
    // kind 与 risk 自相矛盾（旧字段写错）
    if (cap.kind === "readonly" && (cap.risk === "write" || cap.risk === "destructive")) {
      errors.push(`${at}.kind="readonly" 与 risk=${String(cap.risk)} 冲突`);
    }
  });

  // 别名必须指向同一来源内存在的能力
  items.forEach((item, i) => {
    if (!isObject(item)) return;
    const alias = item.aliasOf;
    if (isFilledString(alias) && !ids.has(alias)) {
      errors.push(`capabilities[${i}].aliasOf 引用了不存在的能力: ${alias}`);
    }
  });

  return errors;
}

export type DescriptorLoadResult =
  | { ok: true; descriptor: CapabilityDescriptor; errors: [] }
  | { ok: false; descriptor: null; errors: string[] };

export interface NormalizeOptions {
  sourceId: string;
  sourceType?: SourceType;
  /** 覆盖 source.name；缺省用 spec.name。 */
  name?: string;
  version?: string;
  origin?: string;
}

/** 旧 spec → descriptor：补 descriptorVersion / source / digest，能力字段原样保留。 */
export function normalizeLegacySpec(raw: unknown, options: NormalizeOptions): DescriptorLoadResult {
  const errors: string[] = [];
  if (!SOURCE_ID_RE.test(options.sourceId)) {
    errors.push(`source.id 非法（应为 ^[a-z][a-z0-9_-]*$）：${options.sourceId}`);
  }
  const result = validateSpec(raw);
  if (!result.ok) return { ok: false, descriptor: null, errors: [...errors, ...result.errors] };
  if (errors.length > 0) return { ok: false, descriptor: null, errors };

  const spec = raw as CapabilitySpec;
  return {
    ok: true,
    errors: [],
    descriptor: {
      descriptorVersion: DESCRIPTOR_VERSION,
      source: {
        id: options.sourceId,
        type: options.sourceType ?? "manual",
        name: options.name ?? spec.name,
        version: options.version ?? spec.version,
        digest: digestOfCapabilities(spec.capabilities),
        ...(options.origin === undefined ? {} : { origin: options.origin }),
      },
      capabilities: spec.capabilities,
    },
  };
}

/** 读文件：descriptor 走新校验，旧 spec 自动按 legacy 包装（source.id 由调用方给）。 */
export function loadDescriptor(path: string, options: NormalizeOptions): DescriptorLoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, descriptor: null, errors: [`无法读取/解析 ${path}: ${reason}`] };
  }
  if (!isDescriptor(raw)) return normalizeLegacySpec(raw, { ...options, origin: path });

  const result = validateDescriptor(raw);
  return result.ok
    ? { ok: true, descriptor: raw, errors: [] }
    : { ok: false, descriptor: null, errors: result.errors };
}
