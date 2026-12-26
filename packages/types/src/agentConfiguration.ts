import type { AgentBackend, AgentModelSettings, AgentRecord, WorkflowDefinition } from "./index";
import { isValidModelId, isValidProviderId, isValidReasoningEffortValue, type KnownReasoningEffort } from "./capabilityCatalog";
import { isMemoryNamespace } from "./memory";

interface SettingSchema { key: Exclude<keyof AgentModelSettings, "reasoningEffort">; label: string; min: number; max: number; step: number }
const sampling: SettingSchema[] = [
  { key: "temperature", label: "Temperature", min: 0, max: 2, step: 0.1 },
  { key: "topP", label: "Top P", min: 0, max: 1, step: 0.05 },
  { key: "maxTokens", label: "Maximum output tokens", min: 1, max: 65536, step: 1 },
];
/** Shared UI/runtime capability registry. Omitted settings use provider/model defaults. */
export const API_PROVIDER_SCHEMAS: Record<string, SettingSchema[]> = {
  openai: sampling,
  anthropic: sampling.map((field) => field.key === "temperature" ? { ...field, max: 1 } : field),
  google: sampling,
  gemini: sampling,
};
export function reasoningEffortOptions(backend: AgentBackend): KnownReasoningEffort[] {
  if (backend.type === "cli" && backend.provider === "agy") {
    const model = backend.model?.trim() ?? "";
    if (
      /^(?:gemini-4-)?(?:neon|hydrogen)(?:-(?:low|medium|high|xhigh))?$/i.test(model) ||
      /^gemini-helium(?:-(?:low|medium|high|xhigh))?$/i.test(model)
    ) {
      return ["low", "medium", "high", "xhigh"];
    }
    return ["none", "low", "medium", "high", "xhigh", "max"];
  }
  if ((backend.type === "api" && backend.provider.toLowerCase() === "openai") ||
      (backend.type === "cli" && backend.provider.toLowerCase() === "codex")) {
    return ["low", "medium", "high"];
  }
  return [];
}

export function modelSettingsSchema(backend: AgentBackend): SettingSchema[] {
  if (backend.type === "local") return sampling;
  if (backend.type !== "api") return [];
  const fields = API_PROVIDER_SCHEMAS[backend.provider.toLowerCase()] ?? [];
  // OpenAI reasoning models do not support the ordinary sampling controls.
  return backend.provider.toLowerCase() === "openai" && /^(o[134](?:-|$)|gpt-5)/i.test(backend.model)
    ? fields.filter((field) => field.key === "maxTokens") : fields;
}

