export type { GenerateResult } from "./generate.js";
export { generate } from "./generate.js";
export type { CatalogOptions, PromptCatalog } from "./catalog.js";
export { buildPromptCatalog, renderCatalogEntry } from "./catalog.js";
export type {
  CapabilityHit,
  DirectoryMode,
  SearchEntry,
  SearchOptions,
} from "./search.js";
export { directoryMode, FLAT_DIRECTORY_MAX, searchCapabilities } from "./search.js";
export type { CapabilityDomain, CapabilityIndexEntry, CapabilityIndexFile } from "./wiki.js";
export {
  buildCapabilityIndex,
  CAPABILITY_MAX_CHARS,
  groupByDomain,
  PAGE_MAX_BYTES,
  PAGE_SIZE,
  renderCapability,
  renderDomain,
  renderFlatIndex,
  renderIndex,
  renderSkill,
} from "./wiki.js";
