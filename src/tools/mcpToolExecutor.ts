import { randomUUID } from "node:crypto";
import type { CredentialGateway } from "../security/credentialGateway";
import { credentialEnvironmentName, credentialGatewayFromEnvironment } from "../security/credentialGateway";
import type { ToolExecutionInput, ToolExecutor } from "./types";
import { mcpEnvironmentKey, mcpManagedPolicy } from "./mcpManagedPolicy";

export type McpFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const MCP_ENDPOINT_ENV_PATTERN = /^TOOL_MCP_([A-Z0-9_]+)_URL$/;
const MAX_DISCOVERY_PAGES = 10;
const MAX_DISCOVERY_TOOLS = 200;
const MAX_TOOL_NAME_LENGTH = 128;
const MAX_TOOL_DESCRIPTION_LENGTH = 1000;

export class McpConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpConfigurationError";
  }
}

export class McpUpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpUpstreamError";
  }
}

export interface DiscoverMcpServerToolsOptions {
  alias: string;
  gateway?: CredentialGateway;
  fetchImpl?: McpFetch;
  environment?: Readonly<Record<string, string | undefined>>;
  credentialPrincipal: { tenantId: string; principalId: string };
  runId?: string;
  signal?: AbortSignal;
}

export interface DiscoveredMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Enumerate server-configured MCP aliases from environment variables matching
 * `TOOL_MCP_<ALIAS>_URL`. Never exposes raw endpoint URLs or credentials.
 */
export function listConfiguredMcpServerAliases(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const aliases = new Set<string>();
  for (const [key, rawValue] of Object.entries(environment)) {
    const match = MCP_ENDPOINT_ENV_PATTERN.exec(key);
    if (!match) continue;
    if (typeof rawValue !== "string" || !rawValue.trim()) continue;
    const normalized = match[1]!.toLowerCase();
    try {
      const validAlias = serverAlias(normalized);
      if (mcpEnvironmentKey(validAlias, "URL") !== key) continue;
      safeEndpoint(rawValue.trim());
      aliases.add(validAlias);
    } catch {
      // Skip invalid aliases or unsafe/malformed endpoints.
    }
  }
  return Array.from(aliases).sort();
}

/**
 * Connect to a server-configured MCP endpoint using a single-use credential
 * lease and enumerate its tools via Streamable HTTP (`initialize`,
 * `notifications/initialized`, `tools/list`).
 */
