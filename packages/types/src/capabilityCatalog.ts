export type CatalogSource = "live" | "curated" | "manual";

export type DiscoverableBackendType = "cli" | "api" | "local";

export type KnownReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export type ReasoningEffortValue = KnownReasoningEffort | (string & {});

export interface DiscoveredProvider {
  id: string;
  label?: string;
  backendType: DiscoverableBackendType;
  available: boolean;
  source: CatalogSource;
  /** Bare executable name only — never an absolute host path. */
  executable?: string;
  message?: string;
}

export interface DiscoveredModel {
  id: string;
  label?: string;
  reasoningEfforts?: string[];
  source: CatalogSource;
}

export interface DiscoveredReasoningEffort {
  value: string;
  label?: string;
  source: CatalogSource;
}

export interface ProviderCatalogResponse {
  type: DiscoverableBackendType;
  providers: DiscoveredProvider[];
  message?: string | null;
}

export interface ModelCatalogResponse {
  type: DiscoverableBackendType;
  provider: string;
  models: DiscoveredModel[];
  reasoningEfforts: DiscoveredReasoningEffort[];
  source: "live" | "curated" | "mixed";
  message?: string | null;
  fetchedAt: string;
}

export type CustomCatalogKind = "provider" | "model" | "reasoningEffort";

export interface CustomCatalogEntry {
  id: string;
  kind: CustomCatalogKind;
  provider?: string;
  value: string;
  createdAt?: string;
}

export const REASONING_EFFORT_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const PROVIDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Validates a reasoning effort string. Accepts built-in values and custom
 * bounded slugs without whitespace, leading dashes, or control characters.
 */
export function isValidReasoningEffortValue(value: unknown): value is string {
  return typeof value === "string" && REASONING_EFFORT_SLUG_PATTERN.test(value);
}

/**
 * Validates a provider ID (non-empty, max 128 chars, no whitespace/control chars).
 */
export function isValidProviderId(value: unknown): value is string {
  return typeof value === "string" && PROVIDER_ID_PATTERN.test(value);
}

/**
 * Validates a model ID (non-empty, max 128 chars, no whitespace or control chars).
 * Allows characters commonly found in model IDs such as `/`, `:`, `@`, `.`, `_`, `-`.
 */
export function isValidModelId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 128) return false;
  // Disallow whitespace and ASCII control characters (0x00-0x1F, 0x7F).
  return !/[\s\x00-\x1f\x7f]/.test(value);
}

export function isDiscoverableBackendType(value: unknown): value is DiscoverableBackendType {
  return value === "cli" || value === "api" || value === "local";
}

export function isCustomCatalogKind(value: unknown): value is CustomCatalogKind {
  return value === "provider" || value === "model" || value === "reasoningEffort";
}
