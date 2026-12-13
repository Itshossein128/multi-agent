import type { AgentRecord, ToolRecord } from "@multi-agent/types";
import type { StudioCallContext } from "../../../../src/tools/studioToolContracts";
import type { StudioStore } from "../../../../src/studio/contracts";
import type { RequestPrincipal } from "../auth/principal";
import { permissionsForRole } from "../auth/organizationPermissions";
import type { RunStoreContract } from "./runStore";

export interface StudioActor {
  tenantId: string;
  agentId: string;
  runId: string;
  nodeId: string;
  user: RequestPrincipal;
  agent: AgentRecord;
  toolIds: ReadonlySet<string>;
}

export function studioRunActor(
  store: StudioStore,
  runs: Pick<RunStoreContract, "get">,
  assertRun: (id: string, tenantId: string) => Promise<void>,
) {
  return async (context: StudioCallContext): Promise<StudioActor | null> => {
    const { runId, nodeId, agentId, credentialPrincipal } = context;
    if (!runId || !nodeId || !agentId || !credentialPrincipal?.tenantId || !context.authorizedToolIds) return null;
    const run = runs.get(runId);
    if (!run || run.run.tenantId !== credentialPrincipal.tenantId || run.run.status !== "running" || run.abort.signal.aborted) return null;
    if (!run.run.serverInitiated && run.run.ownerId !== credentialPrincipal.principalId) return null;
    const node = run.workflowSnapshot?.nodes.find((candidate) =>
      candidate.id === nodeId || (candidate.type === "dynamic_fanout" && nodeId.startsWith(`${candidate.id}:`)));
    if (!node) return null;
    const config = node.config as { agentId?: string; targetAgentId?: string; activeTools?: string[]; toolId?: string };
    const selected = node.type === "dynamic_fanout" ? config.targetAgentId : config.agentId;
    if (!["agent", "dynamic_fanout", "tool"].includes(node.type) || selected !== agentId) return null;
    const snap = run.agentsSnapshot?.find((candidate) => candidate.id === agentId);
    if (!snap || snap.enabled === false) return null;
    await assertRun(runId, credentialPrincipal.tenantId);
    const tenantId = credentialPrincipal.tenantId;
    const agent = await store.getAgent(agentId, { tenantId, userId: credentialPrincipal.principalId, principalKind: "service" });
    if (!agent || agent.enabled === false || agent.tenantId !== tenantId) return null;
    const human = run.run.serverInitiated ? agent.ownerId : run.run.ownerId;
    if (!human) return null;
    const member = await store.getMembership(tenantId, human);
    if (!member || member.status !== "active" || !await store.isOrganizationUserActive(human)) return null;
    const registry = new Set((run.toolsSnapshot ?? []).map((tool: ToolRecord) => tool.id));
    const active = node.type === "tool" ? [config.toolId] : config.activeTools;
    const toolIds = new Set(context.authorizedToolIds.filter((id) =>
      registry.has(id) && snap.tools?.includes(id) && agent.tools?.includes(id) && (!active || active.includes(id))));
    return {
      tenantId, agentId, runId, nodeId, agent, toolIds,
      user: { tenantId, userId: human, principalKind: "user", permissions: permissionsForRole(member.role) },
    };
  };
}
