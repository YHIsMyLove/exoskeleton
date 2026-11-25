export type { GenerateResult } from "./generate.js";
export { generate } from "./generate.js";
export type { CapabilityHit, SearchEntry, SearchOptions } from "./search.js";
export { searchCapabilities } from "./search.js";
export type { CapabilityDomain, CapabilityIndexEntry, CapabilityIndexFile } from "./wiki.js";
export {
  buildCapabilityIndex,
  CAPABILITY_MAX_CHARS,
  groupByDomain,
  PAGE_MAX_BYTES,
  PAGE_SIZE,
  renderCapability,
  renderDomain,
  renderIndex,
  renderSkill,
} from "./wiki.js";