const secretKey = /^(?:.*[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|oauth[_-]?token|password|secret|authorization|credentials?|private[_-]?key)$/i;
export function credentialIssues(value: unknown): string[] {
  let found = false;
  const visit = (item: unknown) => {
    if (typeof item === "string") {
      if (/\b(?:sk-|AIza)[a-zA-Z0-9_-]{12,}|Bearer\s+(?!\[redacted\])\S+|-----BEGIN .*PRIVATE KEY-----|(?:api[_-]?key|password|secret|token)\s*[:=]\s*(?!\[redacted\])[^\s"},]+/i.test(item)) found = true;
      try { const url = new URL(item); if (url.username || url.password || [...url.searchParams.keys()].some((key) => secretKey.test(key) || /token/i.test(key))) found = true; } catch { /* ordinary text */ }
    } else if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === "object") for (const [key, child] of Object.entries(item)) {
      const boundedAlias = key === "credentialAlias" && typeof child === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(child);
      if (!boundedAlias && (secretKey.test(key) || /apiKey|accessToken|refreshToken|clientSecret|authToken|privateKey|password|secret|authorization|credential|^token$|^env$/i.test(key)) && child !== undefined) found = true;
      visit(child);
    }
  };
  visit(value);
  return found ? ["Credentials belong in server runtime configuration, not agent or workflow data."] : [];
}
export class ConfigurationValidationError extends Error {}

export function assertNoCredentials(value: unknown): void {
  const issues = credentialIssues(value);
  if (issues.length) throw new ConfigurationValidationError(issues[0]);
}

export function validateAgent(agent: AgentRecord): string[] {
  const errors = credentialIssues(agent);
  const backend = agent?.backend;
  if (typeof agent?.name !== "string" || !agent.name.trim()) errors.push("Name is required.");
  if (!backend || !["api", "cli", "local", "process", "webhook"].includes(backend.type)) return [...errors, "A valid backend type is required."];
  if (["api", "cli", "local"].includes(backend.type)) {
    if (typeof backend.provider !== "string" || !backend.provider.trim()) {
      errors.push("Backend provider is required.");
    } else if (!isValidProviderId(backend.provider)) {
      errors.push("Backend provider must be 1–128 characters without whitespace or control characters.");
    }
  }
  if ((backend.type === "api" || backend.type === "local")) {
    if (typeof backend.model !== "string" || !backend.model.trim()) {
      errors.push("Model is required for API and local backends.");
    } else if (!isValidModelId(backend.model)) {
      errors.push("Model ID must be 1–128 characters without whitespace or control characters.");
    }
  } else if (backend.type === "cli" && backend.model !== undefined && backend.model !== "" && !isValidModelId(backend.model)) {
    errors.push("Model ID must be 1–128 characters without whitespace or control characters.");
  }
  if (backend.type === "process") {
    if (typeof backend.command !== "string" || !backend.command.trim() || /[\r\n\0]/.test(backend.command)) errors.push("Process backend requires a valid command.");
    if (backend.args && (!Array.isArray(backend.args) || backend.args.some((arg) => typeof arg !== "string" || arg.includes("\0")))) errors.push("Process arguments must be an array of strings.");
    if (backend.workspaceRoot && (!/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(backend.workspaceRoot) || /[\r\n\0]/.test(backend.workspaceRoot))) errors.push("Workspace root must be an absolute path.");
  }
  if (backend.type === "webhook") {
    if (typeof backend.url !== "string" || !backend.url.trim()) {
      errors.push("Webhook backend requires a URL.");
    } else {
      try {
        const parsed = new URL(backend.url);
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) {
          errors.push("Webhook URL must be HTTP(S) without embedded credentials or a fragment.");
        }
      } catch {
        errors.push("Webhook URL is invalid.");
      }
    }
    if (backend.method && !["POST", "PUT"].includes(backend.method)) errors.push("Webhook method must be POST or PUT.");
    if (backend.credentialAlias && (typeof backend.credentialAlias !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(backend.credentialAlias))) {
      errors.push("Webhook credential alias must be 1-64 characters matching [A-Za-z0-9._-].");
    }
    if (backend.timeoutMs !== undefined && (!Number.isInteger(backend.timeoutMs) || backend.timeoutMs < 500 || backend.timeoutMs > 300000)) {
      errors.push("Webhook timeout must be an integer between 500ms and 300000ms.");
    }
    if (backend.headers && typeof backend.headers === "object") {
      for (const [key] of Object.entries(backend.headers)) {
        if (/^authorization$/i.test(key)) {
          errors.push("Authorization headers belong in server runtime configuration or credential broker, not agent definition.");
        }
      }
    }
  }
  if (agent.enabled !== undefined && typeof agent.enabled !== "boolean") errors.push("Enabled must be a boolean.");
  if (typeof agent.systemPrompt !== "string" || typeof agent.description !== "string") errors.push("Prompt and description must be strings.");
  if (!Array.isArray(agent.tools) || agent.tools.some((id) => typeof id !== "string" || !id.trim())) errors.push("Tool IDs must be nonempty strings.");
  if (agent.skills !== undefined) {
    if (!Array.isArray(agent.skills) || agent.skills.some((id) => typeof id !== "string" || !id.trim())) {
      errors.push("Skill IDs must be nonempty strings.");
    } else if (new Set(agent.skills).size !== agent.skills.length) {
      errors.push("Skill IDs must be unique.");
    }
  }
  if (agent.executionMode !== undefined && agent.executionMode !== "single_turn" && agent.executionMode !== "react") {
    errors.push('executionMode must be "single_turn" or "react".');
  }
  if (agent.maxToolSteps !== undefined) {
    const n = Number(agent.maxToolSteps);
    if (!Number.isFinite(n) || Math.trunc(n) < 1 || Math.trunc(n) > 10) {
      errors.push("maxToolSteps must be an integer between 1 and 10.");
    }
  }
  if (!agent.metadata || typeof agent.metadata !== "object" || Array.isArray(agent.metadata) || Object.entries(agent.metadata).some(([key, value]) => !key.trim() || !["string", "number", "boolean"].includes(typeof value))) errors.push("Metadata values must be strings, numbers, or booleans.");
  if ((backend.type === "api" || backend.type === "local" || backend.type === "cli") && backend.settings) {
    const fields = modelSettingsSchema(backend);
    for (const [key, value] of Object.entries(backend.settings)) {
      if (key === "reasoningEffort") {
        if (!isValidReasoningEffortValue(value)) {
          errors.push("Invalid reasoningEffort: must be 1–64 characters matching [A-Za-z0-9][A-Za-z0-9._:-]*.");
        }
        continue;
      }
      if (backend.type === "cli") {
        errors.push(`Invalid or unsupported model setting: ${key}.`);
        continue;
      }
      const schema = fields.find((field) => field.key === key);
      if (!schema || typeof value !== "number" || !Number.isFinite(value) || value < schema.min || value > schema.max || (schema.step === 1 && !Number.isInteger(value))) errors.push(`Invalid or unsupported model setting: ${key}.`);
    }
    if (backend.type === "api" && backend.provider.toLowerCase() === "anthropic" && backend.settings.temperature !== undefined && backend.settings.topP !== undefined) errors.push("Choose temperature or Top P for Anthropic, not both.");
  }
  if (backend.type === "local" && backend.baseUrl) {
    try { const url = new URL(backend.baseUrl); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error(); }
    catch { errors.push("Base URL must be an HTTP(S) URL without credentials, query parameters, or a fragment."); }
  }
  const policy = agent.executionPolicy;
  if (policy?.workspaceRoot && (!/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(policy.workspaceRoot) || /[\r\n\0]/.test(policy.workspaceRoot))) errors.push("Workspace root must be an absolute path without control characters.");
  if (policy?.allowedCommands && (!Array.isArray(policy.allowedCommands) || policy.allowedCommands.some((command) => typeof command !== "string" || !command.trim() || /[\r\n\0]/.test(command)))) errors.push("Allowed commands must be nonempty, one per line.");
  if (policy?.shell === "disabled" && policy.allowedCommands?.length) errors.push("Remove allowed commands or enable restricted shell access.");
  if (policy?.filesystem && !["none", "read", "read-write"].includes(policy.filesystem)) errors.push("Invalid filesystem policy.");
  if (policy?.shell && !["disabled", "restricted", "full"].includes(policy.shell)) errors.push("Invalid shell policy.");
  if (policy?.network !== undefined && typeof policy.network !== "boolean") errors.push("Network policy must be a boolean.");
  if (backend.type === "cli" && (backend.executable && /[\r\n\0]/.test(backend.executable) || backend.args && (!Array.isArray(backend.args) || backend.args.some((arg) => typeof arg !== "string" || arg.includes("\0"))))) errors.push("Invalid executable or argument list.");
  if (agent.memory) {
    const memory = agent.memory;
    if (typeof memory.enabled !== "boolean" || memory.type !== "run" || !["agent", "node"].includes(memory.scope) || !["read", "write", "read_write"].includes(memory.mode) || !Number.isInteger(memory.maxEntries) || memory.maxEntries < 1 || memory.maxEntries > 100) errors.push("Memory must use run scope with 1–100 entries and a valid read/write mode.");
    const boundedInteger = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
    if (memory.shortTerm && (typeof memory.shortTerm.enabled !== "boolean" || (memory.shortTerm.maxTokens !== undefined && !boundedInteger(memory.shortTerm.maxTokens, 64, 8192)))) errors.push("Short-term memory requires an enabled flag and a context budget of 64–8192 tokens.");
    const longTerm = memory.longTerm;
    if (longTerm) {
      if (typeof longTerm.enabled !== "boolean" || (longTerm.required !== undefined && typeof longTerm.required !== "boolean")) errors.push("Long-term enabled and required settings must be booleans.");
      if (longTerm.readableNamespaces && (!Array.isArray(longTerm.readableNamespaces) || longTerm.readableNamespaces.length > 20 || !longTerm.readableNamespaces.every(isMemoryNamespace))) errors.push("Readable memory namespaces must be valid explicit scopes (maximum 20).");
      if (longTerm.writableNamespace && !isMemoryNamespace(longTerm.writableNamespace)) errors.push("Writable memory namespace is invalid.");
      if (longTerm.kinds && (!Array.isArray(longTerm.kinds) || !longTerm.kinds.length || longTerm.kinds.some((kind) => !["semantic", "episodic", "procedural"].includes(kind)))) errors.push("Select at least one valid long-term memory kind.");
      if (longTerm.writeMode && !["hot_path", "background"].includes(longTerm.writeMode)) errors.push("Invalid memory write mode.");
      if (longTerm.retrieval?.maxMemories !== undefined && !boundedInteger(longTerm.retrieval.maxMemories, 1, 50)) errors.push("Memory retrieval count must be between 1 and 50.");
      if (longTerm.retrieval?.maxTokens !== undefined && !boundedInteger(longTerm.retrieval.maxTokens, 64, 8192)) errors.push("Memory context budget must be between 64 and 8192 tokens.");
      if (longTerm.retrieval?.minScore !== undefined && (typeof longTerm.retrieval.minScore !== "number" || !Number.isFinite(longTerm.retrieval.minScore) || longTerm.retrieval.minScore < 0 || longTerm.retrieval.minScore > 1)) errors.push("Memory minimum score must be between 0 and 1.");
    }
  }
  return errors;
}

/** Remove only this agent's node instances and their incident edges. */
export function removeAgentNodes(workflow: WorkflowDefinition, agentId: string): WorkflowDefinition {
  const removed = new Set(workflow.nodes.filter((node) => node.type === "agent" && (node.config as { agentId?: string }).agentId === agentId).map((node) => node.id));
  return { ...workflow, nodes: workflow.nodes.filter((node) => !removed.has(node.id)), edges: workflow.edges.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)) };
}
