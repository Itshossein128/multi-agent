import { assertNoCredentials, ConfigurationValidationError, type AgentRecord } from "@multi-agent/types";
import type { StudioStore } from "../../../../src/studio/contracts";
import { studioOperation } from "../../../../src/tools/studioToolCatalog";
import type { StudioResourceScope, StudioToolGrant } from "../../../../src/tools/studioToolContracts";
import type { StudioActor } from "../runtime/studioToolRunContext";
import { accessLevel, dataOnlyFingerprint, deniedGrant, forbidden, invalid, organizationScope, scopeCanDelegate, unavailable } from "./studioToolPolicyService";

const providers = new Set(["openai", "anthropic", "google", "openai-compatible"]);
export function parseStudioScope(value: unknown): StudioResourceScope {
  if (value === undefined) return organizationScope;
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Choose a supported resource scope.", "resourceScope");
  const scope = value as Record<string, unknown>;
  if (scope.kind === "organization" && Object.keys(scope).length === 1) return organizationScope;
  if (scope.kind === "project" && Object.keys(scope).length === 2 && typeof scope.projectId === "string" && scope.projectId.trim()) {
    return { kind: "project", projectId: scope.projectId.trim() };
  }
  if (scope.kind === "workspace" && Object.keys(scope).length === 2 && typeof scope.workspaceId === "string" && scope.workspaceId.trim()) {
    return { kind: "workspace", workspaceId: scope.workspaceId.trim() };
  }
  return invalid("Choose a supported resource scope.", "resourceScope");
}

export async function prepareAgentCreation(store: StudioStore, actor: StudioActor, args: Record<string, unknown>) {
  if (!actor.user.permissions?.includes("resources.write")) forbidden();
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!name) invalid("Provide a nonblank agent name.", "name");
  const policy = await store.getStudioToolPolicy(actor.tenantId, actor.agentId);
  const desired = Array.isArray(args.toolGrants) ? args.toolGrants as Record<string, unknown>[] : [];
  const registry = desired.length ? await store.listTools(actor.user) : [];
  const invocation: StudioToolGrant[] = [];
  const resultGrants: Record<string, unknown>[] = [];
  for (const [index, grant] of desired.entries()) {
    const matches = registry.filter((tool) => tool.name === grant.toolName && tool.enabled);
    if (matches.length !== 1) deniedGrant(index);
    const tool = matches[0];
    const operation = studioOperation(tool.id);
    const level = grant.accessLevel;
    const resourceScope = parseStudioScope(grant.resourceScope);
    const fingerprint = operation ? undefined : dataOnlyFingerprint(tool);
    if (operation === "agent_create" || (operation ? accessLevel(operation) !== level : !fingerprint || level !== "read" || resourceScope.kind !== "organization")) deniedGrant(index);
    const parents = policy?.delegation.filter((entry) => entry.toolId === tool.id && entry.accessLevel === level
      && (operation || entry.toolFingerprint === fingerprint)) ?? [];
    let approved = false;
    for (const parent of parents) {
      if (await scopeCanDelegate(store, actor, parent.resourceScope, resourceScope)) {
        approved = true;
        break;
      }
    }
    if (!approved || invocation.some((entry) => entry.toolId === tool.id)) deniedGrant(index);
    invocation.push({ toolId: tool.id, accessLevel: level as "read" | "write", resourceScope, ...(fingerprint ? { toolFingerprint: fingerprint } : {}) });
    resultGrants.push({ toolName: tool.name, accessLevel: level, resourceScope });
  }

  const config = (await store.getOrganizationProfile(actor.user))?.config ?? {};
  const allowed = config.studioAgentProfiles;
  const requested = args.executionProfile;
  let profile: { provider: string; model: string } | undefined;
  if (typeof requested === "string") {
    const entry = allowed && typeof allowed === "object" && Object.hasOwn(allowed, requested)
      ? (allowed as Record<string, unknown>)[requested] : undefined;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) unavailable();
    const { provider, model } = entry as Record<string, unknown>;
    if (typeof provider !== "string" || !providers.has(provider) || typeof model !== "string" || !model.trim() || model.length > 200) unavailable();
    profile = { provider, model };
  } else if (config.allowDefaultStudioAgentProfile === false) {
    invalid("Choose a permitted execution profile.", "executionProfile");
  }
  const input = {
    name,
    description: typeof args.description === "string" ? args.description : undefined,
    systemPrompt: typeof args.instructions === "string" ? args.instructions : undefined,
    tools: invocation.map((entry) => entry.toolId),
    ...profile,
  } satisfies Parameters<typeof import("@multi-agent/types").createAgentRecord>[0];
  try {
    assertNoCredentials(input);
  } catch (error) {
    if (error instanceof ConfigurationValidationError) {
      invalid("Credentials or secret material cannot be supplied in agent fields.");
    }
    throw error;
  }
  return { input, invocation, resultGrants };
}

