import { execFile } from "node:child_process";
import path from "node:path";
import type { DiscoveredModel, DiscoveredProvider, DiscoveredReasoningEffort } from "@multi-agent/types";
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

const DEFAULT_CLI_TIMEOUT_MS = 4000;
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
    TERM: "dumb",
    NO_COLOR: "1",
  };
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

  return {
    models: curatedModels,
    reasoningEfforts: curatedEfforts,
    source: "curated",
    message: "Installed CLI does not support model listing; showing curated defaults.",
  };
}
