import { readFileSync } from "node:fs";
import type { CapabilitySpec } from "./types.js";
import { type ValidationResult, validateSpec } from "./validate.js";

export type {
  ApprovalMode,
  CapabilityDescriptor,
  CapabilityStatus,
  DescriptorCapability,
  DescriptorLoadResult,
  DescriptorSource,
  NormalizeOptions,
  RiskLevel,
  SourceType,
} from "./descriptor.js";
export {
  APPROVAL_MODES,
  approvalOf,
  CAPABILITY_STATUSES,
  DESCRIPTOR_VERSION,
  digestOfCapabilities,
  isDescriptor,
  kindOf,
  loadDescriptor,
  normalizeLegacySpec,
  RISK_LEVELS,
  riskOf,
  SOURCE_ID_RE,
  SOURCE_TYPES,
  statusOf,
  validateDescriptor,
} from "./descriptor.js";
export type {
  Capability,
  CapabilityKind,
  CapabilityParam,
  CapabilitySpec,
  ParamType,
} from "./types.js";
export type { ValidationResult } from "./validate.js";
export { validateSpec } from "./validate.js";

export type LoadResult =
  | { ok: true; spec: CapabilitySpec; errors: [] }
  | { ok: false; spec: null; errors: string[] };

/** 读 JSON 文件并校验；不抛异常，失败时通过 errors 返回原因。 */
export function loadSpec(path: string): LoadResult {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { ok: false, spec: null, errors: [`无法读取/解析 ${path}: ${(err as Error).message}`] };
  }
  const result: ValidationResult = validateSpec(raw);
  return result.ok
    ? { ok: true, spec: raw as CapabilitySpec, errors: [] }
    : { ok: false, spec: null, errors: result.errors };
}
