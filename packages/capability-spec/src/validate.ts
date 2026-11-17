import type { ParamType } from "./types.js";

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const PARAM_TYPES: readonly ParamType[] = ["string", "number", "boolean"];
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
    if (item.params !== undefined) {
      if (!Array.isArray(item.params)) errors.push(`${at}.params 必须是数组`);
      else errors.push(...validateParams(item.params, at));
    }
  });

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
  });

  return errors;
}