export async function discoverMcpServerTools(
  options: DiscoverMcpServerToolsOptions,
): Promise<DiscoveredMcpTool[]> {
  const alias = serverAlias(options.alias);
  const environment = options.environment ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = environment[mcpEnvironmentKey(alias, "URL")];
  if (!endpoint || !endpoint.trim()) {
    throw new McpConfigurationError(`MCP server "${alias}" has no server-configured endpoint.`);
  }
  const url = safeEndpoint(endpoint.trim());
  if (!options.credentialPrincipal?.tenantId || !options.credentialPrincipal?.principalId) {
    throw new McpConfigurationError("MCP discovery requires an authenticated principal context.");
  }
  const gateway = options.gateway ?? credentialGatewayFromEnvironment(environment);
  const runId = options.runId?.trim() || `mcp-discover-${randomUUID()}`;
  const toolId = `mcp-discover:${alias}`;
  const leaseRequest = {
    provider: "mcp" as const,
    alias,
    tenantId: options.credentialPrincipal.tenantId,
    principalId: options.credentialPrincipal.principalId,
    runId,
    toolId,
    purpose: "mcp",
  };
  const lease = await gateway.issue(leaseRequest);
  const token = await gateway.consume(lease, leaseRequest);
  const headers: Record<string, string> = {
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const initialized = await rpc(
    fetchImpl,
    url,
    headers,
    "initialize",
    {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "multi-agent-platform", version: "1.0" },
    },
    options.signal,
  );
  const sessionId = initialized.sessionId;
  const sessionHeaders = sessionId ? { ...headers, "Mcp-Session-Id": sessionId } : headers;
  await rpc(fetchImpl, url, sessionHeaders, "notifications/initialized", undefined, options.signal, true);

  const discovered: DiscoveredMcpTool[] = [];
  const seenNames = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < MAX_DISCOVERY_PAGES && discovered.length < MAX_DISCOVERY_TOOLS; page += 1) {
    const response = await rpc(
      fetchImpl,
      url,
      sessionHeaders,
      "tools/list",
      cursor !== undefined ? { cursor } : {},
      options.signal,
    );
    const result = response.result;
    if (!result || typeof result !== "object" || Array.isArray(result)) break;
    const rawTools = (result as { tools?: unknown }).tools;
    if (Array.isArray(rawTools)) {
      for (const entry of rawTools) {
        if (discovered.length >= MAX_DISCOVERY_TOOLS) break;
        const sanitized = sanitizeDiscoveredTool(entry);
        if (!sanitized || seenNames.has(sanitized.name)) continue;
        seenNames.add(sanitized.name);
        discovered.push(sanitized);
      }
    }
    const nextCursor = (result as { nextCursor?: unknown }).nextCursor;
    if (typeof nextCursor !== "string" || !nextCursor.trim() || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return discovered;
}

/** Minimal Streamable HTTP MCP client with server-owned endpoint/token configuration. */
export class McpToolExecutor implements ToolExecutor {
  constructor(
    private readonly gateway: CredentialGateway = credentialGatewayFromEnvironment(),
    private readonly fetchImpl: McpFetch = fetch,
    private readonly environment: Readonly<Record<string, string | undefined>> = process.env,
  ) {}

  async execute({ tool, input, signal, runId, credentialPrincipal, agentId, idempotencyKey }: ToolExecutionInput): Promise<Record<string, unknown>> {
    const alias = serverAlias(tool.configuration.server ?? tool.configuration.provider);
    const toolName = String(tool.configuration.tool ?? tool.configuration.toolName ?? "").trim();
    if (!toolName || toolName.length > 128 || /[\r\n\0]/.test(toolName)) throw new Error("MCP tool requires a safe configuration.tool name.");
    const endpoint = this.environment[mcpEnvironmentKey(alias, "URL")];
    if (!endpoint) throw new McpConfigurationError(`MCP server "${alias}" has no server-configured endpoint.`);
    const url = safeEndpoint(endpoint);
    if (!credentialPrincipal || !runId) throw new Error("MCP tool requires an authenticated run context.");
    const policy = mcpManagedPolicy(tool, this.environment)!;
    const structured = tool.configuration.resultMode === "structured";
    const docsFinalizer = alias === "local-documentation" && toolName === "pga-docs-finalize";
    if ((structured && (!policy.tenants.size || !policy.tools.size)) ||
        (policy.tenants.size && !policy.tenants.has(credentialPrincipal.tenantId)) ||
        (policy.tools.size && !policy.tools.has(toolName)) ||
        (policy.writeTools.has(toolName) && tool.impact !== "write")) {
      throw new Error("MCP integration is not authorized for this organization, tool, or impact.");
    }
    const lease = await this.gateway.issue({ provider: "mcp", alias, tenantId: credentialPrincipal.tenantId, principalId: credentialPrincipal.principalId, runId, toolId: tool.id, purpose: "mcp" });
    const token = await this.gateway.consume(lease, { provider: "mcp", alias, tenantId: credentialPrincipal.tenantId, principalId: credentialPrincipal.principalId, runId, toolId: tool.id, purpose: "mcp" });
    const headers = { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const initialized = await rpc(this.fetchImpl, url, headers, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "multi-agent-platform", version: "1.0" } }, signal);
    const sessionId = initialized.sessionId;
    const sessionHeaders = sessionId ? { ...headers, "Mcp-Session-Id": sessionId } : headers;
    await rpc(this.fetchImpl, url, sessionHeaders, "notifications/initialized", undefined, signal, true);
    const result = await rpc(this.fetchImpl, url, sessionHeaders, "tools/call", {
      name: toolName,
      arguments: docsFinalizer && structured
        ? documentationFinalizerInput(input)
        : structured ? input : input.arguments && typeof input.arguments === "object" && !Array.isArray(input.arguments) ? input.arguments : input,
      ...(structured ? { _meta: { "studio.dev/run": { runId, tenantId: credentialPrincipal.tenantId, toolId: tool.id, agentId, idempotencyKey } } } : {}),
    }, signal);
    if (structured) {
      const payload = result.result?.structuredContent;
      if (result.result?.isError || !payload || typeof payload !== "object" || Array.isArray(payload)) {
        const detail = Array.isArray(result.result?.content)
          ? result.result.content
              .map((part: { text?: unknown }) => (typeof part?.text === "string" ? part.text.trim() : ""))
              .filter(Boolean)
              .join(" ")
              .slice(0, 500)
          : "";
        throw new Error(detail || "MCP tool did not return a structured object.");
      }
      if (docsFinalizer) {
        return { ...payload, deliveryOutcome: documentationDeliveryOutcome(payload) };
      }
      return payload;
    }
    return { server: alias, tool: toolName, result: result.result };
  }
}

