import { isReservedStudioCallName, studioOperation } from "../../../../../src/tools/studioToolCatalog";
import {
  ConfigurationValidationError,
  TOOL_IMPACTS,
  assertNoCredentials,
  createToolRecord,
  getMcpServerAlias,
  getMcpToolName,
  migrateToolRecord,
  nowIso,
  removeToolNodes,
  referencesTool,
  uid,
  validateTool,
  type McpDiscoverResponse,
  type McpImportToolSpec,
  type McpImportToolsRequest,
  type McpImportToolsResponse,
  type McpServerRegisteredToolSummary,
  type McpServerSummary,
  type ToolImpact,
  type ToolRecord,
} from "@multi-agent/types";
import type { CredentialGateway } from "../../../../../src/security/credentialGateway";
import {
  McpConfigurationError,
  discoverMcpServerTools,
  listConfiguredMcpServerAliases,
} from "../../../../../src/tools/mcpToolExecutor";
import type { StudioStore } from "../../../../../src/studio/contracts";
import type { RequestPrincipal } from "../../auth/principal";
import { PermissionDeniedError } from "../../auth/authorization";
import { ApiError } from "../shared/http";
import { requireResource } from "./resource";
import { requireCredentialMutationPermission } from "../../auth/credentialResourcePermissions";

const MCP_ALIAS_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const MAX_IMPORT_TOOLS = 100;
const MAX_TOOL_NAME_LENGTH = 128;
const MAX_DISPLAY_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 1000;

export interface StudioToolServiceOptions {
  mcpDiscoverImpl?: typeof discoverMcpServerTools;
  environment?: Readonly<Record<string, string | undefined>>;
  gateway?: CredentialGateway;
}

export class StudioToolService {
  private readonly mcpDiscoverImpl: typeof discoverMcpServerTools;
  private readonly environment: Readonly<Record<string, string | undefined>>;
  private readonly gateway?: CredentialGateway;

  constructor(
    private readonly store: StudioStore,
    options: StudioToolServiceOptions = {},
  ) {
    this.mcpDiscoverImpl = options.mcpDiscoverImpl ?? discoverMcpServerTools;
    this.environment = options.environment ?? process.env;
    this.gateway = options.gateway;
  }

