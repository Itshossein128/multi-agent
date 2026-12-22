import type {
  CustomCatalogEntry,
  DiscoverableBackendType,
  DiscoveredModel,
  DiscoveredProvider,
  DiscoveredReasoningEffort,
  ModelCatalogResponse,
  ProviderCatalogResponse,
} from "@multi-agent/types";
import { discoverApiModels, discoverApiProviders, type ApiDiscoveryFetch } from "./apiDiscovery";
import {
  discoverCliModels,
  discoverCliProviders,
  validateRequestedCliExecutable,
  type CliExecRunner,
} from "./cliDiscovery";
import { curatedReasoningEffortsFor } from "./curated";
import {
  discoverLocalModels,
  discoverLocalProviders,
  validateLocalOriginAllowed,
  type LocalDiscoveryFetch,
} from "./localDiscovery";

export {
  validateRequestedCliExecutable,
  validateLocalOriginAllowed,
  discoverCliProviders,
  discoverCliModels,
  discoverLocalProviders,
  discoverLocalModels,
  discoverApiProviders,
  discoverApiModels,
};

export interface CapabilityDiscoveryServiceOptions {
  env?: Readonly<Record<string, string | undefined>>;
  cacheTtlMs?: number;
  now?: () => number;
  cliRunner?: CliExecRunner;
  cliTimeoutMs?: number;
  cliMaxBuffer?: number;
  fetchImpl?: LocalDiscoveryFetch & ApiDiscoveryFetch;
  httpTimeoutMs?: number;
}

export interface DiscoverModelsInput {
  type: DiscoverableBackendType;
  provider: string;
  baseUrl?: string;
  executable?: string;
  refresh?: boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const DEFAULT_CACHE_TTL_MS = 60_000;

export class CapabilityDiscoveryService {
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cliRunner?: CliExecRunner;
  private readonly cliTimeoutMs?: number;
  private readonly cliMaxBuffer?: number;
  private readonly fetchImpl?: LocalDiscoveryFetch & ApiDiscoveryFetch;
  private readonly httpTimeoutMs?: number;

  private readonly providerCache = new Map<string, CacheEntry<ProviderCatalogResponse>>();
  private readonly modelCache = new Map<string, CacheEntry<ModelCatalogResponse>>();
  private readonly inFlightProviders = new Map<string, Promise<ProviderCatalogResponse>>();
  private readonly inFlightModels = new Map<string, Promise<ModelCatalogResponse>>();

  constructor(options: CapabilityDiscoveryServiceOptions = {}) {
    this.env = options.env ?? process.env;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.cliRunner = options.cliRunner;
    this.cliTimeoutMs = options.cliTimeoutMs;
    this.cliMaxBuffer = options.cliMaxBuffer;
    this.fetchImpl = options.fetchImpl;
    this.httpTimeoutMs = options.httpTimeoutMs;
  }

  async discoverProviders(type: DiscoverableBackendType, refresh = false): Promise<ProviderCatalogResponse> {
    const key = type;
    const now = this.now();
    if (!refresh) {
      const cached = this.providerCache.get(key);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }
      const inFlight = this.inFlightProviders.get(key);
      if (inFlight) return inFlight;
    }

    const promise = (async (): Promise<ProviderCatalogResponse> => {
      let providers: DiscoveredProvider[];
      if (type === "cli") {
        providers = discoverCliProviders({ env: this.env });
      } else if (type === "local") {
        providers = await discoverLocalProviders({
          env: this.env,
          fetchImpl: this.fetchImpl,
          timeoutMs: this.httpTimeoutMs,
        });
      } else {
        providers = discoverApiProviders({ env: this.env });
      }
      const response: ProviderCatalogResponse = { type, providers, message: null };
      this.providerCache.set(key, { value: response, expiresAt: this.now() + this.cacheTtlMs });
      return response;
    })().finally(() => {
      this.inFlightProviders.delete(key);
    });

    this.inFlightProviders.set(key, promise);
    return promise;
  }

