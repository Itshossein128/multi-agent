import { registerOrganizationMembershipRoutes } from "./studio/organizationMembershipRoutes";
import { Hono } from "hono";
import type { StudioStore, StudioTask } from "../../../../src/studio/contracts";
import { resolveRequestPrincipal } from "../auth/principal";
import type { PrincipalResolver } from "../auth/authorization";
import { requireOrganizationContext, requirePrincipal, respondWithApiError, type PrincipalVariables } from "./shared/http";
import { WorkflowService } from "./studio/workflowService";
import { WorkflowArchitectService, type WorkflowArchitectServiceOptions } from "./studio/workflowArchitectService";
import { registerWorkflowArchitectRoutes } from "./studio/workflowArchitectRoutes";
import { AgentService } from "./studio/agentService";
import { StudioToolService, type StudioToolServiceOptions } from "./studio/toolService";
import { StudioSkillService } from "./studio/skillService";
import { registerSkillRoutes } from "./studio/skillRoutes";
import { WorkspaceInstructionDiscoveryService } from "../studio/workspaceInstructionDiscoveryService";
import { registerWorkspaceInstructionRoutes } from "./studio/workspaceInstructionRoutes";
import { TaskService } from "./studio/taskService";
import { WorkspaceService } from "./studio/workspaceService";
import { ProjectService, WorkspaceEntityService } from "./studio/projectService";
import { registerWorkflowRoutes } from "./studio/workflowRoutes";
import { registerAgentRoutes } from "./studio/agentRoutes";
import { InMemoryCustomCatalogRepository } from "./studio/capabilityRoutes";
import { registerToolRoutes } from "./studio/toolRoutes";
import { registerTaskRoutes } from "./studio/taskRoutes";
import { registerWorkspaceRoutes } from "./studio/workspaceRoutes";
import { registerProjectRoutes } from "./studio/projectRoutes";
import { registerWorkspaceEntityRoutes } from "./studio/workspaceEntityRoutes";
import { registerTaskCommentRoutes } from "./studio/taskCommentRoutes";
import { registerRoutineRoutes } from "./studio/routineRoutes";
import { registerWebhookTriggerRoutes } from "./studio/webhookTriggerRoutes";
import { OrganizationProfileService } from "./studio/organizationProfileService";
import { registerOrganizationProfileRoutes } from "./studio/organizationProfileRoutes";
import { InMemoryOrganizationStore, type OrganizationStore } from "../organization/organizationStore";
import { OrganizationService, type OrganizationMemoryMetadataProvider } from "../organization/organizationService";
import type { OrganizationUnitOfWork } from "../organization/organizationUnitOfWork";
import { registerOrganizationRoutes } from "../organization/organizationRoutes";
import { InMemoryBudgetStore, type BudgetStore } from "../budgets/budgetStore";
import { BudgetService } from "../budgets/budgetService";
import { registerBudgetRoutes } from "../budgets/budgetRoutes";
import { OrganizationPurgeWorker } from "../organization/organizationPurgeWorker";

import type { RunExecutor } from "../runtime/runExecutor";

export function createStudioRouter(
  store: StudioStore,
  resolvePrincipal: PrincipalResolver = resolveRequestPrincipal,
  executor?: RunExecutor,
  organizationStore: OrganizationStore = new InMemoryOrganizationStore(),
  budgetStore: BudgetStore = new InMemoryBudgetStore(),
  organizationUnitOfWork?: OrganizationUnitOfWork,
  purgeWorker?: OrganizationPurgeWorker,
  toolServiceOptions?: StudioToolServiceOptions,
  architectOptions?: WorkflowArchitectServiceOptions,
  memoryMetadataProvider?: OrganizationMemoryMetadataProvider,
) {
  const app = new Hono<{ Variables: PrincipalVariables }>();
  const workflows = new WorkflowService(store);
  const architect = new WorkflowArchitectService(store, architectOptions);
  const agents = new AgentService(store);
  const tools = new StudioToolService(store, toolServiceOptions);
  const skills = new StudioSkillService(store);
  const instructionDiscovery = new WorkspaceInstructionDiscoveryService(store);
  const tasks = new TaskService(store, executor);
  const workspace = new WorkspaceService(store);
  const projects = new ProjectService(store);
  const workspaceEntities = new WorkspaceEntityService(store);
  const organizationProfiles = new OrganizationProfileService(store, purgeWorker ?? new OrganizationPurgeWorker({ studioStore:store, runStore:executor?.getStore(), organizationStore, budgetStore, workspaceStorageRoot:process.env.STUDIO_WORKSPACE_STORAGE_ROOT }));
  app.use("/*", requirePrincipal(resolvePrincipal));
  app.use("/*", requireOrganizationContext(store));
  app.onError(respondWithApiError);

  // Delegate route registration to domain-specific modules (SRP + OCP).
  registerWorkflowArchitectRoutes(app, architect);
  registerWorkflowRoutes(app, workflows);
  registerWorkspaceInstructionRoutes(app, instructionDiscovery);
  registerAgentRoutes(app, agents, store, { customCatalog: new InMemoryCustomCatalogRepository() });
  registerToolRoutes(app, tools);
  registerSkillRoutes(app, skills);
  registerTaskRoutes(app, tasks, store);
  registerWorkspaceRoutes(app, workspace);
  registerProjectRoutes(app, projects);
  registerWorkspaceEntityRoutes(app, workspaceEntities);
  registerOrganizationProfileRoutes(app, organizationProfiles);
  registerOrganizationMembershipRoutes(app, store);
  registerTaskCommentRoutes(app, store);
  registerRoutineRoutes(app, store);
  registerWebhookTriggerRoutes(app, store);
  registerOrganizationRoutes(app, new OrganizationService(organizationStore, store, executor, organizationUnitOfWork, memoryMetadataProvider));
  registerBudgetRoutes(app, new BudgetService(budgetStore, store));

  return app;
}
