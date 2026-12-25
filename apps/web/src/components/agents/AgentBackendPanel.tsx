"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BookmarkPlus, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import {
  isValidModelId,
  isValidProviderId,
  isValidReasoningEffortValue,
  modelSettingsSchema,
  reasoningEffortOptions,
  type AgentBackend,
  type AgentExecutionMode,
  type AgentExecutionPolicy,
  type AgentModelSettings,
  type CatalogSource,
  type DiscoveredModel,
  type DiscoveredProvider,
  type DiscoveredReasoningEffort,
} from "@multi-agent/types";
import { BACKEND_PROVIDERS, emptyBackend } from "@/lib/agentConfiguration";
import {
  fetchModelCapabilities,
  fetchProviderCapabilities,
  saveCustomCatalogEntry,
} from "@/lib/capabilityDiscovery";
import { Button } from "@/components/ui/button";
import { Field, fieldClass, Section } from "./AgentFields";

const CURATED_MODEL_SUGGESTIONS: Record<string, string[]> = {
  openai: [
    "gpt-4o",
    "gpt-4o-mini",
    "gpt-4.1",
    "gpt-4.1-mini",
    "o3",
    "o3-mini",
    "o4-mini",
    "gpt-5",
  ],
  anthropic: [
    "claude-sonnet-4-20250514",
    "claude-opus-4-20250514",
    "claude-3-7-sonnet-latest",
    "claude-3-5-sonnet-latest",
    "claude-3-5-haiku-latest",
  ],
  google: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
  gemini: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
  ollama: [
    "llama3.3",
    "qwen2.5-coder:14b",
    "deepseek-r1:14b",
    "mistral",
    "gemma3",
  ],
  lmstudio: [
    "qwen2.5-coder-14b",
    "llama-3.3-70b-instruct",
    "deepseek-r1-distill-qwen-14b",
  ],
  agy: [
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
  codex: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-5-codex", "o3", "o4-mini", "gpt-4.1", "gpt-5"],
  "claude-code": [
    "claude-sonnet-4-20250514",
    "claude-opus-4-20250514",
    "claude-3-7-sonnet-latest",
  ],
  grok: ["grok-4.7", "grok-4.6", "composer-2.5"],
  cursor: ["composer-2.5", "grok-4.7"],
};

function curatedModelSuggestionsFor(backend: AgentBackend): string[] {
  if (backend.type !== "api" && backend.type !== "cli" && backend.type !== "local") {
    return [];
  }
  const key = backend.provider.trim().toLowerCase();
  if (CURATED_MODEL_SUGGESTIONS[key]) {
    return CURATED_MODEL_SUGGESTIONS[key];
  }
  if (backend.type === "local") {
    return [...CURATED_MODEL_SUGGESTIONS.ollama, ...CURATED_MODEL_SUGGESTIONS.lmstudio];
  }
  return [];
}

function formatEffortLabel(value: string): string {
  if (value === "xhigh") return "XHigh";
  return value.length > 0 ? value[0].toUpperCase() + value.slice(1) : value;
}

function SourceBadge({ source }: { source: CatalogSource | "mixed" }) {
  const label =
    source === "live"
      ? "Live"
      : source === "mixed"
        ? "Live + Manual"
        : source === "manual"
          ? "Manual"
          : "Curated fallback";
  const tone =
    source === "live" || source === "mixed"
      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 [html[data-appearance='light']_&]:text-emerald-700"
      : source === "manual"
        ? "border-sky-500/30 bg-sky-500/10 text-sky-300 [html[data-appearance='light']_&]:text-sky-700"
        : "border-amber-500/30 bg-amber-500/10 text-amber-300 [html[data-appearance='light']_&]:text-amber-700";

  return (
    <span
      data-testid="capability-source-badge"
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none ${tone}`}
    >
      {label}
    </span>
  );
}

export function AgentBackendPanel({
  backend,
  executionMode,
  maxToolSteps,
  onChange,
  onExecutionModeChange,
  onMaxToolStepsChange,
}: {
  backend: AgentBackend;
  executionMode?: AgentExecutionMode;
  maxToolSteps?: number;
  onChange: (backend: AgentBackend) => void;
  onExecutionModeChange?: (mode: AgentExecutionMode | undefined) => void;
  onMaxToolStepsChange?: (steps: number | undefined) => void;
}) {
  const discoverableBackend =
    backend.type === "cli" || backend.type === "api" || backend.type === "local" ? backend : null;
  const discoverable = discoverableBackend !== null;
  const backendType = discoverableBackend?.type ?? null;
  const providerValue = discoverableBackend?.provider ?? "";
  const localBaseUrl = backend.type === "local" ? (backend.baseUrl ?? "") : "";
  const cliExecutable = backend.type === "cli" ? (backend.executable ?? "") : "";

  const [discoveredProviders, setDiscoveredProviders] = useState<DiscoveredProvider[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredModel[]>([]);
  const [discoveredEfforts, setDiscoveredEfforts] = useState<DiscoveredReasoningEffort[]>([]);
  const [modelsSource, setModelsSource] = useState<"live" | "curated" | "mixed">("curated");
  const [modelsMessage, setModelsMessage] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [customSaveNotice, setCustomSaveNotice] = useState<string | null>(null);

  const providersAbortRef = useRef<AbortController | null>(null);
  const modelsAbortRef = useRef<AbortController | null>(null);

  const loadProviders = useCallback(async (type: "cli" | "api" | "local", refresh = false) => {
    providersAbortRef.current?.abort();
    const controller = new AbortController();
    providersAbortRef.current = controller;
    setProvidersLoading(true);
    try {
      const catalog = await fetchProviderCapabilities(type, { refresh, signal: controller.signal });
      if (!controller.signal.aborted) {
        setDiscoveredProviders(catalog.providers);
      }
    } catch {
      if (!controller.signal.aborted) {
        setDiscoveredProviders([]);
      }
    } finally {
      if (!controller.signal.aborted) {
        setProvidersLoading(false);
      }
    }
  }, []);

  const loadModels = useCallback(
    async (
      type: "cli" | "api" | "local",
      provider: string,
      baseUrl: string,
      executable: string,
      refresh = false,
    ) => {
      const trimmed = provider.trim();
      if (!trimmed || !isValidProviderId(trimmed)) {
        modelsAbortRef.current?.abort();
        setDiscoveredModels([]);
        setDiscoveredEfforts([]);
        setModelsSource("curated");
        setModelsMessage(null);
        setModelsLoading(false);
        return;
      }

      modelsAbortRef.current?.abort();
      const controller = new AbortController();
      modelsAbortRef.current = controller;
      setModelsLoading(true);
      try {
        const catalog = await fetchModelCapabilities({
          type,
          provider: trimmed,
          baseUrl: baseUrl || undefined,
          executable: executable || undefined,
          refresh,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setDiscoveredModels(catalog.models);
          setDiscoveredEfforts(catalog.reasoningEfforts);
          setModelsSource(catalog.source);
          setModelsMessage(catalog.message ?? null);
        }
      } catch {
        if (!controller.signal.aborted) {
          setDiscoveredModels([]);
          setDiscoveredEfforts([]);
          setModelsSource("curated");
          setModelsMessage("Discovery unavailable; showing curated defaults.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setModelsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!backendType) return;
    void loadProviders(backendType, false);
    return () => {
      providersAbortRef.current?.abort();
    };
  }, [backendType, loadProviders]);

  useEffect(() => {
    if (!backendType) return;
    const timer = setTimeout(() => {
      void loadModels(backendType, providerValue, localBaseUrl, cliExecutable, false);
    }, 250);
    return () => {
      clearTimeout(timer);
      modelsAbortRef.current?.abort();
    };
  }, [backendType, providerValue, localBaseUrl, cliExecutable, loadModels]);

  const handleRefresh = useCallback(() => {
    if (!backendType) return;
    void loadProviders(backendType, true);
    void loadModels(backendType, providerValue, localBaseUrl, cliExecutable, true);
  }, [backendType, providerValue, localBaseUrl, cliExecutable, loadProviders, loadModels]);

  const providerSuggestions = useMemo(() => {
    if (!discoverable) return [] as Array<{ id: string; label?: string; available?: boolean; source?: CatalogSource }>;
    const byId = new Map<string, { id: string; label?: string; available?: boolean; source?: CatalogSource }>();
    for (const p of discoveredProviders) {
      byId.set(p.id.toLowerCase(), {
        id: p.id,
        label: p.label,
        available: p.available,
        source: p.source,
      });
    }
    for (const fallbackId of BACKEND_PROVIDERS[backend.type]) {
      if (!byId.has(fallbackId.toLowerCase())) {
        byId.set(fallbackId.toLowerCase(), { id: fallbackId, source: "curated" });
      }
    }
    return Array.from(byId.values());
  }, [discoverable, discoveredProviders, backend.type]);

  const modelSuggestions = useMemo(() => {
    const byId = new Map<string, DiscoveredModel>();
    for (const m of discoveredModels) {
      byId.set(m.id.toLowerCase(), m);
    }
    for (const fallbackId of curatedModelSuggestionsFor(backend)) {
      if (!byId.has(fallbackId.toLowerCase())) {
        byId.set(fallbackId.toLowerCase(), { id: fallbackId, source: "curated" });
      }
    }
    return Array.from(byId.values());
  }, [discoveredModels, backend]);

  const effortSuggestions = useMemo(() => {
    if (!discoverableBackend) return [] as DiscoveredReasoningEffort[];
    const byValue = new Map<string, DiscoveredReasoningEffort>();
    // Prefer per-model discovered efforts if the selected model declares them.
    const currentModel = (discoverableBackend.model ?? "").trim().toLowerCase();
    const matchedModel = discoveredModels.find((m) => m.id.toLowerCase() === currentModel);
    if (matchedModel?.reasoningEfforts && matchedModel.reasoningEfforts.length > 0) {
      for (const value of matchedModel.reasoningEfforts) {
        byValue.set(value.toLowerCase(), { value, label: formatEffortLabel(value), source: matchedModel.source });
      }
    }
    for (const e of discoveredEfforts) {
      if (!byValue.has(e.value.toLowerCase())) {
        byValue.set(e.value.toLowerCase(), e);
      }
    }
    for (const defaultEffort of reasoningEffortOptions(discoverableBackend)) {
      if (!byValue.has(defaultEffort.toLowerCase())) {
        byValue.set(defaultEffort.toLowerCase(), {
          value: defaultEffort,
          label: formatEffortLabel(defaultEffort),
          source: "curated",
        });
      }
    }
    return Array.from(byValue.values());
  }, [discoverableBackend, discoveredEfforts, discoveredModels]);

  const isCustomProvider =
    discoverable &&
    providerValue.trim().length > 0 &&
    !providerSuggestions.some((p) => p.id.toLowerCase() === providerValue.trim().toLowerCase());

  const currentModelValue = discoverableBackend?.model ?? "";
  const isCustomModel =
    discoverable &&
    currentModelValue.trim().length > 0 &&
    !modelSuggestions.some((m) => m.id.toLowerCase() === currentModelValue.trim().toLowerCase());

  const currentEffortValue = discoverableBackend?.settings?.reasoningEffort ?? "";
  const isCustomEffort =
    discoverable &&
    currentEffortValue.trim().length > 0 &&
    !effortSuggestions.some((e) => e.value.toLowerCase() === currentEffortValue.trim().toLowerCase());

  const activeProviderEntry = discoverable
    ? discoveredProviders.find((p) => p.id.toLowerCase() === providerValue.trim().toLowerCase())
    : undefined;

  const rememberCustom = async (kind: "provider" | "model" | "reasoningEffort", value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setCustomSaveNotice(null);
    try {
      await saveCustomCatalogEntry({
        kind,
        provider: kind === "provider" ? undefined : providerValue.trim() || undefined,
        value: trimmed,
      });
      setCustomSaveNotice(`Saved "${trimmed}" for your organization.`);
      if (backendType) {
        if (kind === "provider") {
          void loadProviders(backendType, true);
        } else {
          void loadModels(backendType, providerValue, localBaseUrl, cliExecutable, true);
        }
      }
    } catch (err) {
      setCustomSaveNotice(err instanceof Error ? err.message : "Could not save custom entry.");
    }
  };

  const effortFieldHint = isCustomEffort
    ? "Custom reasoning effort value (retained on refresh)."
    : effortSuggestions.length > 0
      ? "Select a suggestion or type a custom effort slug."
      : "Optional. Type a custom effort slug if supported.";

  const providerSource: CatalogSource = isCustomProvider
    ? "manual"
    : activeProviderEntry?.source ?? "curated";

  const modelSource: CatalogSource | "mixed" = isCustomModel ? "manual" : modelsSource;

  const effortSource: CatalogSource = isCustomEffort
    ? "manual"
    : effortSuggestions.find((e) => e.value.toLowerCase() === currentEffortValue.trim().toLowerCase())?.source ??
      (currentEffortValue ? "manual" : "curated");

  const modelValidationError =
    discoverable && currentModelValue.length > 0 && !isValidModelId(currentModelValue)
      ? "Model ID cannot contain whitespace or control characters (max 128 chars)."
      : null;

  const providerValidationError =
    discoverable && providerValue.length > 0 && !isValidProviderId(providerValue)
      ? "Provider ID cannot contain whitespace or control characters (max 128 chars)."
      : null;

  const effortValidationError =
    discoverable && currentEffortValue.length > 0 && !isValidReasoningEffortValue(currentEffortValue)
      ? "Effort must be 1–64 chars matching [A-Za-z0-9][A-Za-z0-9._:-]*."
      : null;

  return (
    <Section
      title="Execution backend"
      description="Runtime adapter, model parameters, and transport configuration. Authentication stays server-owned."
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <Field label="Backend type">
            <select
              className={fieldClass}
              value={backend.type}
              onChange={(event) => {
                const type = event.target.value as AgentBackend["type"];
                if (
                  type !== backend.type &&
                  window.confirm(
                    "Changing backend type removes the current backend-specific configuration. Execution permissions will stay unchanged. Continue?",
                  )
                ) {
                  onChange(emptyBackend(type));
                }
              }}
            >
              <option value="api">API</option>
              <option value="cli">CLI</option>
              <option value="local">Local</option>
              <option value="process">Process</option>
              <option value="webhook">Webhook</option>
            </select>
          </Field>
        </div>
        {discoverable ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRefresh}
            disabled={providersLoading || modelsLoading}
            className="h-9 gap-1.5 text-xs"
            aria-label="Refresh capabilities"
          >
            {providersLoading || modelsLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Refresh
          </Button>
        ) : null}
      </div>

      {(backend.type === "api" || backend.type === "cli" || backend.type === "local") && (
        <div className="space-y-2">
          <div className="grid gap-4 md:grid-cols-3">
            <Field
              label={
                <span className="inline-flex items-center gap-2">
                  Provider
                  <SourceBadge source={providerSource} />
                </span>
              }
              hint={
                providerValidationError
                  ? providerValidationError
                  : isCustomProvider
                    ? "Custom provider ID. You can save it for reuse."
                    : activeProviderEntry
                      ? activeProviderEntry.available
                        ? "Available on server."
                        : activeProviderEntry.message ?? "Not currently available on server."
                      : "Select a suggestion or type a custom provider ID."
              }
            >
              <div className="flex items-center gap-1.5">
                <input
                  aria-label="Provider"
                  className={fieldClass}
                  list="agent-backend-providers"
                  value={backend.provider}
                  onChange={(event) => {
                    const nextProvider = event.target.value;
                    const prevNormalized = backend.provider.trim().toLowerCase();
                    const nextNormalized = nextProvider.trim().toLowerCase();
                    const prevModel = (backend.model ?? "").trim();
                    const wasPreviousProviderModel =
                      prevModel.length > 0 &&
                      prevNormalized !== nextNormalized &&
                      modelSuggestions.some((item) => item.id.toLowerCase() === prevModel.toLowerCase());
                    onChange({
                      ...backend,
                      provider: nextProvider,
                      ...(wasPreviousProviderModel ? { model: "" } : {}),
                    });
                  }}
                />
                {isCustomProvider && !providerValidationError ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void rememberCustom("provider", backend.provider)}
                    className="h-9 shrink-0 px-2"
                    title="Remember custom provider for your organization"
                    aria-label="Remember custom provider"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </Field>
            <datalist id="agent-backend-providers">
              {providerSuggestions.map((provider) => (
                <option
                  key={provider.id}
                  value={provider.id}
                  label={
                    provider.label
                      ? `${provider.label}${provider.available === true ? " (available)" : provider.available === false ? " (unavailable)" : ""}`
                      : undefined
                  }
                />
              ))}
            </datalist>

            <Field
              label={
                <span className="inline-flex items-center gap-2">
                  {`Model${backend.type === "cli" ? " (optional)" : ""}`}
                  <SourceBadge source={modelSource} />
                </span>
              }
              hint={
                modelValidationError
                  ? modelValidationError
                  : modelsLoading
                    ? "Loading models…"
                    : isCustomModel
                      ? "Custom model ID (retained on refresh)."
                      : "Pick a suggested model or type any custom ID."
              }
            >
              <div className="flex items-center gap-1.5">
                <input
                  aria-label="Model"
                  className={fieldClass}
                  list="agent-backend-models"
                  value={backend.model ?? ""}
                  onChange={(event) => {
                    onChange({ ...backend, model: event.target.value });
                  }}
                />
                {isCustomModel && !modelValidationError ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void rememberCustom("model", backend.model ?? "")}
                    className="h-9 shrink-0 px-2"
                    title="Remember custom model for your organization"
                    aria-label="Remember custom model"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </Field>
            <datalist id="agent-backend-models">
              {modelSuggestions.map((model) => (
                <option key={model.id} value={model.id} label={model.label} />
              ))}
            </datalist>

            {backend.type === "cli" ? (
              <Field
                label={
                  <span className="inline-flex items-center gap-2">
                    Reasoning effort
                    {currentEffortValue ? <SourceBadge source={effortSource} /> : null}
                  </span>
                }
                hint={effortValidationError ?? effortFieldHint}
              >
                <div className="flex items-center gap-1.5">
                  <input
                    aria-label="Reasoning effort"
                    className={fieldClass}
                    list="agent-backend-efforts"
                    placeholder="Provider default"
                    value={backend.settings?.reasoningEffort ?? ""}
                    onChange={(event) => {
                      const nextValue = event.target.value;
                      const settings: AgentModelSettings = { ...backend.settings };
                      if (nextValue) {
                        settings.reasoningEffort = nextValue;
                      } else {
                        delete settings.reasoningEffort;
                      }
                      onChange({
                        ...backend,
                        settings: Object.keys(settings).length > 0 ? settings : undefined,
                      });
                    }}
                  />
                  {isCustomEffort && !effortValidationError ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void rememberCustom("reasoningEffort", currentEffortValue)}
                      className="h-9 shrink-0 px-2"
                      title="Remember custom reasoning effort for your organization"
                      aria-label="Remember custom reasoning effort"
                    >
                      <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              </Field>
            ) : null}
            <datalist id="agent-backend-efforts">
              {effortSuggestions.map((effort) => (
                <option key={effort.value} value={effort.value} label={effort.label} />
              ))}
            </datalist>
          </div>

          {modelsMessage ? (
            <p
              data-testid="capability-discovery-message"
              className="text-xs text-amber-300/90 [html[data-appearance='light']_&]:text-amber-700"
            >
              {modelsMessage}
            </p>
          ) : null}
          {customSaveNotice ? (
            <p className="text-xs text-zinc-400">{customSaveNotice}</p>
          ) : null}
        </div>
      )}

      {backend.type === "process" && (
        <div className="space-y-4">
          <Field label="Command">
            <input
              className={fieldClass}
              placeholder="Allowlisted command or binary name (e.g. my-script)"
              value={backend.command}
              onChange={(event) => onChange({ ...backend, command: event.target.value })}
            />
          </Field>
          <Field label="Arguments (one argument per line)">
            <textarea
              className={`${fieldClass} font-mono`}
              rows={4}
              value={(backend.args ?? []).join("\n")}
              onChange={(event) =>
                onChange({
                  ...backend,
                  args: event.target.value
                    .split("\n")
                    .map((line) => line.trim())
                    .filter(Boolean),
                })
              }
            />
          </Field>
          <Field label="Workspace root (optional)">
            <input
              className={`${fieldClass} font-mono`}
              placeholder="Absolute workspace directory path"
              value={backend.workspaceRoot ?? ""}
              onChange={(event) =>
                onChange({ ...backend, workspaceRoot: event.target.value || undefined })
              }
            />
          </Field>
          <p className="text-xs text-zinc-400">
            Process commands must be approved by server allowlists. Arbitrary commands outside allowlists are rejected.
          </p>
        </div>
      )}

      {backend.type === "webhook" && (
        <div className="space-y-4">
          <Field label="Destination URL">
            <input
              className={`${fieldClass} font-mono`}
              type="url"
              placeholder="https://api.example.com/agent"
              value={backend.url}
              onChange={(event) => onChange({ ...backend, url: event.target.value })}
            />
          </Field>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Method">
              <select
                className={fieldClass}
                value={backend.method ?? "POST"}
                onChange={(event) =>
                  onChange({ ...backend, method: event.target.value as "POST" | "PUT" })
                }
              >
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
              </select>
            </Field>
            <Field label="Credential alias (optional)">
              <input
                className={fieldClass}
                placeholder="Credential broker alias"
                value={backend.credentialAlias ?? ""}
                onChange={(event) =>
                  onChange({ ...backend, credentialAlias: event.target.value || undefined })
                }
              />
            </Field>
          </div>
          <p className="text-xs text-zinc-400">
            Webhook destinations are protected by server anti-SSRF allowlists. Secrets belong in the credential broker, never in URL parameters.
          </p>
        </div>
      )}

      {backend.type === "cli" && (
        <div className="space-y-4">
          <p className="text-xs text-zinc-400">CLI agents use the managed worker and its server execution policy.</p>
          <Field label="Executable (optional)">
            <input
              className={`${fieldClass} font-mono`}
              placeholder="Provider default: codex, claude, agent, grok, or agy"
              value={backend.executable ?? ""}
              onChange={(event) =>
                onChange({ ...backend, executable: event.target.value || undefined })
              }
            />
          </Field>
          <Field label="Arguments (one argument per line)">
            <textarea
              className={`${fieldClass} font-mono`}
              rows={5}
              value={(backend.args ?? []).join("\n")}
              onChange={(event) =>
                onChange({
                  ...backend,
                  args: event.target.value
                    .split("\n")
                    .map((line) => line.trim())
                    .filter(Boolean),
                })
              }
            />
          </Field>
          <p className="text-xs text-zinc-400">
            Leave executable blank to use the provider default (<code className="font-mono">codex</code>, <code className="font-mono">claude</code>, <code className="font-mono">agent</code> for cursor, <code className="font-mono">grok</code>, or <code className="font-mono">agy</code>). Leave arguments blank for non-interactive mode.
          </p>
        </div>
      )}

      {backend.type === "local" && (
        <Field label="Base URL (optional)">
          <input
            className={`${fieldClass} font-mono`}
            type="url"
            placeholder={
              backend.provider === "lmstudio" ? "http://127.0.0.1:1234" : "http://127.0.0.1:11434"
            }
            value={backend.baseUrl ?? ""}
            onChange={(event) =>
              onChange({ ...backend, baseUrl: event.target.value || undefined })
            }
          />
        </Field>
      )}

      {(backend.type === "api" || backend.type === "local") && (
        <div className="space-y-3 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-zinc-300">Model sampling &amp; limits</span>
            {Object.keys(backend.settings ?? {}).length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onChange({ ...backend, settings: {} })}
                className="h-7 gap-1.5 text-xs"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                Reset model settings
              </Button>
            ) : null}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {modelSettingsSchema(backend).map((field) => (
              <Field key={field.key} label={field.label}>
                <input
                  type="number"
                  className={fieldClass}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  placeholder="Provider default"
                  value={backend.settings?.[field.key] ?? ""}
                  onChange={(event) => {
                    const settings: AgentModelSettings = { ...backend.settings };
                    if (event.target.value === "") delete settings[field.key];
                    else settings[field.key] = Number(event.target.value);
                    onChange({ ...backend, settings });
                  }}
                />
              </Field>
            ))}
            <Field
              label={
                <span className="inline-flex items-center gap-2">
                  Reasoning effort
                  {currentEffortValue ? <SourceBadge source={effortSource} /> : null}
                </span>
              }
              hint={effortValidationError ?? effortFieldHint}
            >
              <div className="flex items-center gap-1.5">
                <input
                  aria-label="Reasoning effort"
                  className={fieldClass}
                  list="agent-backend-efforts"
                  placeholder="Provider default"
                  value={backend.settings?.reasoningEffort ?? ""}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    const settings: AgentModelSettings = { ...backend.settings };
                    if (nextVal) {
                      settings.reasoningEffort = nextVal;
                    } else {
                      delete settings.reasoningEffort;
                    }
                    onChange({ ...backend, settings });
                  }}
                />
                {isCustomEffort && !effortValidationError ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void rememberCustom("reasoningEffort", currentEffortValue)}
                    className="h-9 shrink-0 px-2"
                    title="Remember custom reasoning effort for your organization"
                    aria-label="Remember custom reasoning effort"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </Field>
          </div>
          <p className="text-xs text-zinc-400">
            Blank values use provider defaults. Temperature, Top P, and output limits are sent to supported runtimes.
          </p>
        </div>
      )}

      {/* Agent ReAct / Tool Loop Behavior */}
      <div className="space-y-3 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-4">
        <div>
          <span className="text-xs font-medium text-zinc-300">Tool-calling &amp; execution loop</span>
          <p className="mt-0.5 text-xs text-zinc-400">
            Default ReAct loop behavior for this agent. Individual workflow nodes can override these values.
          </p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Execution mode">
            <select
              aria-label="Execution mode"
              className={`studio-select ${fieldClass}`}
              value={executionMode ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                onExecutionModeChange?.(
                  value === "react" || value === "single_turn" ? value : undefined,
                );
              }}
            >
              <option value="">Auto (ReAct when tools attached)</option>
              <option value="react">ReAct (multi-step tool loop)</option>
              <option value="single_turn">Single turn (no tool loop)</option>
            </select>
          </Field>
          <Field
            label="Max tool steps (1–10)"
            hint={
              executionMode === "single_turn"
                ? "Not used in single-turn mode."
                : "Maximum tool-calling rounds per invocation (default: 5)."
            }
          >
            <input
              aria-label="Max tool steps"
              type="number"
              min={1}
              max={10}
              step={1}
              placeholder="5 (default)"
              className={fieldClass}
              value={maxToolSteps ?? ""}
              onChange={(event) => {
                if (event.target.value === "") {
                  onMaxToolStepsChange?.(undefined);
                  return;
                }
                const parsed = Math.trunc(Number(event.target.value));
                if (Number.isFinite(parsed)) {
                  onMaxToolStepsChange?.(Math.min(10, Math.max(1, parsed)));
                }
              }}
            />
          </Field>
        </div>
      </div>

      <p className="text-xs text-zinc-500">
        Authentication is managed on the execution server. Do not enter credentials here.
      </p>
    </Section>
  );
}

export function ExecutionPolicyPanel({
  policy = {},
  onChange,
}: {
  policy?: AgentExecutionPolicy;
  onChange: (policy: AgentExecutionPolicy) => void;
}) {
  const update = (patch: Partial<AgentExecutionPolicy>) => onChange({ ...policy, ...patch });

  return (
    <Section
      title="Execution policy"
      description="Filesystem, shell, network, and workspace boundary constraints enforced alongside server allowlists."
    >
      <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 [html[data-appearance='light']_&]:text-amber-700">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>
          CLI execution is checked against both this policy and server-owned executable/workspace allowlists. These checks are guardrails, not an operating-system sandbox.
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Filesystem">
          <select
            className={fieldClass}
            value={policy.filesystem ?? ""}
            onChange={(event) => {
              const filesystem = event.target.value as AgentExecutionPolicy["filesystem"];
              if (
                filesystem !== "read-write" ||
                window.confirm("Read/write access allows the runtime to change files. Enable it?")
              ) {
                update({ filesystem: filesystem || undefined });
              }
            }}
          >
            <option value="">Not specified</option>
            <option value="none">None</option>
            <option value="read">Read</option>
            <option value="read-write">Read/write</option>
          </select>
        </Field>
        <Field label="Shell">
          <select
            className={fieldClass}
            value={policy.shell ?? ""}
            onChange={(event) => {
              const shell = event.target.value as AgentExecutionPolicy["shell"];
              if (
                shell !== "full" ||
                window.confirm("Full shell access permits unrestricted commands. Enable it?")
              ) {
                update({ shell: shell || undefined });
              }
            }}
          >
            <option value="">Not specified</option>
            <option value="disabled">Disabled</option>
            <option value="restricted">Restricted</option>
            <option value="full">Full</option>
          </select>
        </Field>
        <Field label="Network">
          <select
            className={fieldClass}
            value={policy.network === undefined ? "" : String(policy.network)}
            onChange={(event) =>
              update({
                network: event.target.value === "" ? undefined : event.target.value === "true",
              })
            }
          >
            <option value="">Not specified</option>
            <option value="false">Disabled</option>
            <option value="true">Enabled</option>
          </select>
        </Field>
        <Field label="Workspace root">
          <input
            className={`${fieldClass} font-mono`}
            value={policy.workspaceRoot ?? ""}
            onChange={(event) => update({ workspaceRoot: event.target.value })}
          />
        </Field>
      </div>

      <Field label="Allowed commands (one per line)">
        <textarea
          className={`${fieldClass} font-mono`}
          rows={4}
          value={(policy.allowedCommands ?? []).join("\n")}
          onChange={(event) =>
            update({ allowedCommands: event.target.value ? event.target.value.split("\n") : [] })
          }
        />
      </Field>
    </Section>
  );
}