  list(principal: RequestPrincipal) { return this.store.listTools(principal); }
  async get(id: string, principal: RequestPrincipal) { return requireResource(await this.store.getTool(id, principal), "Tool"); }
  async create(body: (NonNullable<Parameters<typeof createToolRecord>[0]> & { configuration?: ToolRecord['configuration'] }) | undefined, principal: RequestPrincipal) {
    assertNoCredentials(body); const defaults = createToolRecord(body);
    const tool = migrateToolRecord({ ...defaults, configuration: body?.configuration ?? defaults.configuration });
    assertNotReservedStudioTool(tool);
    requireCredentialMutationPermission(principal, tool);
    return this.store.saveTool({ ...tool, ownerId: principal.userId, tenantId: principal.tenantId, isSystem: false }, principal);
  }
  async duplicate(id: string, principal: RequestPrincipal) {
    const original = await this.get(id, principal); const stamp = nowIso();
    const copy = { ...structuredClone(original), id: uid("tool"), name: `${original.name} (copy)`, ownerId: principal.userId,
      tenantId: principal.tenantId, isSystem: false, createdAt: stamp, updatedAt: stamp };
    assertNotReservedStudioTool(copy);
    requireCredentialMutationPermission(principal, original);
    return this.store.saveTool(copy, principal);
  }
  async update(id: string, patch: Partial<Omit<ToolRecord, "id" | "createdAt">>, principal: RequestPrincipal) {
    assertNoCredentials(patch); const original = await this.get(id, principal);
    if (original.isSystem) throw new ApiError(403, "Cannot modify system tool");
    requireCredentialMutationPermission(principal, original, patch);
    const updated = { ...migrateToolRecord({ ...original, ...patch }), ...patch, id: original.id, ownerId: original.ownerId,
      tenantId: original.tenantId, isSystem: false, createdAt: original.createdAt, updatedAt: nowIso() };
    assertNotReservedStudioTool(updated);
    return this.store.saveTool(updated, principal);
  }
  async delete(id: string, removeReferences: boolean, principal: RequestPrincipal) {
    const original = await this.get(id, principal);
    if (original.isSystem) throw new ApiError(403, "Cannot delete system tool");
    requireCredentialMutationPermission(principal, original);
    const [workflows, agents] = await Promise.all([this.store.listWorkflows(principal), this.store.listAgents(principal)]);
    const referencingWorkflows = workflows.filter((workflow) => workflow.nodes.some((node) => referencesTool(node, id)));
    const referencingAgents = agents.filter((agent) => agent.tools.includes(id));
    if ((referencingWorkflows.length || referencingAgents.length) && !removeReferences) throw new ApiError(409, "Remove this tool’s nodes in the Graph Editor and agent assignments before deleting the tool.");
    if (!removeReferences) return this.store.deleteTool(id, principal);
    try {
      await this.store.transaction(async (transaction) => {
        for (const workflow of referencingWorkflows) await transaction.saveWorkflow({ ...removeToolNodes(workflow, id), updatedAt: nowIso() }, principal);
        for (const agent of referencingAgents) await transaction.saveAgent({ ...agent, tools: agent.tools.filter((toolId) => toolId !== id), updatedAt: nowIso() }, principal);
        await transaction.deleteTool(id, principal);
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(500, error instanceof Error ? error.message : String(error));
    }
  }

  async listMcpServers(principal: RequestPrincipal): Promise<{ servers: McpServerSummary[] }> {
    const tools = await this.store.listTools(principal);
    const configuredAliases = new Set(listConfiguredMcpServerAliases(this.environment));
    const grouped = new Map<string, McpServerRegisteredToolSummary[]>();

    for (const alias of configuredAliases) {
      grouped.set(alias, []);
    }

    for (const tool of tools) {
      const rawAlias = getMcpServerAlias(tool);
      if (!rawAlias) continue;
      const alias = rawAlias.toLowerCase();
      const list = grouped.get(alias) ?? [];
      list.push({
        id: tool.id,
        name: tool.name,
        toolName: getMcpToolName(tool) ?? "",
        enabled: tool.enabled,
      });
      grouped.set(alias, list);
    }

    const servers: McpServerSummary[] = Array.from(grouped.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([alias, registeredTools]) => {
        const sortedTools = [...registeredTools].sort((a, b) =>
          a.toolName !== b.toolName
            ? (a.toolName < b.toolName ? -1 : 1)
            : (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
        );
        return {
          alias,
          configured: configuredAliases.has(alias),
          registeredToolCount: sortedTools.length,
          registeredTools: sortedTools,
        };
      });

    return { servers };
  }

  async discoverMcpTools(
    alias: string,
    principal: RequestPrincipal,
    signal?: AbortSignal,
  ): Promise<McpDiscoverResponse> {
    const normalizedAlias = validateMcpAlias(alias);

    let discovered: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    try {
      discovered = await this.mcpDiscoverImpl({
        alias: normalizedAlias,
        gateway: this.gateway,
        environment: this.environment,
        credentialPrincipal: {
          tenantId: principal.tenantId,
          principalId: principal.userId,
        },
        signal,
      });
    } catch (error) {
      throw mapDiscoveryError(normalizedAlias, error);
    }

    const existingTools = await this.store.listTools(principal);
    const aliasLower = normalizedAlias.toLowerCase();
    const registeredByToolName = new Map<string, string>();
    for (const tool of existingTools) {
      const toolAlias = getMcpServerAlias(tool);
      const toolName = getMcpToolName(tool);
      if (toolAlias && toolName && toolAlias.toLowerCase() === aliasLower) {
        if (!registeredByToolName.has(toolName)) {
          registeredByToolName.set(toolName, tool.id);
        }
      }
    }

    return {
      alias: normalizedAlias,
      tools: discovered.map((tool) => {
        const existingId = registeredByToolName.get(tool.name);
        return {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...(existingId ? { alreadyRegisteredToolId: existingId } : {}),
        };
      }),
    };
  }

  async importMcpTools(
    alias: string,
    body: McpImportToolsRequest | undefined,
    principal: RequestPrincipal,
  ): Promise<McpImportToolsResponse> {
    requireCredentialMutationPermission(principal, { configuration: { server: alias || "mcp" } });
    const normalizedAlias = validateMcpAlias(alias);

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError(400, "Import request body must be a JSON object.");
    }
    assertNoCredentials(body);

    if (!Array.isArray(body.tools) || body.tools.length === 0 || body.tools.length > MAX_IMPORT_TOOLS) {
      throw new ApiError(400, `tools must be a non-empty array of at most ${MAX_IMPORT_TOOLS} tool specifications.`);
    }

    let assignToAgentId: string | undefined;
    if (body.assignToAgentId !== undefined) {
      if (typeof body.assignToAgentId !== "string") {
        throw new ApiError(400, "assignToAgentId must be a string.");
      }
      const trimmedAgentId = body.assignToAgentId.trim();
      if (trimmedAgentId) assignToAgentId = trimmedAgentId;
    }

    const specs = normalizeImportSpecs(body.tools);
    const aliasLower = normalizedAlias.toLowerCase();

    try {
      return await this.store.transaction(async (transaction) => {
        const existingTools = await transaction.listTools(principal);
        const existingByToolName = new Map<string, ToolRecord>();
        for (const tool of existingTools) {
          const toolAlias = getMcpServerAlias(tool);
          const toolName = getMcpToolName(tool);
          if (toolAlias && toolName && toolAlias.toLowerCase() === aliasLower) {
            if (!existingByToolName.has(toolName)) {
              existingByToolName.set(toolName, tool);
            }
          }
        }

        const agent = assignToAgentId ? await transaction.getAgent(assignToAgentId, principal) : null;
        if (assignToAgentId) {
          if (!agent) throw new ApiError(404, "Agent not found");
          if (agent.isSystem) throw new ApiError(403, "Cannot modify system agent");
        }

        const created: ToolRecord[] = [];
        const existing: ToolRecord[] = [];

        for (const spec of specs) {
          const matched = existingByToolName.get(spec.name);
          if (matched) {
            existing.push(matched);
            continue;
          }

          const defaults = createToolRecord({
            name: spec.displayName || `${normalizedAlias}:${spec.name}`,
            category: "mcp",
            description: spec.description,
            inputSchema: spec.inputSchema,
            impact: spec.impact,
            configuration: { server: normalizedAlias, tool: spec.name },
          });
          const migrated = migrateToolRecord({
            ...defaults,
            configuration: { server: normalizedAlias, tool: spec.name },
          });
          const candidate: ToolRecord = {
            ...migrated,
            ownerId: principal.userId,
            tenantId: principal.tenantId,
            isSystem: false,
          };
          assertNoCredentials(candidate);
          assertNotReservedStudioTool(candidate);
          const validationErrors = validateTool(candidate);
          if (validationErrors.length > 0) {
            throw new ApiError(400, validationErrors[0]!, validationErrors);
          }

          const saved = await transaction.saveTool(candidate, principal);
          created.push(saved);
          existingByToolName.set(spec.name, saved);
        }

        if (agent) {
          const importedIds = [...created, ...existing].map((tool) => tool.id);
          const mergedTools = Array.from(new Set([...agent.tools, ...importedIds]));
          const updatedAgent = await transaction.saveAgent(
            { ...agent, tools: mergedTools, updatedAt: nowIso() },
            principal,
          );
          return {
            alias: normalizedAlias,
            created,
            existing,
            assignedAgentId: updatedAgent.id,
            assignedAgentTools: updatedAgent.tools,
          };
        }

        return {
          alias: normalizedAlias,
          created,
          existing,
        };
      });
    } catch (error) {
      if (
        error instanceof ApiError ||
        error instanceof PermissionDeniedError ||
        error instanceof ConfigurationValidationError
      ) {
        throw error;
      }
      throw new ApiError(500, error instanceof Error ? error.message : String(error));
    }
  }
}

function assertNotReservedStudioTool(tool: Pick<ToolRecord, "id" | "name">): void {
  if (studioOperation(tool.id) || isReservedStudioCallName(tool.name)) {
    throw new ApiError(400, "Cannot use a reserved Studio tool identifier or call name");
  }
}

function validateMcpAlias(raw: string): string {
  const alias = String(raw ?? "").trim();
  if (!MCP_ALIAS_PATTERN.test(alias)) {
    throw new ApiError(
      400,
      "MCP server alias must start with a letter and contain only letters, digits, dots, hyphens, or underscores (max 64 characters).",
    );
  }
  return alias;
}

function mapDiscoveryError(alias: string, error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  const message = error instanceof Error ? error.message : "";
  if (
    error instanceof McpConfigurationError ||
    /has no server-configured endpoint|safe server-owned|valid HTTP\(S\) URL|embedded credentials/i.test(message)
  ) {
    return new ApiError(400, `MCP server "${alias}" is not configured or has an invalid endpoint.`);
  }
  return new ApiError(502, `Failed to discover tools from MCP server "${alias}".`);
}

interface NormalizedImportSpec {
  name: string;
  displayName?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  impact: ToolImpact;
}

function normalizeImportSpecs(rawSpecs: McpImportToolSpec[]): NormalizedImportSpec[] {
  const normalized: NormalizedImportSpec[] = [];
  const seenNames = new Set<string>();

  for (const raw of rawSpecs) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ApiError(400, "Each imported tool specification must be an object.");
    }
    if (typeof raw.name !== "string" || /[\r\n\0]/.test(raw.name)) {
      throw new ApiError(400, "Each imported tool requires a valid non-empty name.");
    }
    const name = raw.name.trim();
    if (!name || name.length > MAX_TOOL_NAME_LENGTH) {
      throw new ApiError(400, `Imported tool name must be between 1 and ${MAX_TOOL_NAME_LENGTH} characters.`);
    }

    let displayName: string | undefined;
    if (raw.displayName !== undefined) {
      if (typeof raw.displayName !== "string") {
        throw new ApiError(400, `displayName for tool "${name}" must be a string.`);
      }
      const trimmedDisplay = raw.displayName.trim();
      if (trimmedDisplay.length > MAX_DISPLAY_NAME_LENGTH) {
        throw new ApiError(400, `displayName for tool "${name}" exceeds ${MAX_DISPLAY_NAME_LENGTH} characters.`);
      }
      if (trimmedDisplay) displayName = trimmedDisplay;
    }

    let description = "";
    if (raw.description !== undefined) {
      if (typeof raw.description !== "string") {
        throw new ApiError(400, `description for tool "${name}" must be a string.`);
      }
      description = raw.description.slice(0, MAX_DESCRIPTION_LENGTH);
    }

    let inputSchema: Record<string, unknown> = { type: "object", properties: {} };
    if (raw.inputSchema !== undefined) {
      if (!raw.inputSchema || typeof raw.inputSchema !== "object" || Array.isArray(raw.inputSchema)) {
        throw new ApiError(400, `inputSchema for tool "${name}" must be a JSON object.`);
      }
      inputSchema = { ...raw.inputSchema };
    }

    let impact: ToolImpact = "external";
    if (raw.impact !== undefined) {
      if (!TOOL_IMPACTS.includes(raw.impact)) {
        throw new ApiError(400, `impact for tool "${name}" must be one of: ${TOOL_IMPACTS.join(", ")}.`);
      }
      impact = raw.impact;
    }

    if (seenNames.has(name)) continue;
    seenNames.add(name);
    normalized.push({ name, displayName, description, inputSchema, impact });
  }

  return normalized;
}
