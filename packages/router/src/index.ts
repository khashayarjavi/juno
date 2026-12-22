/**
 * The router (layer L3; spec/architecture.md §6; Phase 1 Increment 1.6): the model catalogue, the routing rule and its
 * parameters. The package's public entry point (D-481).
 */
export { CLAUDE_SDK_UNATTENDED_ALLOWED, ROUTER_DEFAULT_ENGINE, ROUTER_DEFAULT_MODEL, ROUTER_DEFAULT_PROFILE, ROUTER_FALLBACK_POLICY, ROUTER_PARAMETERS, ROUTER_UNLISTED_CEILING, ROUTER_UNLISTED_CONTEXT } from "./parameters.js";
export { ATTENDED_ONLY_ENGINE, MODELS_SCHEMA_VERSION, type ModelCatalogue, ModelCatalogueError, type ModelChoice, type ModelProfile, type Route, type RouteContext, SHIPPED_MODELS, ceilingOf, choiceOf, contextOf, keyOf, loadModelCatalogue, modelRefusal, readModelCatalogue, route, routeRefusalText } from "./router.js";
