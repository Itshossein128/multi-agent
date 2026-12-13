import type { AgentRecord, ToolRecord } from "@multi-agent/types";
import { STUDIO_TASK_TOOL_NAME, StudioTaskToolExecutor } from "./studioTaskToolExecutor";
import type { ToolRuntime } from "./toolRuntime";
import type { StudioCallContext } from "./studioToolContracts";
import type { StudioTaskToolAction, StudioTaskToolOutput } from "./types";
import type { StudioStore } from "../studio/contracts";
import type { OrganizationScopeRunner } from "../studio/infrastructure/organizationJobScope";

export interface LeadOrchestratorBoardInvocation {
  tool: ToolRecord;
  action: StudioTaskToolAction;
  params?: Record<string, unknown>;
  tenantId: string;
  agent: Pick<AgentRecord, "id" | "tools">;
  runId?: string;
  approvalGranted?: boolean;
}

/** Execute the saved board tool through the caller's live Studio runtime. */
export async function invokeLeadOrchestratorBoardAction(
  invocation: LeadOrchestratorBoardInvocation,
  options: { runtime: Pick<ToolRuntime, "execute">; context: StudioCallContext },
): Promise<StudioTaskToolOutput> {
  const { context } = options;
  if (invocation.tool.name !== STUDIO_TASK_TOOL_NAME
    || context.agentId !== invocation.agent.id
    || context.credentialPrincipal?.tenantId !== invocation.tenantId
    || context.runId !== invocation.runId
    || !context.authorizedToolIds?.includes(invocation.tool.id)) {
    return {
      success: false,
      action: invocation.action,
      error: { code: "UNAUTHORIZED_ACTION", message: "The operation is not permitted." },
      timestamp: new Date().toISOString(),
    };
  }
  return await options.runtime.execute(
    invocation.tool,
    { action: invocation.action, params: invocation.params },
    undefined,
    context,
  ) as StudioTaskToolOutput;
}

export function createAuthorizedStudioTaskToolExecutor(
  store: StudioStore,
  scope?: OrganizationScopeRunner,
): StudioTaskToolExecutor {
  return new StudioTaskToolExecutor(store, scope, { enforceAuthorization: true, requireProtectedAdapter: true });
}