  async discoverModels(input: DiscoverModelsInput): Promise<ModelCatalogResponse> {
    const provider = input.provider.trim().toLowerCase();
    const executable = input.executable?.trim() ?? "";
    const baseUrl = input.baseUrl?.trim() ?? "";
    const key = `${input.type}|${provider}|${executable}|${baseUrl}`;
    const now = this.now();

    if (!input.refresh) {
      const cached = this.modelCache.get(key);
      if (cached && cached.expiresAt > now) {
        return cached.value;
      }
      const inFlight = this.inFlightModels.get(key);
      if (inFlight) return inFlight;
    }

    const promise = (async (): Promise<ModelCatalogResponse> => {
      let response: ModelCatalogResponse;
      const fetchedAt = new Date(this.now()).toISOString();

      if (input.type === "cli") {
        const result = await discoverCliModels(provider, executable || undefined, {
          env: this.env,
          runner: this.cliRunner,
          timeoutMs: this.cliTimeoutMs,
          maxBuffer: this.cliMaxBuffer,
        });
        response = {
          type: "cli",
          provider,
          models: result.models,
          reasoningEfforts: result.reasoningEfforts,
          source: result.source,
          message: result.message,
          fetchedAt,
        };
      } else if (input.type === "local") {
        const result = await discoverLocalModels(provider, baseUrl || undefined, {
          env: this.env,
          fetchImpl: this.fetchImpl,
          timeoutMs: this.httpTimeoutMs,
        });
        response = {
          type: "local",
          provider,
          models: result.models,
          reasoningEfforts: curatedReasoningEffortsFor("local", provider),
          source: result.source,
          message: result.message,
          fetchedAt,
        };
      } else {
        const result = await discoverApiModels(provider, {
          env: this.env,
          fetchImpl: this.fetchImpl,
          timeoutMs: this.httpTimeoutMs,
        });
        const efforts = curatedReasoningEffortsFor("api", provider);
        response = {
          type: "api",
          provider,
          models: result.models,
          reasoningEfforts: efforts,
          source: result.source,
          message: result.message,
          fetchedAt,
        };
      }

      this.modelCache.set(key, { value: response, expiresAt: this.now() + this.cacheTtlMs });
      return response;
    })().finally(() => {
      this.inFlightModels.delete(key);
    });

    this.inFlightModels.set(key, promise);
    return promise;
  }

  clearCache(): void {
    this.providerCache.clear();
    this.modelCache.clear();
  }
}

/**
 * Merge org-scoped manual catalog entries into a provider catalog response.
 * Duplicate IDs prefer the existing (live/curated) entry.
 */
export function mergeCustomProviders(
  catalog: ProviderCatalogResponse,
  entries: CustomCatalogEntry[],
): ProviderCatalogResponse {
  const seen = new Set(catalog.providers.map((p) => p.id.toLowerCase()));
  const extras: DiscoveredProvider[] = [];
  for (const entry of entries) {
    if (entry.kind !== "provider") continue;
    const key = entry.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    extras.push({
      id: entry.value,
      label: entry.value,
      backendType: catalog.type,
      available: true,
      source: "manual",
    });
  }
  if (extras.length === 0) return catalog;
  return { ...catalog, providers: [...catalog.providers, ...extras] };
}

/**
 * Merge org-scoped manual catalog entries into a model catalog response.
 * Duplicate IDs prefer the existing (live/curated) entry.
 */
export function mergeCustomModels(
  catalog: ModelCatalogResponse,
  entries: CustomCatalogEntry[],
): ModelCatalogResponse {
  const providerLower = catalog.provider.toLowerCase();
  const seenModels = new Set(catalog.models.map((m) => m.id.toLowerCase()));
  const seenEfforts = new Set(catalog.reasoningEfforts.map((e) => e.value.toLowerCase()));
  const extraModels: DiscoveredModel[] = [];
  const extraEfforts: DiscoveredReasoningEffort[] = [];

  for (const entry of entries) {
    if (entry.provider && entry.provider.toLowerCase() !== providerLower) continue;
    if (entry.kind === "model") {
      const key = entry.value.toLowerCase();
      if (seenModels.has(key)) continue;
      seenModels.add(key);
      extraModels.push({ id: entry.value, source: "manual" });
    } else if (entry.kind === "reasoningEffort") {
      const key = entry.value.toLowerCase();
      if (seenEfforts.has(key)) continue;
      seenEfforts.add(key);
      extraEfforts.push({ value: entry.value, source: "manual" });
    }
  }

  if (extraModels.length === 0 && extraEfforts.length === 0) return catalog;
  return {
    ...catalog,
    models: [...catalog.models, ...extraModels],
    reasoningEfforts: [...catalog.reasoningEfforts, ...extraEfforts],
    source: catalog.source === "live" ? "mixed" : catalog.source,
  };
}
