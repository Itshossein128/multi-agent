/**
 * Typed client for the Organization Hierarchy, Goals, Strategy, Delegation,
 * and System Capability Topology endpoints.
 */

import type {
  OrganizationGoalStatus,
  OrganizationReportingRole,
  OrganizationTopologyResponse,
} from "@multi-agent/types";
import { executionApiBase } from "@/lib/orgRoute";
import { requestJson } from "./requestJson";

export interface OrganizationOverviewResponse {
  agents: Array<{ id: string; name: string }>;
  reportingLines: Array<{
    agentId: string;
    managerAgentId: string | null;
    role: OrganizationReportingRole;
  }>;
  goals: Array<{
    id: string;
    title: string;
    description: string;
    status: OrganizationGoalStatus;
    parentGoalId: string | null;
    ownerAgentId: string | null;
    projectId: string | null;
  }>;
  goalTasks: Array<{
    id: string;
    title: string;
    status: string;
    output: string | null;
    goalId: string;
    parentTaskId: string | null;
    strategyProposal: boolean;
  }>;
}

export interface OrganizationServiceDependencies {
  fetch?: typeof fetch;
  apiUrl?: string;
}

export function createOrganizationService(dependencies: OrganizationServiceDependencies = {}) {
  const fetchImpl = dependencies.fetch ?? globalThis.fetch;

  function request<T>(path: string, init?: RequestInit): Promise<T> {
    const apiUrl = dependencies.apiUrl ?? executionApiBase();
    return requestJson<T>(path, init, { apiUrl: `${apiUrl}/studio/organization`, fetchImpl });
  }

  return {
    getOverview(): Promise<OrganizationOverviewResponse> {
      return request<OrganizationOverviewResponse>("");
    },
    getTopology(): Promise<OrganizationTopologyResponse> {
      return request<OrganizationTopologyResponse>("/topology");
    },
    setReportingLine(
      agentId: string,
      input: { role: OrganizationReportingRole; managerAgentId: string | null },
    ) {
      return request(`/agents/${encodeURIComponent(agentId)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
    },
    createGoal(input: {
      title: string;
      description?: string;
      ownerAgentId?: string | null;
      parentGoalId?: string | null;
      projectId?: string | null;
    }) {
      return request("/goals", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    updateGoal(
      goalId: string,
      input: {
        status?: OrganizationGoalStatus;
        ownerAgentId?: string | null;
        title?: string;
        description?: string;
        parentGoalId?: string | null;
      },
    ) {
      return request(`/goals/${encodeURIComponent(goalId)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      });
    },
    requestStrategyProposal(input: { title: string; brief: string; projectId: string }) {
      return request("/strategy", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    delegateGoal(
      goalId: string,
      input: {
        agentId: string;
        title?: string;
        parentTaskId?: string | null;
        projectId?: string | null;
      },
    ) {
      return request(`/goals/${encodeURIComponent(goalId)}/delegate`, {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
  };
}

export const organizationService = createOrganizationService();
