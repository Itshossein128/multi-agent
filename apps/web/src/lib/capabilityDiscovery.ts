import type {
  CustomCatalogEntry,
  CustomCatalogKind,
  DiscoverableBackendType,
  ModelCatalogResponse,
  ProviderCatalogResponse,
} from "@multi-agent/types";
import { scopedApiPath } from "./orgRoute";

export interface FetchModelsParams {
  type: DiscoverableBackendType;
  provider: string;
  baseUrl?: string;
  executable?: string;
  refresh?: boolean;
  signal?: AbortSignal;
}

export async function fetchProviderCapabilities(
  type: DiscoverableBackendType,
  options: { refresh?: boolean; signal?: AbortSignal } = {},
): Promise<ProviderCatalogResponse> {
  const params = new URLSearchParams({ type });
  if (options.refresh) params.set("refresh", "true");
  const url = scopedApiPath(`/api/execution/studio/agents/capabilities?${params.toString()}`);
  const res = await fetch(url, { signal: options.signal, cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Capability discovery failed (${res.status}).`);
  }
  return (await res.json()) as ProviderCatalogResponse;
}

export async function fetchModelCapabilities(
  input: FetchModelsParams,
): Promise<ModelCatalogResponse> {
  const params = new URLSearchParams({
    type: input.type,
    provider: input.provider,
  });
  if (input.baseUrl?.trim()) params.set("baseUrl", input.baseUrl.trim());
  if (input.executable?.trim()) params.set("executable", input.executable.trim());
  if (input.refresh) params.set("refresh", "true");
  const url = scopedApiPath(`/api/execution/studio/agents/models?${params.toString()}`);
  const res = await fetch(url, { signal: input.signal, cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Model discovery failed (${res.status}).`);
  }
  return (await res.json()) as ModelCatalogResponse;
}

export async function saveCustomCatalogEntry(input: {
  kind: CustomCatalogKind;
  provider?: string;
  value: string;
}): Promise<CustomCatalogEntry> {
  const url = scopedApiPath("/api/execution/studio/agents/catalog/custom");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string; message?: string };
    throw new Error(body.error ?? body.message ?? `Could not save custom entry (${res.status}).`);
  }
  return (await res.json()) as CustomCatalogEntry;
}

export function debounceMs<T extends unknown[]>(
  fn: (...args: T) => void,
  delayMs: number,
): { call: (...args: T) => void; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    call: (...args: T) => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        fn(...args);
      }, delayMs);
    },
    cancel: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}
