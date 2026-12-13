import { nowIso } from "@multi-agent/types";
import type { StudioStore } from "../../../../src/studio/contracts";
import { studioOperation } from "../../../../src/tools/studioToolCatalog";
import type { StudioToolGrant, StudioToolPolicy } from "../../../../src/tools/studioToolContracts";
import type { RequestPrincipal } from "../auth/principal";
import { ApiError, CodedApiError } from "../api/shared/http";
import { parseStudioScope } from "./studioAgentCreationPolicy";
import { accessLevel, dataOnlyFingerprint, StudioOperationError } from "./studioToolPolicyService";

export class StudioToolPolicyAdmin {
  constructor(private readonly store: StudioStore) {}

  private async target(store: StudioStore, agentId: string, principal: RequestPrincipal): Promise<void> {
    if (principal.principalKind === "service" || !principal.permissions?.includes("agent_org.manage")) {
      throw new ApiError(403, "Permission denied");
    }
    const agent = await store.getAgent(agentId, { ...principal, principalKind: "service", allowOwnershipBypass: true });
    if (!agent || agent.isSystem || agent.tenantId !== principal.tenantId) throw new ApiError(404, "Agent not found");
  }

  async get(agentId: string, principal: RequestPrincipal) {
    await this.target(this.store, agentId, principal);
    return await this.store.getStudioToolPolicy(principal.tenantId, agentId)
      ?? { agentId, tenantId: principal.tenantId, version: 0, invocation: [], delegation: [] };
  }

  async put(agentId: string, principal: RequestPrincipal, input: Record<string, unknown>): Promise<StudioToolPolicy> {
    if (!input || typeof input !== "object" || Object.keys(input).some((key) => !["version", "invocation", "delegation"].includes(key))
      || typeof input.version !== "number" || !Number.isSafeInteger(input.version) || input.version < 0
      || !Array.isArray(input.invocation) || !Array.isArray(input.delegation)) {
      throw new ApiError(400, "Provide the current version and invocation and delegation arrays.");
    }
    const expected = input.version;
    return this.store.transaction(async (store) => {
      await this.target(store, agentId, principal);
      const current = await store.getStudioToolPolicy(principal.tenantId, agentId);
      if ((current?.version ?? 0) !== expected) throw new CodedApiError(409, "Tool policy changed.", "POLICY_CONFLICT");
      const parse = async (entries: unknown[], delegation: boolean): Promise<StudioToolGrant[]> => {
        if (entries.length > 100) throw new ApiError(400, "Use at most 100 grants.");
        const grants: StudioToolGrant[] = [];
        for (const raw of entries) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(400, "Invalid tool grant.");
          const { toolId, accessLevel: level, resourceScope } = raw as Record<string, unknown>;
          if (Object.keys(raw).some((key) => !["toolId", "accessLevel", "resourceScope", "toolFingerprint"].includes(key))
            || typeof toolId !== "string" || (level !== "read" && level !== "write")) throw new ApiError(400, "Invalid tool grant.");
          const tool = await store.getTool(toolId, { ...principal, principalKind: "service", allowOwnershipBypass: true });
          if (!tool || !tool.enabled) throw new ApiError(400, "A grant refers to an unavailable tool.");
          const operation = studioOperation(tool.id);
          const fingerprint = operation ? undefined : dataOnlyFingerprint(tool);
          let scope;
          try { scope = parseStudioScope(resourceScope); } catch (error) {
            if (error instanceof StudioOperationError) throw new ApiError(400, error.message);
            throw error;
          }
          if (operation === "agent_create" && (delegation || scope.kind !== "organization")
            || (operation ? accessLevel(operation) !== level : !fingerprint || level !== "read" || scope.kind !== "organization")) {
            throw new ApiError(400, "The tool does not support that grant.");
          }
          if (scope.kind === "project" && !await store.getProject(scope.projectId, principal)
            || scope.kind === "workspace" && !await store.getWorkspace(scope.workspaceId, principal)) {
            throw new ApiError(400, "A grant refers to an unavailable scope.");
          }
          if (grants.some((grant) => grant.toolId === toolId)) throw new ApiError(400, "Duplicate tool grant.");
          grants.push({ toolId, accessLevel: level, resourceScope: scope, ...(fingerprint ? { toolFingerprint: fingerprint } : {}) });
        }
        return grants;
      };
      const policy: StudioToolPolicy = {
        agentId, tenantId: principal.tenantId, version: expected + 1,
        invocation: await parse(input.invocation as unknown[], false),
        delegation: await parse(input.delegation as unknown[], true),
        ...(current?.restricted ? { restricted: true } : {}),
        updatedAt: nowIso(), updatedBy: principal.userId,
      };
      if (!await store.putStudioToolPolicy(policy, expected)) throw new CodedApiError(409, "Tool policy changed.", "POLICY_CONFLICT");
      await store.appendOrganizationAudit({ organizationId: principal.tenantId, actorUserId: principal.userId,
        action: "studio.tool.policy.update", details: { agentId, version: policy.version } });
      return policy;
    });
  }
}
