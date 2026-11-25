export type ParamType = "string" | "number" | "boolean";

/** 能力性质；缺省视为 readonly。 */
export type CapabilityKind = "readonly" | "mutation" | "destructive" | "long_running";

export interface CapabilityParam {
  name: string;
  type: ParamType;
  required?: boolean;
  description?: string;
  /** 仅 string 参数：允许的取值集合，非空。 */
  enum?: string[];
}

export interface Capability {
  id: string;
  name: string;
  domain: string;
  description: string;
  whenToUse: string;
  params?: CapabilityParam[];
  example?: string;
  /** 能力性质；缺省按 readonly 处理。 */
  kind?: CapabilityKind;
  /** 该能力的超时毫秒数；缺省走全局。 */
  timeoutMs?: number;
  /** 依赖的其它能力 id，必须在本 spec 内存在。 */
  requires?: string[];
  /** 是否需要二次确认；与 kind 正交，显式策略优先。 */
  danger?: boolean;
  /** 回执形状的一句话说明，给模型看；只进详情页。 */
  returns?: string;
}

export interface CapabilitySpec {
  name: string;
  version: string;
  capabilities: Capability[];
}
