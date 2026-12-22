/**
 * Configuration and the Parameter Registry (layer L0; spec/architecture.md §5.1, §5.2; Phase 0 Increment 0.2;
 * D-483, D-484). The package's public entry point (D-481).
 */
export {
  type BooleanDefinition,
  CONFIG_LAYERS,
  type ConfigLayer,
  type EnumDefinition,
  GOVERNANCE_CLASSES,
  type Governance,
  type IntegerDefinition,
  type NumberDefinition,
  type NumericRange,
  type Parameter,
  type ParameterDefinition,
  ParameterDefinitionError,
  SOURCE_LAYERS,
  type SourceLayer,
  type ValueOf,
  defineParameter,
  definitionRefusal,
  inRange,
  isParameter,
  layerRefusal,
  rangeText,
  valueRefusal,
} from "./parameter.js";
export { ParameterRegistry } from "./registry.js";
export {
  DEFAULTS_SOURCE,
  EffectiveParameters,
  type LayerInput,
  type OperatorBounds,
  type Origin,
  ParameterReadError,
  type ParameterSnapshot,
  type Refusal,
  type Resolution,
  changedParameters,
  refusalText,
  resolveParameters,
} from "./resolve.js";
export { CONFIG_MIGRATIONS, CONFIG_SCHEMA_VERSION, type ParsedConfig, parseConfigText, readConfigFile } from "./file.js";
export { type JsoncResult, parseJsonc } from "./jsonc.js";
export { type Applied, ConfigRefusedError, type ParameterChange, ParameterStore } from "./store.js";
export { configSchema } from "./schema.js";
