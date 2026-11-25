import type { CapabilityKind, ParamType } from "./types.js";

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const PARAM_TYPES: readonly ParamType[] = ["string", "number", "boolean"];
const CAPABILITY_KINDS: readonly CapabilityKind[] = [
  "readonly",
  "mutation",
  "destructive",
  "long_running",
];
const REQUIRED_CAPABILITY_FIELDS = ["id", "name", "domain", "description", "whenToUse"] as const;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFilledString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** 校验 capabilities.json 的结构；纯函数，不抛异常。 */
export function validateSpec(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isObject(raw)) return { ok: false, errors: ["root 必须是对象"] };

  if (!isFilledString(raw.name)) errors.push("name 必填");
  if (!isFilledString(raw.version)) errors.push("version 必填");
  if (!Array.isArray(raw.capabilities)) errors.push("capabilities 必须是数组");
  else if (raw.capabilities.length === 0) errors.push("capabilities 不能为空");
  else errors.push(...validateCapabilities(raw.capabilities));

  return { ok: errors.length === 0, errors };
}

function validateCapabilities(items: unknown[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const requiresRefs: Array<{ at: string; requires: string[] }> = [];

  items.forEach((item, i) => {
    const at = `capabilities[${i}]`;
    if (!isObject(item)) {
      errors.push(`${at} 必须是对象`);
      return;
    }
    for (const field of REQUIRED_CAPABILITY_FIELDS) {
      if (!isFilledString(item[field])) errors.push(`${at}.${field} 必填`);
    }
    if (isFilledString(item.id)) {
      if (seen.has(item.id)) errors.push(`${at}.id 重复: ${item.id}`);
      seen.add(item.id);
    }
    errors.push(...validateCapabilityPolicy(item, at));
    if (item.requires !== undefined) {
      if (Array.isArray(item.requires) && item.requires.every((id) => isFilledString(id))) {
        requiresRefs.push({ at, requires: item.requires });
      } else {
        errors.push(`${at}.requires 必须是字符串数组`);
      }
    }
    if (item.params !== undefined) {
      if (!Array.isArray(item.params)) errors.push(`${at}.params 必须是数组`);
      else errors.push(...validateParams(item.params, at));
    }
  });

  // 单文件 spec：requires 只能指向本 spec 内的能力；跨文件引用无从校验，直接跳过
  for (const { at, requires } of requiresRefs) {
    for (const id of requires) {
      if (!seen.has(id)) errors.push(`${at}.requires 引用了不存在的能力: ${id}`);
    }
  }

  return errors;
}

/** 策略字段：kind / timeoutMs / danger / returns，全部可选。 */
function validateCapabilityPolicy(item: Record<string, unknown>, at: string): string[] {
  const errors: string[] = [];
  if (item.kind !== undefined && !CAPABILITY_KINDS.includes(item.kind as CapabilityKind)) {
    errors.push(`${at}.kind 非法: ${String(item.kind)}（允许 ${CAPABILITY_KINDS.join("/")}）`);
  }
  if (
    item.timeoutMs !== undefined &&
    !(typeof item.timeoutMs === "number" && Number.isInteger(item.timeoutMs) && item.timeoutMs > 0)
  ) {
    errors.push(`${at}.timeoutMs 必须是正整数（毫秒）`);
  }
  if (item.danger !== undefined && typeof item.danger !== "boolean") {
    errors.push(`${at}.danger 必须是布尔值`);
  }
  // 跨字段：只读却标危险自相矛盾，说明 spec 写错了，直接拦
  if (item.kind === "readonly" && item.danger === true) {
    errors.push(`${at}.danger=true 与 kind:"readonly" 冲突（只读操作不该要求二次确认）`);
  }
  if (item.returns !== undefined && !isFilledString(item.returns)) {
    errors.push(`${at}.returns 必须是非空字符串`);
  }
  return errors;
}

function validateParams(params: unknown[], at: string): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();

  params.forEach((param, i) => {
    const pos = `${at}.params[${i}]`;
    if (!isObject(param)) {
      errors.push(`${pos} 必须是对象`);
      return;
    }
    if (!isFilledString(param.name)) errors.push(`${pos}.name 必填`);
    else if (seen.has(param.name)) errors.push(`${pos}.name 重复: ${param.name}`);
    else seen.add(param.name);

    if (!PARAM_TYPES.includes(param.type as ParamType)) {
      errors.push(`${pos}.type 非法: ${String(param.type)}（允许 ${PARAM_TYPES.join("/")}）`);
    }
    if (param.enum !== undefined) {
      if (
        !Array.isArray(param.enum) ||
        param.enum.length === 0 ||
        !param.enum.every(isFilledString)
      ) {
        errors.push(`${pos}.enum 必须是非空字符串数组`);
      } else if (param.type !== "string") {
        errors.push(`${pos}.enum 只允许用于 string 参数`);
      }
    }
  });

  return errors;
}
