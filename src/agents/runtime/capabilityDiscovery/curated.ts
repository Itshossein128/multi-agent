import {
  reasoningEffortOptions,
  type DiscoverableBackendType,
  type DiscoveredModel,
  type DiscoveredReasoningEffort,
} from "@multi-agent/types";

export const KNOWN_CLI_PROVIDERS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "codex", label: "Codex" },
  { id: "claude-code", label: "Claude Code" },
  { id: "agy", label: "Antigravity" },
  { id: "cursor", label: "Cursor" },
  { id: "grok", label: "Grok" },
];

export const KNOWN_API_PROVIDERS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "google", label: "Google" },
  { id: "gemini", label: "Gemini" },
];

export const KNOWN_LOCAL_PROVIDERS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "ollama", label: "Ollama" },
  { id: "lmstudio", label: "LM Studio" },
];

const CURATED_MODELS_BY_KEY: Record<string, string[]> = {
  // API providers
  "api:openai": ["gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o", "o3", "o4-mini"],
  "api:anthropic": ["claude-sonnet-4-5", "claude-opus-4-1", "claude-3-7-sonnet-latest"],
  "api:google": ["gemini-2.5-pro", "gemini-2.5-flash"],
  "api:gemini": ["gemini-2.5-pro", "gemini-2.5-flash"],
  // CLI providers (agy explicitly has its own models, never API model names)
  "cli:agy": [
    "neon",
    "gemini-4-neon-low",
    "gemini-4-neon-medium",
    "gemini-4-neon-high",
    "gemini-4-neon-xhigh",
    "gemini-helium-low",
    "gemini-helium-medium",
    "gemini-helium-high",
    "gemini-helium-xhigh",
    "gemini-4-carbon-low",
    "gemini-4-carbon-medium",
    "gemini-4-carbon-high",
    "gemini-4-hydrogen-low",
    "gemini-4-hydrogen-medium",
    "gemini-4-hydrogen-high",
    "gemini-4-hydrogen-xhigh",
    "gemini-3-pro-high",
    "gemini-3-flash-low",
  ],
  "cli:codex": ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5-codex", "o3", "gpt-4.1"],
  "cli:claude-code": ["claude-sonnet-4-5", "claude-opus-4-1"],
  "cli:cursor": ["auto", "claude-sonnet-4-5", "gpt-5"],
  "cli:grok": ["grok-4", "grok-3"],
  // Local providers
  "local:ollama": ["llama3.1", "qwen2.5-coder", "mistral"],
  "local:lmstudio": ["local-model"],
};

export function curatedModelsFor(type: DiscoverableBackendType, provider: string): DiscoveredModel[] {
  const key = `${type}:${provider.trim().toLowerCase()}`;
  const ids = CURATED_MODELS_BY_KEY[key] ?? [];
  return ids.map((id) => ({ id, source: "curated" as const }));
}

export function curatedReasoningEffortsFor(
  type: DiscoverableBackendType,
  provider: string,
): DiscoveredReasoningEffort[] {
  const backend =
    type === "cli"
      ? { type: "cli" as const, provider: provider.trim().toLowerCase() }
      : type === "api"
        ? { type: "api" as const, provider: provider.trim().toLowerCase(), model: "" }
        : { type: "local" as const, provider: provider.trim().toLowerCase(), model: "" };

  return reasoningEffortOptions(backend).map((value) => ({
    value,
    label: value === "xhigh" ? "XHigh" : value.charAt(0).toUpperCase() + value.slice(1),
    source: "curated" as const,
  }));
}