function documentationFinalizerInput(input: Record<string, unknown>) {
  const results = input.nodeResults;
  if (!results || typeof results !== "object" || Array.isArray(results)) return input;
  const requiredNodes = [
    "pga-docs-input", "pga-docs-legacy", "pga-docs-reconcile",
    "pga-docs-writer", "pga-docs-writer-revised", "pga-docs-review", "pga-docs-review-revised",
  ];
  const nodeResults = Object.fromEntries(requiredNodes
    .filter(node => Object.hasOwn(results, node))
    .map(node => [node, (results as Record<string, unknown>)[node]]));
  // The finalizer reads only these outputs. Handoffs and intermediate briefs can
  // otherwise duplicate the evidence and drafts several times in one request.
  return { nodeResults };
}

function documentationDeliveryOutcome(payload: Record<string, unknown>) {
  const pages = Array.isArray(payload.pages) ? payload.pages : [];
  const items = pages.flatMap(page => {
    if (typeof page?.slug !== "string" || typeof page.publication?.status !== "string") return [];
    return [{ id: page.slug, status: page.publication.status, path: page.publication.path }];
  });
  const delivered = items.filter(item => ["created", "updated", "already_current"].includes(item.status)).length;
  const reviewer = payload.reviewer as { issues?: unknown } | undefined;
  const issues = [payload.verificationIssues, reviewer?.issues].flatMap(value =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [],
  );
  const counts = { delivered, total: pages.length, notDelivered: pages.length - delivered };
  if (payload.status === "needs_review") {
    return {
      status: "needs_review", code: "DOCS_SKIPPED_REVIEW",
      summary: "مستندات نیاز به بازبینی دارند", issues, items, counts,
      reason: issues[0] ?? "بازبینی یا اعتبارسنجی انتشار تأیید نشده است.",
    };
  }
  if (payload.status === "review_passed" && delivered > 0 && delivered === pages.length) {
    return { status: "delivered", summary: "مستندات در Fumadocs ثبت شدند", items, counts };
  }
  return {
    status: "blocked", code: "DOCS_NOT_PUBLISHED",
    summary: "تحویل مستندات کامل نشد", items, counts,
    reason: pages.length ? "وضعیت ثبت صفحات را بررسی کنید." : "گردش کار هیچ صفحه‌ای برای انتشار برنگرداند.",
  };
}

async function rpc(fetchImpl: McpFetch, url: URL, headers: Record<string, string>, method: string, params: unknown, signal: AbortSignal | undefined, notification = false) {
  const response = await fetchImpl(url, { method: "POST", headers, signal, redirect: "error", body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: `${Date.now()}-${Math.random().toString(36).slice(2)}` }), method, ...(params === undefined ? {} : { params }) }) });
  const body = await parseResponse(response);
  if (!response.ok) throw new McpUpstreamError(`MCP server returned ${response.status}.`);
  if (body?.error) throw new McpUpstreamError(`MCP request "${method}" failed.`);
  return { result: body?.result, sessionId: response.headers.get("mcp-session-id") ?? undefined };
}

async function parseResponse(response: Response): Promise<any> {
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("text/event-stream")) {
    const text = await response.text();
    const data = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0)
      .at(-1);
    if (!data) return {};
    try {
      return JSON.parse(data);
    } catch {
      return { text: data };
    }
  }
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { text };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeDiscoveredTool(entry: unknown): DiscoveredMcpTool | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  if (typeof record.name !== "string" || /[\r\n\0]/.test(record.name)) return null;
  const name = record.name.trim();
  if (!name || name.length > MAX_TOOL_NAME_LENGTH) return null;
  const description = typeof record.description === "string"
    ? record.description.slice(0, MAX_TOOL_DESCRIPTION_LENGTH)
    : "";
  const inputSchema = isPlainObject(record.inputSchema)
    ? { ...record.inputSchema }
    : { type: "object", properties: {} };
  return { name, description, inputSchema };
}

function serverAlias(value: string | number | boolean | undefined) { const alias = String(value ?? "").trim(); if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(alias)) throw new McpConfigurationError("MCP tool requires a safe server-owned configuration.server alias."); return alias; }
export function mcpCredentialEnvironmentName(alias: string) { return credentialEnvironmentName({ provider: "mcp", alias }); }
function safeEndpoint(raw: string) { let url: URL; try { url = new URL(raw); } catch { throw new McpConfigurationError("MCP endpoint must be a valid HTTP(S) URL."); } if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new McpConfigurationError("MCP endpoint must be HTTP(S) without embedded credentials."); return url; }
