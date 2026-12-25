import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isValidReasoningEffortValue, type DiscoveredModel, type DiscoveredProvider, type DiscoveredReasoningEffort, type KnownReasoningEffort } from "@multi-agent/types";
import {
  cliExecutableAvailable,
  cliRuntimePolicyFromEnvironment,
  defaultCliExecutable,
  resolveCliSpawnExecutable,
} from "../cliAgentExecutor";
import { curatedModelsFor, curatedReasoningEffortsFor, KNOWN_CLI_PROVIDERS } from "./curated";
import {
  classifyCliFailure,
  messageForCliFailure,
  parseAgentModels,
  parseAgyModels,
} from "./parsers";

export interface CliExecResult {
  stdout: string;
  stderr: string;
  error?: unknown;
}

export type CliExecRunner = (
  file: string,
  args: string[],
  options: { timeoutMs: number; maxBuffer: number; env: Record<string, string | undefined> },
) => Promise<CliExecResult>;

export interface CliDiscoveryOptions {
  env?: Readonly<Record<string, string | undefined>>;
  runner?: CliExecRunner;
  timeoutMs?: number;
  maxBuffer?: number;
}

const DEFAULT_CLI_TIMEOUT_MS = 15_000;
const DEFAULT_CLI_MAX_BUFFER = 256 * 1024;
const CONTAINER_MODE_MESSAGE = "Discovery runs in the worker image; showing curated defaults.";

function bareExecutableName(entry: string): string {
  const base = path.basename(entry.trim());
  return base.replace(/\.exe$/i, "");
}

function defaultExecRunner(
  file: string,
  args: string[],
  options: { timeoutMs: number; maxBuffer: number; env: Record<string, string | undefined> },
): Promise<CliExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        shell: false,
        timeout: options.timeoutMs,
        maxBuffer: options.maxBuffer,
        env: options.env as NodeJS.ProcessEnv,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        resolve({
          stdout: typeof stdout === "string" ? stdout : "",
          stderr: typeof stderr === "string" ? stderr : "",
          ...(error ? { error } : {}),
        });
      },
    );
  });
}

function isExecutableAllowlisted(
  candidate: string,
  providerDefault: string,
  allowedExecutables: string[],
): boolean {
  const normalizedCandidate = candidate.trim().toLowerCase();
  const normalizedDefault = providerDefault.trim().toLowerCase();
  if (!normalizedCandidate) return false;

  // Bare known default command is permitted if allowlist is empty or includes it.
  if (allowedExecutables.length === 0) {
    return normalizedCandidate === normalizedDefault;
  }

  return allowedExecutables.some((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) return false;
    if (trimmed === candidate) return true;
    const base = bareExecutableName(trimmed).toLowerCase();
    return base === normalizedCandidate || trimmed.toLowerCase() === normalizedCandidate;
  });
}

/**
 * Validate a caller-supplied `executable` query param against the allowlist.
 * Returns a clean error message if rejected.
 */
