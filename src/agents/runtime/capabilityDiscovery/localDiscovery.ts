import type { DiscoveredModel, DiscoveredProvider } from "@multi-agent/types";
import { localRuntimePolicyFromEnvironment } from "../localAgentExecutor";
import { curatedModelsFor, KNOWN_LOCAL_PROVIDERS } from "./curated";
import { parseLmStudioModels, parseOllamaTags } from "./parsers";

export type LocalDiscoveryFetch = typeof fetch;

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_LMSTUDIO_BASE_URL = "http://127.0.0.1:1234";
const DEFAULT_LOCAL_TIMEOUT_MS = 3000;

export interface LocalDiscoveryOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: LocalDiscoveryFetch;
  timeoutMs?: number;
}

export function defaultLocalBaseUrl(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  if (normalized === "ollama") return DEFAULT_OLLAMA_BASE_URL;
  if (normalized === "lmstudio") return DEFAULT_LMSTUDIO_BASE_URL;
  return DEFAULT_LMSTUDIO_BASE_URL;
}

export function validateLocalOriginAllowed(
  baseUrl: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { ok: true; url: URL } | { ok: false; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return { ok: false, message: "Local base URL is invalid." };
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, message: "Local base URL must be an HTTP(S) URL without credentials, query parameters, or fragments." };
  }
  const policy = localRuntimePolicyFromEnvironment(env);
  if (!policy.allowedOrigins.includes(parsed.origin)) {
    return { ok: false, message: "Local base URL origin is not allowed by server configuration." };
  }
  return { ok: true, url: parsed };
}

export async function discoverLocalProviders(options: LocalDiscoveryOptions = {}): Promise<DiscoveredProvider[]> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_TIMEOUT_MS;
  const policy = localRuntimePolicyFromEnvironment(env);

  return Promise.all(
    KNOWN_LOCAL_PROVIDERS.map(async ({ id, label }): Promise<DiscoveredProvider> => {
      const baseUrl = defaultLocalBaseUrl(id);
      const origin = new URL(baseUrl).origin;
      if (!policy.allowedOrigins.includes(origin)) {
        return {
          id,
          label,
          backendType: "local",
          available: false,
          source: "curated",
          message: "Default local endpoint origin is not in the server allowlist.",
        };
      }
      const endpoint = id === "ollama" ? new URL("/api/tags", baseUrl) : new URL("/v1/models", baseUrl);
      try {
        const res = await fetchImpl(endpoint.toString(), { signal: AbortSignal.timeout(timeoutMs) });
        if (res.ok) {
          return { id, label, backendType: "local", available: true, source: "live" };
        }
        return {
          id,
          label,
          backendType: "local",
          available: false,
          source: "curated",
          message: "Local model server returned an error response.",
        };
      } catch {
        return {
          id,
          label,
          backendType: "local",
          available: false,
          source: "curated",
          message: "Local model server is unreachable.",
        };
      }
    }),
  );
}

export interface LocalModelDiscoveryResult {
  models: DiscoveredModel[];
  source: "live" | "curated";
  message: string | null;
}

export async function discoverLocalModels(
  provider: string,
  baseUrl?: string,
  options: LocalDiscoveryOptions = {},
): Promise<LocalModelDiscoveryResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCAL_TIMEOUT_MS;
  const normalized = provider.trim().toLowerCase();
  const target = baseUrl?.trim() || defaultLocalBaseUrl(normalized);

  const check = validateLocalOriginAllowed(target, env);
  if (!check.ok) {
    return {
      models: curatedModelsFor("local", normalized),
      source: "curated",
      message: check.message,
    };
  }

  const endpoint = normalized === "ollama" ? new URL("/api/tags", check.url) : new URL("/v1/models", check.url);
  try {
    const res = await fetchImpl(endpoint.toString(), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      return {
        models: curatedModelsFor("local", normalized),
        source: "curated",
        message: "Local model server returned an error response; showing curated defaults.",
      };
    }
    const payload: unknown = await res.json();
    const models = normalized === "ollama" ? parseOllamaTags(payload) : parseLmStudioModels(payload);
    if (models.length === 0) {
      return {
        models: curatedModelsFor("local", normalized),
        source: "curated",
        message: "No models reported by local server; showing curated defaults.",
      };
    }
    return { models, source: "live", message: null };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    return {
      models: curatedModelsFor("local", normalized),
      source: "curated",
      message: isTimeout
        ? "Timed out contacting local model server; showing curated defaults."
        : "Local model server is unreachable; showing curated defaults.",
    };
  }
}
