import type { DiscoveredModel, DiscoveredProvider } from "@multi-agent/types";
import { curatedModelsFor, KNOWN_API_PROVIDERS } from "./curated";
import { parseLmStudioModels } from "./parsers";

export type ApiDiscoveryFetch = typeof fetch;

const DEFAULT_API_TIMEOUT_MS = 3000;

export interface ApiDiscoveryOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: ApiDiscoveryFetch;
  timeoutMs?: number;
}

const API_CREDENTIAL_ENV_VARS: Record<string, string[]> = {
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
};

function hasServerCredential(provider: string, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const keys = API_CREDENTIAL_ENV_VARS[provider.trim().toLowerCase()] ?? [];
  for (const key of keys) {
    const value = env[key]?.trim();
    if (value) return value;
  }
  return undefined;
}

export function discoverApiProviders(options: ApiDiscoveryOptions = {}): DiscoveredProvider[] {
  const env = options.env ?? process.env;
  return KNOWN_API_PROVIDERS.map(({ id, label }): DiscoveredProvider => {
    const configured = Boolean(hasServerCredential(id, env));
    return {
      id,
      label,
      backendType: "api",
      available: configured,
      source: configured ? "live" : "curated",
      ...(configured ? {} : { message: "No server-side credential configured." }),
    };
  });
}

export interface ApiModelDiscoveryResult {
  models: DiscoveredModel[];
  source: "live" | "curated";
  message: string | null;
}

export async function discoverApiModels(
  provider: string,
  options: ApiDiscoveryOptions = {},
): Promise<ApiModelDiscoveryResult> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const normalized = provider.trim().toLowerCase();
  const credential = hasServerCredential(normalized, env);

  if (!credential) {
    return {
      models: curatedModelsFor("api", normalized),
      source: "curated",
      message: "No server-side credential configured; showing curated defaults.",
    };
  }

  // Optional live model listing for OpenAI when credential is present.
  if (normalized === "openai") {
    try {
      const res = await fetchImpl("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${credential}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        return {
          models: curatedModelsFor("api", normalized),
          source: "curated",
          message: "Could not fetch live models from provider; showing curated defaults.",
        };
      }
      const payload: unknown = await res.json();
      const models = parseLmStudioModels(payload);
      if (models.length === 0) {
        return {
          models: curatedModelsFor("api", normalized),
          source: "curated",
          message: "Provider returned no models; showing curated defaults.",
        };
      }
      return { models, source: "live", message: null };
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === "TimeoutError";
      return {
        models: curatedModelsFor("api", normalized),
        source: "curated",
        message: isTimeout
          ? "Timed out contacting provider; showing curated defaults."
          : "Could not reach provider; showing curated defaults.",
      };
    }
  }

  return {
    models: curatedModelsFor("api", normalized),
    source: "curated",
    message: "Live model listing is not available for this provider; showing curated defaults.",
  };
}
