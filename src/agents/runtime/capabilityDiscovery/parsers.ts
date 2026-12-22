import type { DiscoveredModel, KnownReasoningEffort } from "@multi-agent/types";

const EFFORT_SUFFIX_RE = /-(none|low|medium|high|xhigh|max)$/i;

export type CliFailureKind = "auth_required" | "not_found" | "timeout" | "unknown_command" | "failed";

/**
 * Derive a reasoning effort encoded as a trailing suffix on a model ID
 * (e.g. `gemini-3-pro-high` -> `["high"]`). Preserves the full model ID intact.
 */
export function deriveEffortsFromModelId(modelId: string): KnownReasoningEffort[] {
  const match = EFFORT_SUFFIX_RE.exec(modelId.trim());
  if (!match) return [];
  return [match[1].toLowerCase() as KnownReasoningEffort];
}

/**
 * Parse `agy models` stdout.
 * Expected format: tab-separated `id\tlabel` lines.
 * Status/banner lines (e.g. `Fetching available models...`) and blank lines are ignored.
 */
export function parseAgyModels(stdout: string): DiscoveredModel[] {
  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line) || /^loading\b/i.test(line)) continue;
    const tabIdx = line.indexOf("\t");
    if (tabIdx <= 0) continue;

    const id = line.slice(0, tabIdx).trim();
    const label = line.slice(tabIdx + 1).trim();
    if (!id || /\s/.test(id) || seen.has(id)) continue;

    seen.add(id);
    const efforts = deriveEffortsFromModelId(id);
    models.push({
      id,
      ...(label ? { label } : {}),
      ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
      source: "live",
    });
  }

  return models;
}

/**
 * Parse `agent models` / `agent --list-models` stdout (Cursor compatibility CLI).
 * Handles plain model IDs, `id - label`, `id\tlabel`, and optional leading bullets.
 * Ignores status/header lines.
 */
export function parseAgentModels(stdout: string): DiscoveredModel[] {
  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (/^(available models|fetching|loading|tip:|usage:|note:|no models|error:)/i.test(line)) continue;
    // Strip ANSI escape codes if any.
    line = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
    // Strip common bullet prefixes.
    line = line.replace(/^[-*•]\s+/, "").trim();
    if (!line) continue;

    let id = "";
    let label: string | undefined;

    if (line.includes("\t")) {
      const [first, ...rest] = line.split("\t");
      id = first.trim();
      label = rest.join(" ").trim() || undefined;
    } else if (/\s+[-–]\s+/.test(line)) {
      const match = /^(\S+)\s+[-–]\s+(.+)$/.exec(line);
      if (match) {
        id = match[1].trim();
        label = match[2].trim();
      }
    } else {
      const firstToken = line.split(/\s+/)[0] ?? "";
      if (/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(firstToken)) {
        id = firstToken;
        const remainder = line.slice(firstToken.length).trim();
        if (remainder && !/^\(.*\)$/.test(remainder)) {
          label = remainder;
        }
      }
    }

    if (!id || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(id) || seen.has(id)) continue;
    // Reject obvious prose tokens that lack typical model-ID characters unless known format.
    if (/^(please|run|use|set|login|sign|authenticate|default)$/i.test(id)) continue;

    seen.add(id);
    const efforts = deriveEffortsFromModelId(id);
    models.push({
      id,
      ...(label ? { label } : {}),
      ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
      source: "live",
    });
  }

  return models;
}

/**
 * Parse Ollama `/api/tags` JSON payload.
 */
export function parseOllamaTags(payload: unknown): DiscoveredModel[] {
  if (!payload || typeof payload !== "object") return [];
  const rawModels = (payload as { models?: unknown }).models;
  if (!Array.isArray(rawModels)) return [];

  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];
  for (const item of rawModels) {
    if (!item || typeof item !== "object") continue;
    const record = item as { name?: unknown; model?: unknown };
    const id = typeof record.name === "string" ? record.name.trim() : typeof record.model === "string" ? record.model.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, source: "live" });
  }
  return models;
}

/**
 * Parse OpenAI-compatible / LM Studio `/v1/models` JSON payload.
 */
export function parseLmStudioModels(payload: unknown): DiscoveredModel[] {
  if (!payload || typeof payload !== "object") return [];
  const rawData = (payload as { data?: unknown }).data;
  if (!Array.isArray(rawData)) return [];

  const seen = new Set<string>();
  const models: DiscoveredModel[] = [];
  for (const item of rawData) {
    if (!item || typeof item !== "object") continue;
    const idRaw = (item as { id?: unknown }).id;
    const id = typeof idRaw === "string" ? idRaw.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, source: "live" });
  }
  return models;
}

/**
 * Classify a CLI discovery failure without ever returning raw stderr or secrets.
 */
export function classifyCliFailure(error: unknown, stderr: string, stdout: string): CliFailureKind {
  const errObj = error as { code?: unknown; killed?: unknown; signal?: unknown; message?: unknown } | null;
  if (errObj?.killed === true || errObj?.code === "ETIMEDOUT" || errObj?.signal === "SIGTERM") {
    return "timeout";
  }
  if (errObj?.code === "ENOENT") {
    return "not_found";
  }
  const combined = `${stderr}\n${stdout}`.toLowerCase();
  if (
    /unknown command|unknown option|unrecognized option|invalid option|not a valid|flag provided but not defined/.test(combined)
  ) {
    return "unknown_command";
  }
  if (
    /auth|login|log in|logged out|unauthenticated|unauthorized|api[_\s-]?key|cursor_api_key|not authenticated|sign in/.test(combined)
  ) {
    return "auth_required";
  }
  return "failed";
}

export function messageForCliFailure(kind: CliFailureKind): string {
  switch (kind) {
    case "auth_required":
      return "Authentication required on the server; showing curated defaults.";
    case "not_found":
      return "Executable not found on server; showing curated defaults.";
    case "timeout":
      return "Discovery timed out; showing curated defaults.";
    case "unknown_command":
      return "Installed CLI does not support model listing; showing curated defaults.";
    default:
      return "Model discovery failed; showing curated defaults.";
  }
}
