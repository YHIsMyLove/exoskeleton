export type ParamType = "string" | "number" | "boolean";

export interface CapabilityParam {
  name: string;
  type: ParamType;
  required?: boolean;
  description?: string;
}

export interface Capability {
  id: string;
  name: string;
  domain: string;
  description: string;
  whenToUse: string;
  params?: CapabilityParam[];
  example?: string;
}

export interface CapabilitySpec {
  name: string;
  version: string;
  capabilities: Capability[];
}