export function validateRequestedCliExecutable(
  provider: string,
  requestedExecutable: string | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { ok: true; executable: string } | { ok: false; message: string } {
  const defaultExec = defaultCliExecutable(provider.trim().toLowerCase());
  const requested = requestedExecutable?.trim();
  if (!requested) {
    return { ok: true, executable: defaultExec };
  }
  if (/[\r\n\0]/.test(requested)) {
    return { ok: false, message: "Invalid executable name." };
  }
  const policy = cliRuntimePolicyFromEnvironment(env);
  if (policy.allowedExecutables.length === 0 || !isExecutableAllowlisted(requested, defaultExec, policy.allowedExecutables)) {
    return { ok: false, message: "Requested executable is not in the server allowlist." };
  }
  return { ok: true, executable: requested };
}

function minimalCliEnv(
  provider: string,
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const base: Record<string, string | undefined> = {
    PATH: env.PATH,
    PATHEXT: env.PATHEXT,
    HOME: env.HOME,
    USERPROFILE: env.USERPROFILE,
    APPDATA: env.APPDATA,
    LOCALAPPDATA: env.LOCALAPPDATA,
    XDG_CONFIG_HOME: env.XDG_CONFIG_HOME,
    HTTP_PROXY: env.HTTP_PROXY,
    HTTPS_PROXY: env.HTTPS_PROXY,
    http_proxy: env.http_proxy,
    https_proxy: env.https_proxy,
    ALL_PROXY: env.ALL_PROXY,
    all_proxy: env.all_proxy,
    NO_PROXY: env.NO_PROXY,
    no_proxy: env.no_proxy,
    TERM: "dumb",
    NO_COLOR: "1",
  };
  if (provider === "agy" && env.CLI_AGY_LOCAL_PROXY) {
    base.HTTP_PROXY ??= env.CLI_AGY_LOCAL_PROXY;
    base.HTTPS_PROXY ??= env.CLI_AGY_LOCAL_PROXY;
  }
  if (provider === "cursor") {
    if (env.CURSOR_API_KEY) base.CURSOR_API_KEY = env.CURSOR_API_KEY;
  } else if (provider === "codex") {
    if (env.OPENAI_API_KEY) base.OPENAI_API_KEY = env.OPENAI_API_KEY;
    if (env.CODEX_API_KEY) base.CODEX_API_KEY = env.CODEX_API_KEY;
    if (env.CODEX_ACCESS_TOKEN) base.CODEX_ACCESS_TOKEN = env.CODEX_ACCESS_TOKEN;
  } else if (provider === "claude-code") {
    if (env.ANTHROPIC_API_KEY) base.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;
    if (env.ANTHROPIC_AUTH_TOKEN) base.ANTHROPIC_AUTH_TOKEN = env.ANTHROPIC_AUTH_TOKEN;
    if (env.CLAUDE_CODE_OAUTH_TOKEN) base.CLAUDE_CODE_OAUTH_TOKEN = env.CLAUDE_CODE_OAUTH_TOKEN;
  }
  return base;
}

export function discoverCliProviders(options: CliDiscoveryOptions = {}): DiscoveredProvider[] {
  const env = options.env ?? process.env;
  const policy = cliRuntimePolicyFromEnvironment(env);

  if (policy.workerMode === "container") {
    return KNOWN_CLI_PROVIDERS.map(({ id, label }): DiscoveredProvider => ({
      id,
      label,
      backendType: "cli",
      available: false,
      source: "curated",
      executable: defaultCliExecutable(id),
      message: CONTAINER_MODE_MESSAGE,
    }));
  }

  const providers: DiscoveredProvider[] = [];
  const seen = new Set<string>();

  for (const { id, label } of KNOWN_CLI_PROVIDERS) {
    seen.add(id.toLowerCase());
    const execName = defaultCliExecutable(id);
    seen.add(execName.toLowerCase());
    const resolved = resolveCliSpawnExecutable(execName, policy.allowedExecutables, env, policy.workerMode);
    const available = cliExecutableAvailable(resolved, env);
    providers.push({
      id,
      label,
      backendType: "cli",
      available,
      source: available ? "live" : "curated",
      executable: bareExecutableName(execName),
      ...(available ? {} : { message: "Executable not found on server." }),
    });
  }

  // Include additional allowlisted executables found on the server (bare name only).
  for (const allowed of policy.allowedExecutables) {
    const bare = bareExecutableName(allowed);
    if (!bare || seen.has(bare.toLowerCase())) continue;
    seen.add(bare.toLowerCase());
    const resolved = resolveCliSpawnExecutable(allowed, policy.allowedExecutables, env, policy.workerMode);
    const available = cliExecutableAvailable(resolved, env);
    providers.push({
      id: bare,
      label: bare,
      backendType: "cli",
      available,
      source: available ? "live" : "curated",
      executable: bare,
      ...(available ? {} : { message: "Executable not found on server." }),
    });
  }

  return providers;
}

export interface CliModelDiscoveryResult {
  models: DiscoveredModel[];
  reasoningEfforts: DiscoveredReasoningEffort[];
  source: "live" | "curated" | "mixed";
  message: string | null;
}

export async function discoverCliModels(
  provider: string,
  requestedExecutable?: string,
  options: CliDiscoveryOptions = {},
): Promise<CliModelDiscoveryResult> {
  const env = options.env ?? process.env;
  const runner = options.runner ?? defaultExecRunner;
  const policy = cliRuntimePolicyFromEnvironment(env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS;
  const maxBuffer = Math.min(options.maxBuffer ?? DEFAULT_CLI_MAX_BUFFER, policy.maxOutputBytes);
  const normalized = provider.trim().toLowerCase();
  const curatedModels = curatedModelsFor("cli", normalized);
  const curatedEfforts = curatedReasoningEffortsFor("cli", normalized);

  if (policy.workerMode === "container") {
    return {
      models: curatedModels,
      reasoningEfforts: curatedEfforts,
      source: "curated",
      message: CONTAINER_MODE_MESSAGE,
    };
  }

  const execCheck = validateRequestedCliExecutable(normalized, requestedExecutable, env);
  if (!execCheck.ok) {
    return {
      models: curatedModels,
      reasoningEfforts: curatedEfforts,
      source: "curated",
      message: execCheck.message,
    };
  }

  const allowlisted = isExecutableAllowlisted(
    execCheck.executable,
    defaultCliExecutable(normalized),
    policy.allowedExecutables,
  );
  if (!allowlisted) {
    return {
      models: curatedModels,
      reasoningEfforts: curatedEfforts,
      source: "curated",
      message: "Executable is not in the server allowlist; showing curated defaults.",
    };
  }

  const spawnTarget = resolveCliSpawnExecutable(
    execCheck.executable,
    policy.allowedExecutables,
    env,
    policy.workerMode,
  );
  if (!cliExecutableAvailable(spawnTarget, env)) {
    return {
      models: curatedModels,
      reasoningEfforts: curatedEfforts,
      source: "curated",
      message: "Executable not found on server; showing curated defaults.",
    };
  }

  const childEnv = minimalCliEnv(normalized, env);

  if (normalized === "agy") {
    const res = await runner(spawnTarget, ["models"], { timeoutMs, maxBuffer, env: childEnv });
    if (res.error) {
      const kind = classifyCliFailure(res.error, res.stderr, res.stdout);
      return {
        models: curatedModels,
        reasoningEfforts: curatedEfforts,
        source: "curated",
        message: messageForCliFailure(kind),
      };
    }
    const models = parseAgyModels(res.stdout);
    if (models.length === 0) {
      return {
        models: curatedModels,
        reasoningEfforts: curatedEfforts,
        source: "curated",
        message: "No models returned by CLI; showing curated defaults.",
      };
    }
    return {
      models,
      reasoningEfforts: curatedEfforts,
      source: curatedEfforts.length > 0 ? "mixed" : "live",
      message: null,
    };
  }

  if (normalized === "cursor") {
    let res = await runner(spawnTarget, ["models"], { timeoutMs, maxBuffer, env: childEnv });
    if (res.error && classifyCliFailure(res.error, res.stderr, res.stdout) === "unknown_command") {
      res = await runner(spawnTarget, ["--list-models"], { timeoutMs, maxBuffer, env: childEnv });
    }
    if (res.error) {
      const kind = classifyCliFailure(res.error, res.stderr, res.stdout);
      return {
        models: curatedModels,
        reasoningEfforts: curatedEfforts,
        source: "curated",
        message: messageForCliFailure(kind),
      };
    }
    const models = parseAgentModels(res.stdout);
    if (models.length === 0) {
      return {
        models: curatedModels,
        reasoningEfforts: curatedEfforts,
        source: "curated",
        message: "No models returned by CLI; showing curated defaults.",
      };
    }
    return {
      models,
      reasoningEfforts: curatedEfforts,
      source: "live",
      message: null,
    };
  }

  if (normalized === "codex") {
    const cached = discoverCodexCachedModels(env);
    if (cached.models.length > 0) {
      return {
        models: cached.models,
        reasoningEfforts: cached.reasoningEfforts.length > 0 ? cached.reasoningEfforts : curatedEfforts,
        source: "live",
        message: null,
      };
    }
  }

  return {
    models: curatedModels,
    reasoningEfforts: curatedEfforts,
    source: "curated",
    message: "Installed CLI does not support model listing; showing curated defaults.",
  };
}

const MAX_CODEX_MODELS_CACHE_BYTES = 4 * 1024 * 1024;
const KNOWN_EFFORTS = new Set<KnownReasoningEffort>(["none", "low", "medium", "high", "xhigh", "max"]);

function formatCodexEffortLabel(value: string): string {
  if (value === "xhigh") return "XHigh";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Read locally cached Codex CLI model catalog (`$CODEX_HOME/models_cache.json` or `~/.codex/models_cache.json`).
 * Safe & read-only: ignores missing, oversized, or malformed cache files and never exposes tokens/paths.
 */
export function discoverCodexCachedModels(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { models: DiscoveredModel[]; reasoningEfforts: DiscoveredReasoningEffort[] } {
  const codexHome = env.CODEX_HOME?.trim()
    || (env.HOME?.trim() ? path.join(env.HOME.trim(), ".codex") : undefined)
    || (env.USERPROFILE?.trim() ? path.join(env.USERPROFILE.trim(), ".codex") : undefined);
  if (!codexHome) return { models: [], reasoningEfforts: [] };

  const cachePath = path.join(codexHome, "models_cache.json");
  try {
    const stat = fs.statSync(cachePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CODEX_MODELS_CACHE_BYTES) {
      return { models: [], reasoningEfforts: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8")) as { models?: unknown };
    if (!Array.isArray(parsed?.models)) return { models: [], reasoningEfforts: [] };

    const seen = new Set<string>();
    const effortSet = new Set<string>();
    const models: DiscoveredModel[] = [];

    for (const raw of parsed.models) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const entry = raw as {
        slug?: unknown;
        id?: unknown;
        display_name?: unknown;
        visibility?: unknown;
        supported_reasoning_levels?: unknown;
      };
      if (typeof entry.visibility === "string" && entry.visibility !== "list") continue;
      const id = typeof entry.slug === "string" && entry.slug.trim()
        ? entry.slug.trim()
        : typeof entry.id === "string" && entry.id.trim()
          ? entry.id.trim()
          : "";
      if (!id || /\s/.test(id) || seen.has(id)) continue;
      seen.add(id);

      const label = typeof entry.display_name === "string" && entry.display_name.trim()
        ? entry.display_name.trim()
        : undefined;

      const modelEfforts: KnownReasoningEffort[] = [];
      if (Array.isArray(entry.supported_reasoning_levels)) {
        for (const lvl of entry.supported_reasoning_levels) {
          const val = typeof lvl === "string"
            ? lvl.trim().toLowerCase()
            : lvl && typeof lvl === "object" && typeof (lvl as { effort?: unknown }).effort === "string"
              ? (lvl as { effort: string }).effort.trim().toLowerCase()
              : "";
          if (!val || !isValidReasoningEffortValue(val)) continue;
          effortSet.add(val);
          if (KNOWN_EFFORTS.has(val as KnownReasoningEffort) && !modelEfforts.includes(val as KnownReasoningEffort)) {
            modelEfforts.push(val as KnownReasoningEffort);
          }
        }
      }

      models.push({
        id,
        ...(label ? { label } : {}),
        ...(modelEfforts.length > 0 ? { reasoningEfforts: modelEfforts } : {}),
        source: "live",
      });
    }

    const reasoningEfforts: DiscoveredReasoningEffort[] = Array.from(effortSet)
      .filter((v) => KNOWN_EFFORTS.has(v as KnownReasoningEffort))
      .map((value) => ({
        value,
        label: formatCodexEffortLabel(value),
        source: "live" as const,
      }));

    return { models, reasoningEfforts };
  } catch {
    return { models: [], reasoningEfforts: [] };
  }
}
