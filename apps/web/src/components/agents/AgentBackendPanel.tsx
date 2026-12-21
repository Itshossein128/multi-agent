"use client";

import { AlertTriangle, RotateCcw } from "lucide-react";
import {
  modelSettingsSchema,
  type AgentBackend,
  type AgentExecutionMode,
  type AgentExecutionPolicy,
  type AgentModelSettings,
} from "@multi-agent/types";
import { BACKEND_PROVIDERS, emptyBackend } from "@/lib/agentConfiguration";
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
  codex: ["o3", "o4-mini", "gpt-4.1", "gpt-5"],
  "claude-code": [
    "claude-sonnet-4-20250514",
    "claude-opus-4-20250514",
    "claude-3-7-sonnet-latest",
  ],
  grok: ["grok-4.7", "grok-4.6", "composer-2.5"],
  cursor: ["composer-2.5", "grok-4.7"],
};

function modelSuggestionsFor(backend: AgentBackend): string[] {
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
  return [
    ...CURATED_MODEL_SUGGESTIONS.openai,
    ...CURATED_MODEL_SUGGESTIONS.anthropic,
    ...CURATED_MODEL_SUGGESTIONS.gemini,
  ];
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
  const modelSuggestions = modelSuggestionsFor(backend);
  const isOpenAiApi =
    backend.type === "api" && backend.provider.trim().toLowerCase() === "openai";

  return (
    <Section
      title="Execution backend"
      description="Runtime adapter, model parameters, and transport configuration. Authentication stays server-owned."
    >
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

      {(backend.type === "api" || backend.type === "cli" || backend.type === "local") && (
        <div
          className={`grid gap-4 ${
            backend.type === "cli" && backend.provider.toLowerCase() === "codex"
              ? "md:grid-cols-3"
              : "md:grid-cols-2"
          }`}
        >
          <Field label="Provider">
            <input
              className={fieldClass}
              list="agent-backend-providers"
              value={backend.provider}
              onChange={(event) => {
                const nextProvider = event.target.value;
                if (
                  backend.type === "api" &&
                  nextProvider.trim().toLowerCase() !== "openai" &&
                  backend.settings?.reasoningEffort !== undefined
                ) {
                  const nextSettings: AgentModelSettings = { ...backend.settings };
                  delete nextSettings.reasoningEffort;
                  onChange({ ...backend, provider: nextProvider, settings: nextSettings });
                  return;
                }
                if (backend.type === "cli") {
                  const settings = { ...backend.settings };
                  if (nextProvider.trim().toLowerCase() !== "codex") {
                    delete settings.reasoningEffort;
                  }
                  const nextSettings = Object.keys(settings).length > 0 ? settings : undefined;
                  onChange({ ...backend, provider: nextProvider, settings: nextSettings });
                  return;
                }
                onChange({ ...backend, provider: nextProvider });
              }}
            />
          </Field>
          <datalist id="agent-backend-providers">
            {BACKEND_PROVIDERS[backend.type].map((provider: string) => (
              <option key={provider} value={provider} />
            ))}
          </datalist>
          <Field label={`Model${backend.type === "cli" ? " (optional)" : ""}`}>
            <input
              className={fieldClass}
              list="agent-backend-models"
              value={backend.model ?? ""}
              onChange={(event) => onChange({ ...backend, model: event.target.value })}
            />
          </Field>
          <datalist id="agent-backend-models">
            {modelSuggestions.map((modelName) => (
              <option key={modelName} value={modelName} />
            ))}
          </datalist>
          {backend.type === "cli" && backend.provider.toLowerCase() === "codex" ? (
            <Field label="Reasoning effort">
              <select
                className={fieldClass}
                value={backend.settings?.reasoningEffort ?? ""}
                onChange={(event) => {
                  const settings = { ...backend.settings };
                  const value = event.target.value;
                  if (value === "low" || value === "medium" || value === "high") {
                    settings.reasoningEffort = value;
                  } else {
                    delete settings.reasoningEffort;
                  }
                  onChange({
                    ...backend,
                    settings: Object.keys(settings).length > 0 ? settings : undefined,
                  });
                }}
              >
                <option value="">Provider default</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </Field>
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
            {backend.type === "api" && (
              <Field
                label="Reasoning effort"
                hint={
                  isOpenAiApi
                    ? "For OpenAI reasoning models (o1/o3/o4/gpt-5)."
                    : "Supported for OpenAI API models."
                }
              >
                <select
                  aria-label="Reasoning effort"
                  className={`studio-select ${fieldClass}`}
                  disabled={!isOpenAiApi}
                  value={isOpenAiApi ? (backend.settings?.reasoningEffort ?? "") : ""}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    const settings: AgentModelSettings = { ...backend.settings };
                    if (nextVal === "low" || nextVal === "medium" || nextVal === "high") {
                      settings.reasoningEffort = nextVal;
                    } else {
                      delete settings.reasoningEffort;
                    }
                    onChange({ ...backend, settings });
                  }}
                >
                  <option value="">Provider default</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </Field>
            )}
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
