/**
 * Production model-assisted synthesizer for the Natural-Language Workflow Architect (Feature 029, T045).
 *
 * Strictly metadata-only:
 * - Never reads or embeds API keys, vault secrets, or raw credentials in prompts.
 * - Leases provider keys through the server ApiProviderCredentialResolver (Credential Broker in
 *   production; env fallback only in non-leased development environments).
 * - Throws on invalid JSON or unsupported providers so WorkflowArchitectService falls back cleanly
 *   to deterministic pattern-aware scaffolding.
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import {
  isWorkflowArchetypeValid,
  uid,
  type AgentRecord,
  type ScaffoldRoleBinding,
  type ToolRecord,
  type WorkflowArchetypeCategory,
  type WorkflowArchitectGeneratorCandidate,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { llmFactory } from "../../../../../src/agents/core/llmFactory";
import {
  NO_API_CREDENTIALS,
  apiCredentialAlias,
  type ApiProviderCredentialResolver,
} from "../../../../../src/security/providerCredentials";
import type { DeterministicScaffoldOutput } from "./workflowArchitectDeterministic";
import type { ArchitectModelSynthesizer, WorkflowArchitectServiceOptions } from "./workflowArchitectService";

const SUPPORTED_PROVIDERS = new Set(["openai", "anthropic", "gemini", "google"]);

export function hasArchitectProviderCredentials(
  provider: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const normalized = provider.trim().toLowerCase();
  if (!SUPPORTED_PROVIDERS.has(normalized)) return false;

  const brokerProvider = normalized === "google" ? "gemini" : normalized;
  const leasedList = (env.API_CREDENTIAL_LEASED_PROVIDERS ?? "")
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (leasedList.includes(brokerProvider) && Boolean(apiCredentialAlias(brokerProvider, env))) {
    return true;
  }
  // In production with broker leasing enabled for this provider, do not report env-only availability.
  if (env.NODE_ENV === "production" && env.CREDENTIAL_BROKER_ENABLED === "true") {
    return false;
  }

  switch (normalized) {
    case "openai":
      return Boolean(env.OPENAI_API_KEY?.trim());
    case "anthropic":
      return Boolean(env.ANTHROPIC_API_KEY?.trim());
    case "gemini":
    case "google":
      return Boolean(env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim());
    default:
      return false;
  }
}

export interface ModelSynthesizerFactoryOptions {
  apiCredentials?: ApiProviderCredentialResolver;
  env?: Readonly<Record<string, string | undefined>>;
  invokeModel?: (params: {
    generator: WorkflowArchitectGeneratorCandidate;
    apiKey?: string;
    systemPrompt: string;
    userPrompt: string;
  }) => Promise<string>;
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("\n");
  }
  return "";
}

function buildMetadataCatalog(agents: readonly AgentRecord[], tools: readonly ToolRecord[]) {
  return {
    agents: agents
      .filter((a) => a.enabled !== false && !a.isSystem)
      .slice(0, 60)
      .map((a) => ({
        id: a.id,
        name: a.name,
        description: (a.description ?? "").slice(0, 200),
        backendType: a.backend.type,
        toolCount: a.tools.length,
      })),
    tools: tools
      .filter((t) => t.enabled !== false && !t.isSystem)
      .slice(0, 60)
      .map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        description: (t.description ?? "").slice(0, 140),
      })),
  };
}

export function createWorkflowArchitectModelSynthesizer(
  options: ModelSynthesizerFactoryOptions = {},
): ArchitectModelSynthesizer {
  const apiCredentials = options.apiCredentials ?? NO_API_CREDENTIALS;
  const env = options.env ?? process.env;

  return async ({ request, generator, agents, tools, principal }) => {
    const normalizedProvider = generator.provider.trim().toLowerCase();
    if (!SUPPORTED_PROVIDERS.has(normalizedProvider)) {
      throw new Error(`Unsupported architect generator provider "${generator.provider}".`);
    }

    const leaseProvider = normalizedProvider === "google" ? "gemini" : normalizedProvider;
    const leasedKey = await apiCredentials.resolve({
      provider: leaseProvider,
      tenantId: principal.tenantId,
      principalId: principal.userId,
      runId: uid("arch"),
      agentId: generator.agentId,
    });

    if (apiCredentials !== NO_API_CREDENTIALS && !leasedKey && env.NODE_ENV === "production") {
      throw new Error("Credential gateway did not issue a generator key.");
    }
    if (!leasedKey && !hasArchitectProviderCredentials(normalizedProvider, env)) {
      throw new Error(`No authorized credentials configured for provider "${generator.provider}".`);
    }

    const catalog = buildMetadataCatalog(agents, tools);
    const systemPrompt = [
      "You are the Multi-Agent Studio Workflow Architect.",
      "Design a valid multi-agent workflow scaffold as STRICT JSON only (no markdown prose).",
      "Reuse existing enabled agents from the catalog when their role matches; otherwise propose new agents.",
      "Include exactly one input node, one output node, valid archetypeConfig matching archetype, and roleBindings covering every agent node.",
      "Never include secrets, API keys, or credentials.",
      "Required JSON shape:",
      '{"suggestedName":"string","archetype":"linear-pipeline|hierarchical-supervisor|evaluator-optimizer|autonomous-swarm","rationale":"string","workflow":{"name":"string","archetype":"...","archetypeConfig":{"category":"..."},"nodes":[...],"edges":[...]},"roleBindings":[{"roleKey":"string","roleLabel":"string","nodeIds":["node-id"],"recommendedMode":"existing|create","matchedAgentId":"optional-id","matchReason":"optional","proposedAgent":{"roleKey":"string","name":"string","description":"string","systemPrompt":"string","backend":{"type":"api","provider":"openai","model":"gpt-4o-mini"},"tools":[]}}]}',
    ].join("\n");

    const userPrompt = JSON.stringify({
      description: request.prompt,
      preferredWorkflowName: request.name,
      preferredArchetype: request.preferredArchetype ?? "auto",
      catalog,
    });

    let rawText: string;
    if (options.invokeModel) {
      rawText = await options.invokeModel({
        generator,
        apiKey: leasedKey,
        systemPrompt,
        userPrompt,
      });
    } else {
      const model = llmFactory.getModel(normalizedProvider, {
        model: generator.model,
        settings: { temperature: 0.2, maxTokens: 3000 },
        ...(leasedKey ? { apiKey: leasedKey } : {}),
      });
      const response = await model.invoke([
        new SystemMessage(systemPrompt),
        new HumanMessage(userPrompt),
      ]);
      rawText = extractTextContent((response as { content?: unknown })?.content);
    }

    const parsed = JSON.parse(stripJsonFences(rawText)) as Partial<{
      suggestedName: string;
      archetype: WorkflowArchetypeCategory;
      rationale: string;
      workflow: WorkflowDefinition;
      roleBindings: ScaffoldRoleBinding[];
    }>;

    if (!parsed || typeof parsed !== "object" || !parsed.workflow || !Array.isArray(parsed.workflow.nodes) || !Array.isArray(parsed.workflow.edges)) {
      throw new Error("Model output did not contain a valid workflow graph.");
    }
    if (!parsed.archetype || !isWorkflowArchetypeValid(parsed.archetype)) {
      throw new Error("Model output did not specify a valid workflow archetype.");
    }
    if (!Array.isArray(parsed.roleBindings)) {
      throw new Error("Model output did not include roleBindings.");
    }

    return {
      suggestedName: typeof parsed.suggestedName === "string" && parsed.suggestedName.trim()
        ? parsed.suggestedName.trim().slice(0, 200)
        : (request.name?.trim() || "Synthesized Workflow"),
      archetype: parsed.archetype,
      rationale: typeof parsed.rationale === "string" && parsed.rationale.trim()
        ? parsed.rationale.trim().slice(0, 1000)
        : "Synthesized by the authorized organization model backend.",
      workflow: {
        ...parsed.workflow,
        id: uid("wf"),
        archetype: parsed.archetype,
        name: typeof parsed.suggestedName === "string" && parsed.suggestedName.trim()
          ? parsed.suggestedName.trim().slice(0, 200)
          : (request.name?.trim() || parsed.workflow.name || "Synthesized Workflow"),
      },
      roleBindings: parsed.roleBindings,
    };
  };
}

export function createWorkflowArchitectServiceOptions(
  apiCredentials: ApiProviderCredentialResolver = NO_API_CREDENTIALS,
  env: Readonly<Record<string, string | undefined>> = process.env,
): WorkflowArchitectServiceOptions {
  return {
    modelSynthesizer: createWorkflowArchitectModelSynthesizer({ apiCredentials, env }),
    isGeneratorAuthorized: (generator) => hasArchitectProviderCredentials(generator.provider, env),
  };
}
