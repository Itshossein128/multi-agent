import { nowIso } from "@multi-agent/types";
import type { StudioStore } from "../../../../src/studio/contracts";
import { redact } from "../adapters/langGraphEventAdapter";
import { AgentService } from "../api/studio/agentService";
import type { StudioActor } from "../runtime/studioToolRunContext";
import { prepareAgentCreation } from "./studioAgentCreationPolicy";
import type { StudioPreparedResult } from "./studioToolMutationService";

export async function createStudioAgent(store: StudioStore, actor: StudioActor, args: Record<string, unknown>): Promise<StudioPreparedResult> {
  const { input, invocation, resultGrants } = await prepareAgentCreation(store, actor, args);
  const agent = await new AgentService(store).createNew(input, actor.user);
  const persisted = await store.putStudioToolPolicy({
    tenantId: actor.tenantId, agentId: agent.id, version: 1, restricted: true,
    invocation, delegation: [], updatedBy: actor.user.userId, updatedAt: nowIso(),
  }, 0);
  if (!persisted) throw new Error("REQUEST_CONFLICT");
  return { data: { agentId: agent.id, name: String(redact(agent.name)), toolGrants: resultGrants }, references: [{ kind: "agent", id: agent.id }] };
}
