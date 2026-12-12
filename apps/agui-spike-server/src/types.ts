/** AG-UI 1.0 事件的最小类型子集：只声明本 spike 会发出的字段。 */
export type AguiEvent = {
  type: string;
  timestamp?: number;
  [key: string]: unknown;
};

export type CapabilityKind = "readonly" | "mutation" | "destructive" | "long_running";

export type Tier = "read" | "write" | "destructive";

export type Capability = {
  id: string;
  name: string;
  domain: string;
  description: string;
  whenToUse: string;
  params?: Array<{
    name: string;
    type: string;
    required?: boolean;
    description?: string;
    enum?: string[];
  }>;
  kind?: CapabilityKind;
  danger?: boolean;
};

export type CapabilitySpec = {
  name: string;
  version: string;
  capabilities: Capability[];
};

/** AG-UI RunAgentInput 里本 spike 用到的字段。 */
export type RunAgentInput = {
  threadId?: string;
  runId?: string;
  messages?: Array<{ role?: string; content?: unknown }>;
  resume?: Array<{
    interruptId?: string;
    status?: "resolved" | "cancelled";
    payload?: unknown;
  }>;
};
