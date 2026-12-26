import { resolveEffectiveAgentStepConfig, supportsActiveTools } from "./agentStepConfig";
import { projectWorkflowDataflow } from "./dataflowProjection";
import { DEFAULT_CONTRACT_PAYLOAD_BYTES, type JsonSchema } from "./nodeContract";
import {
  formatSkillCatalogSummary,
  type InstructionProvenanceStatus,
  type SkillRecord,
  type WorkspaceInstructionDiscoveryResult,
  type WorkspaceInstructionFile,
} from "./skillConfiguration";
import { getMcpServerAlias } from "./toolConfiguration";
import {
  agentBackendLabel,
  getUpstreamNodeIds,
  type AgentBackend,
  type AgentNodeConfig,
  type AgentRecord,
  type AgentResumePromptMode,
  type AgentSessionMode,
  type MemoryNodeConfig,
  type ToolRecord,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./index";

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
export const DEFAULT_RESERVED_OUTPUT_TOKENS = 8_000;
export const CONTEXT_ESTIMATE_DISCLAIMER =
  "Conservative UTF-8 estimate (not a provider billing quote)";

export type ContextPreviewVisitMode = "first_visit" | "resume";

export type ContextPreviewSectionId =
  | "base_system_prompt"
  | "workspace_instructions"
  | "available_skills"
  | "step_instructions"
  | "incoming_input"
  | "upstream_results"
  | "memory_inputs"
  | "active_tools"
  | "session_continuation"
  | "output_contract";

export interface ContextPreviewSection {
  id: ContextPreviewSectionId;
  title: string;
  priority: number;
  status: "included" | "omitted_on_resume" | "empty" | "warning";
  content: string;
  estimatedTokens: number;
  informationalTokens?: number;
  provenance?: InstructionProvenanceStatus;
  provenanceLabel?: string;
  atRiskOfTrimming: boolean;
  notes: string[];
}

export interface ResolvedSkillPreviewItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  version: number;
  provenance: InstructionProvenanceStatus;
  status: "inherited" | "active" | "restricted" | "disabled";
}

export interface ResolvedToolPreviewItem {
  id: string;
  name: string;
  category: string;
  mcpServerAlias?: string;
  status: "inherited" | "active" | "restricted" | "disabled";
}

export interface ContextPreviewTokenBudget {
  contextWindowTokens: number;
  contextWindowSource: "known_model" | "default_fallback";
  reservedOutputTokens: number;
  availableInputTokens: number;
  estimatedInputTokens: number;
  utilizationRatio: number;
  overBudget: boolean;
  estimateDisclaimer: string;
}

export interface AgentContextPreview {
  nodeId: string;
  nodeLabel: string;
  linkedAgent: {
    id: string;
    name: string;
    backendLabel: string;
    enabled: boolean;
  } | null;
  visitMode: ContextPreviewVisitMode;
  supportsResumeView: boolean;
  sessionSummary: {
    sessionMode: AgentSessionMode;
    sessionKey?: string;
    resumePromptMode: AgentResumePromptMode;
    sharedPeerLabels: string[];
  };
  tools: ResolvedToolPreviewItem[];
  skills: ResolvedSkillPreviewItem[];
  workspaceInstructions: {
    bindingStatus: "bound" | "runtime_bound" | "unbound" | "offline" | "loading";
    provenance: InstructionProvenanceStatus;
    files: WorkspaceInstructionFile[];
    warnings: string[];
  };
  sections: ContextPreviewSection[];
  budget: ContextPreviewTokenBudget;
  copyableText: string;
  warnings: string[];
}

export interface BuildAgentContextPreviewInput {
  definition: WorkflowDefinition;
  nodeId: string;
  agents: AgentRecord[];
  tools: ToolRecord[];
  /** Optional organization/system Studio skills for pure offline Layer 2 preview. */
  skills?: SkillRecord[];
  /** Optional server-fetched Layer 3 workspace discovery result. */
  workspaceInstructions?: WorkspaceInstructionDiscoveryResult | null;
  /** Optional binding state for Layer 3 degradation messaging. */
  workspaceBindingStatus?: "bound" | "runtime_bound" | "unbound" | "offline" | "loading";
  /** Active tenant/org ID for defensive cross-tenant guard. */
  tenantId?: string;
  /** Preview visit mode; defaults to "first_visit". */
  visitMode?: ContextPreviewVisitMode;
  /** Optional canvas label resolver for upstream/memory/peer nodes. */
  getNodeLabel?: (node: WorkflowNode) => string;
}

let cachedEncoder: TextEncoder | null | undefined;

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    if (!cachedEncoder) cachedEncoder = new TextEncoder();
    return cachedEncoder.encode(text).byteLength;
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(text, "utf8");
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Browser-and-Node UTF-8 byte count heuristic matching `Utf8ByteEstimator`
 * in `src/agents/runtime/contextAssembler.ts` byte-for-byte.
 */
export function estimateTokensUtf8(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return Math.ceil(utf8ByteLength(text) * 0.25);
}

const KNOWN_MODEL_WINDOWS: Array<[RegExp, number]> = [
  [/^gpt-4\.1/i, 1_000_000],
  [/^gpt-5/i, 400_000],
  [/^(gpt-4o|gpt-4-turbo|o1|o3|o4)/i, 128_000],
  [/^claude-(3|4|sonnet-4|opus-4|haiku-4)/i, 200_000],
  [/^gemini-(1\.5|2\.|3\.)/i, 1_000_000],
  [/^grok-4/i, 256_000],
  [/^grok-(2|3)/i, 131_072],
];

export function resolveModelContextWindow(backend?: AgentBackend): {
  contextWindowTokens: number;
  source: "known_model" | "default_fallback";
} {
  const modelName =
    backend && (backend.type === "api" || backend.type === "local" || backend.type === "cli")
      ? backend.model?.trim()
      : undefined;
  if (modelName) {
    for (const [pattern, tokens] of KNOWN_MODEL_WINDOWS) {
      if (pattern.test(modelName)) {
        return { contextWindowTokens: tokens, source: "known_model" };
      }
    }
  }
  return { contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS, source: "default_fallback" };
}

/**
 * Defensive secret/token redactor guaranteeing preview text never exposes
 * API keys, bearer tokens, or credential assignments.
 */
export function sanitizePreviewText(text: string): string {
  if (!text) return "";
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?=\r?\n\r?\n|$)/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, "$1[REDACTED_CREDENTIALS]@")
    .replace(/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g, "[REDACTED_KEY]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_KEY]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{12,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[REDACTED_KEY]")
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED_TOKEN]")
    .replace(/(\bBasic\s+)[A-Za-z0-9+/=]{8,}/gi, "$1[REDACTED_TOKEN]")
    .replace(
      /(\b(?:Authorization|x-api-key|apiKey|api_key|secret|password|token)\s*[:=]\s*["']?)[A-Za-z0-9._/+=-]{8,}(["']?)/gi,
      "$1[REDACTED]$2",
    );
}

function summarizeJsonSchema(schema: JsonSchema | undefined): string {
  if (!schema || typeof schema !== "object") return "(uncontracted)";
  const typeLabel = Array.isArray(schema.type)
    ? schema.type.join(" | ")
    : typeof schema.type === "string"
      ? schema.type
      : "any";
  const props =
    schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
      ? Object.entries(schema.properties as Record<string, unknown>)
      : [];
  const requiredSet = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((k): k is string => typeof k === "string")
      : [],
  );
  if (props.length === 0) return `type: ${typeLabel}`;
  const fields = props.slice(0, 12).map(([key, prop]) => {
    const pType =
      prop && typeof prop === "object" && typeof (prop as JsonSchema).type === "string"
        ? (prop as JsonSchema).type
        : "any";
    return `${key}${requiredSet.has(key) ? "*" : ""}: ${String(pType)}`;
  });
  const suffix = props.length > 12 ? `, … (+${props.length - 12} more)` : "";
  return `${typeLabel} { ${fields.join(", ")}${suffix} }`;
}

function isTenantVisible(
  record: { tenantId?: string; isSystem?: boolean },
  tenantId: string | undefined,
): boolean {
  if (!tenantId) return true;
  return !record.tenantId || record.tenantId === tenantId || record.isSystem === true;
}

export function buildAgentContextPreview(
  input: BuildAgentContextPreviewInput,
): AgentContextPreview {
  const { definition, nodeId, agents, tools, tenantId, getNodeLabel } = input;
  const resolveLabel = getNodeLabel ?? ((n: WorkflowNode) => n.type);
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const edges = Array.isArray(definition?.edges) ? definition.edges : [];
  const node = nodes.find((n) => n.id === nodeId);

  const scopedAgents = agents.filter((a) => isTenantVisible(a, tenantId));
  const scopedTools = tools.filter((t) => isTenantVisible(t, tenantId));
  const scopedSkills = (input.skills ?? []).filter((s) => isTenantVisible(s, tenantId));
  const toolById = new Map(scopedTools.map((t) => [t.id, t]));
  const skillById = new Map(scopedSkills.map((s) => [s.id, s]));

  const config = (node?.config ?? {}) as AgentNodeConfig;
  const rawAgent = config.agentId ? agents.find((a) => a.id === config.agentId) : undefined;
  const agent = config.agentId ? scopedAgents.find((a) => a.id === config.agentId) : undefined;
  const foreignBlocked = Boolean(rawAgent && !agent);

  const warnings: string[] = [];
  if (!node) {
    warnings.push("Selected node was not found in the workflow.");
  }
  if (foreignBlocked) {
    warnings.push("Linked base agent belongs to another organization and is hidden.");
  } else if (!config.agentId || !agent) {
    warnings.push("No linked base agent selected; showing step-local configuration only.");
  } else if (agent.enabled === false) {
    warnings.push(`Linked base agent "${agent.name}" is disabled.`);
  }

  const effectiveStep = agent
    ? resolveEffectiveAgentStepConfig({
        agent,
        nodeConfig: config,
        registryTools: scopedTools,
        registrySkills: scopedSkills,
      })
    : null;

  const sessionMode: AgentSessionMode =
    effectiveStep?.sessionMode ??
    (config.sessionMode === "node" || config.sessionMode === "shared" ? config.sessionMode : "stateless");
  const sessionKey =
    sessionMode === "shared"
      ? (effectiveStep?.sessionKey ?? config.sessionKey?.trim() ?? undefined)
      : undefined;
  const resumePromptMode: AgentResumePromptMode =
    effectiveStep?.resumePromptMode ?? (config.resumePromptMode === "full" ? "full" : "delta");
  const supportsResumeView = sessionMode === "node" || sessionMode === "shared";
  const visitMode: ContextPreviewVisitMode =
    supportsResumeView && input.visitMode === "resume" ? "resume" : "first_visit";
  const isDeltaResume = visitMode === "resume" && resumePromptMode === "delta";

  const projection = projectWorkflowDataflow(definition, { getNodeLabel: resolveLabel });
  const sharedPeerLabels: string[] = [];
  if (sessionMode === "shared" && sessionKey) {
    const group = projection.sessionGroups.find((g) => g.sessionKey === sessionKey);
    if (group) {
      for (const peerId of group.nodeIds) {
        if (peerId === nodeId) continue;
        const peerNode = nodes.find((n) => n.id === peerId);
        sharedPeerLabels.push(peerNode ? resolveLabel(peerNode) : peerId);
      }
    }
  }

  // 1. Base System Prompt (priority 100)
  const rawSystemPrompt = agent ? sanitizePreviewText(agent.systemPrompt.trim()) : "";
  const basePromptSection: ContextPreviewSection = !agent
    ? {
        id: "base_system_prompt",
        title: "Base System Prompt",
        priority: 100,
        status: "empty",
        content: "(No linked base agent — select a registry agent to inherit base system prompt)",
        estimatedTokens: 0,
        atRiskOfTrimming: false,
        notes: ["No linked registry agent"],
      }
    : isDeltaResume
      ? {
          id: "base_system_prompt",
          title: "Base System Prompt",
          priority: 100,
          status: "omitted_on_resume",
          content: "Retained in active session — not resent on delta continuation.",
          estimatedTokens: 0,
          atRiskOfTrimming: false,
          notes: ["Retained in active session (delta resume)"],
        }
      : {
          id: "base_system_prompt",
          title: "Base System Prompt",
          priority: 100,
          status: rawSystemPrompt ? "included" : "empty",
          content: rawSystemPrompt || "(Base agent has an empty system prompt)",
          estimatedTokens: rawSystemPrompt ? estimateTokensUtf8(rawSystemPrompt) : 0,
          atRiskOfTrimming: false,
          notes: visitMode === "resume" ? ["Re-sent on full resume"] : ["Inherited from registry agent"],
        };

  // 1b. Workspace Instructions (Layer 3, priority 98)
  const providerDisplayName = (provider: string): string => {
    const map: Record<string, string> = {
      codex: "Codex",
      "claude-code": "Claude Code",
      agy: "Antigravity",
      cursor: "Cursor",
      grok: "Grok",
    };
    return map[provider] ?? provider;
  };
  const provenanceLabelFor = (prov: InstructionProvenanceStatus, cliProvider?: string): string => {
    switch (prov) {
      case "injected_by_studio":
        return "Injected by Studio";
      case "available_on_demand":
        return "On-demand via read_skill";
      case "auto_discovered_by_cli":
        return cliProvider ? `Auto-loaded by ${providerDisplayName(cliProvider)}` : "Auto-loaded by CLI";
      case "not_loaded_by_backend":
        return "Not loaded by backend";
      case "disabled":
        return "Disabled";
    }
  };
  const cliProvider = agent?.backend.type === "cli" ? agent.backend.provider : undefined;
  const wsBindingStatus: "bound" | "runtime_bound" | "unbound" | "offline" | "loading" =
    input.workspaceBindingStatus ??
    (input.workspaceInstructions
      ? input.workspaceInstructions.source === "unbound"
        ? "unbound"
        : "bound"
      : config.workspaceId || agent?.executionPolicy?.workspaceRoot
        ? "offline"
        : "runtime_bound");
  const wsFiles = input.workspaceInstructions?.files ?? [];
  const wsWarnings = input.workspaceInstructions?.warnings ?? [];
  const matchingCliFiles = cliProvider
    ? wsFiles.filter((f) => f.discoveredForProviders.includes(cliProvider))
    : [];
  const agentsMdFiles = wsFiles.filter((f) => f.kind === "agents_md");
  const isWsInjected =
    Boolean(effectiveStep?.includeWorkspaceInstructions) &&
    wsBindingStatus === "bound" &&
    agentsMdFiles.length > 0;
  const wsProvenance: InstructionProvenanceStatus = !agent
    ? "not_loaded_by_backend"
    : cliProvider
      ? matchingCliFiles.length > 0
        ? "auto_discovered_by_cli"
        : "not_loaded_by_backend"
      : isWsInjected
        ? "injected_by_studio"
        : "not_loaded_by_backend";
  const cliInfoBytes = matchingCliFiles.reduce((acc, f) => acc + f.byteSize, 0);
  const cliInfoTokens = cliInfoBytes > 0 ? Math.ceil(cliInfoBytes * 0.25) : 0;
  const agentsMdBytes = agentsMdFiles.reduce((acc, f) => acc + Math.min(f.byteSize, 32 * 1024), 0);
  const injectedWsTokens = isWsInjected ? Math.min(Math.ceil(agentsMdBytes * 0.25), Math.ceil(32 * 1024 * 0.25)) : 0;
  const wsLines: string[] = [];
  if (cliProvider) {
    if (wsBindingStatus === "bound") {
      if (matchingCliFiles.length > 0) {
        wsLines.push(`Auto-loaded natively by ${providerDisplayName(cliProvider)} (0 Studio-injected tokens):`);
        for (const f of matchingCliFiles) {
          const prefix = f.repositoryName ? `[${f.repositoryName}] ` : "";
          wsLines.push(`- ${prefix}${f.relativePath} (${f.byteSize.toLocaleString()} B · sha256:${f.sha256.slice(0, 8)})`);
        }
      } else {
        wsLines.push(`No files matching ${providerDisplayName(cliProvider)} were discovered.`);
      }
      const mismatched = wsFiles.filter((f) => !f.discoveredForProviders.includes(cliProvider));
      if (mismatched.length > 0) {
        wsLines.push(`Not loaded by ${providerDisplayName(cliProvider)}: ${mismatched.map((f) => f.relativePath).join(", ")}`);
      }
    } else if (wsBindingStatus === "loading") {
      wsLines.push("Loading workspace instructions from server...");
    } else if (wsBindingStatus === "offline") {
      wsLines.push("Workspace discovery unavailable offline (Layer 1 & 2 shown above).");
    } else if (wsBindingStatus === "runtime_bound") {
      wsLines.push("Workspace will be resolved at run time from the bound task/run workspace.");
    } else {
      wsLines.push("No workspace or agent root is currently bound.");
    }
  } else if (isWsInjected) {
    wsLines.push(`Studio will inject bounded, redacted AGENTS.md (${agentsMdFiles.length} file(s), ≤ 32 KB aggregate):`);
    for (const f of agentsMdFiles) {
      const prefix = f.repositoryName ? `[${f.repositoryName}] ` : "";
      wsLines.push(`- ${prefix}${f.relativePath} (${f.byteSize.toLocaleString()} B · sha256:${f.sha256.slice(0, 8)})`);
      if (f.previewExcerpt && f.previewExcerpt.trim().length > 0) {
        wsLines.push(
          f.previewExcerpt
            .trim()
            .split(/\r?\n/)
            .map((line) => `  ${line}`)
            .join("\n"),
        );
      }
    }
  } else if (effectiveStep?.includeWorkspaceInstructions) {
    wsLines.push(
      wsBindingStatus === "loading"
        ? "Opt-in enabled; loading workspace instructions from server..."
        : wsBindingStatus === "offline"
          ? "Opt-in enabled; workspace discovery is unavailable offline."
          : wsBindingStatus === "runtime_bound"
            ? "Opt-in enabled; AGENTS.md will be injected at run time if present in the bound workspace."
            : wsBindingStatus === "bound"
              ? "Opt-in enabled, but no AGENTS.md file was discovered in the bound workspace."
              : "Opt-in enabled, but no workspace or agent root is bound.",
    );
  } else {
    wsLines.push("Opt-in workspace AGENTS.md injection is disabled for this step.");
  }
  const wsSection: ContextPreviewSection = {
    id: "workspace_instructions",
    title: "Workspace Instructions (AGENTS.md)",
    priority: 98,
    status: isWsInjected || (cliProvider && matchingCliFiles.length > 0) ? "included" : wsBindingStatus === "offline" ? "warning" : "empty",
    content: sanitizePreviewText(wsLines.join("\n")),
    estimatedTokens: injectedWsTokens,
    ...(cliInfoTokens > 0 ? { informationalTokens: cliInfoTokens } : {}),
    provenance: wsProvenance,
    provenanceLabel: provenanceLabelFor(wsProvenance, cliProvider),
    atRiskOfTrimming: false,
    notes: [
      provenanceLabelFor(wsProvenance, cliProvider),
      ...(cliInfoTokens > 0 ? [`~${cliInfoTokens} tok auto-loaded natively`] : []),
    ],
  };

  // 1c. Available Skills (Layer 2, priority 97)
  const resolvedSkills: ResolvedSkillPreviewItem[] = [];
  if (agent) {
    const hasSkillOverride = Array.isArray(config.activeSkills);
    const effectiveSkillSet = new Set(effectiveStep?.skillIds ?? []);
    const deliveryMode = effectiveStep?.skillDeliveryMode ?? "none";
    for (const skillId of agent.skills ?? []) {
      const skill = skillById.get(skillId);
      let status: ResolvedSkillPreviewItem["status"];
      let provenance: InstructionProvenanceStatus;
      if (!skill || skill.enabled === false) {
        status = "disabled";
        provenance = "disabled";
      } else if (!hasSkillOverride) {
        status = "inherited";
        provenance = deliveryMode === "available_on_demand" ? "available_on_demand" : "not_loaded_by_backend";
      } else if (effectiveSkillSet.has(skillId)) {
        status = "active";
        provenance = deliveryMode === "available_on_demand" ? "available_on_demand" : "not_loaded_by_backend";
      } else {
        status = "restricted";
        provenance = "disabled";
      }
      resolvedSkills.push({
        id: skillId,
        slug: skill?.slug ?? skillId,
        name: skill?.name ?? skillId,
        description: skill?.description ?? "",
        version: skill?.version ?? 1,
        provenance,
        status,
      });
    }
  }
  const effectiveSkillsList = effectiveStep?.skills ?? [];
  const catalogSummary =
    effectiveStep?.readSkillEnabled && effectiveSkillsList.length > 0
      ? formatSkillCatalogSummary(effectiveSkillsList)
      : { text: "", byteSize: 0, truncated: false, includedCount: 0, totalCount: 0 };
  const skillSectionProvenance: InstructionProvenanceStatus =
    !effectiveStep || effectiveStep.skillIds.length === 0
      ? "disabled"
      : effectiveStep.readSkillEnabled
        ? "available_on_demand"
        : "not_loaded_by_backend";
  const skillsContent = sanitizePreviewText(
    catalogSummary.text ||
      (resolvedSkills.length > 0
        ? resolvedSkills
            .map((s) => `- \`${s.slug}\` (${s.status} · ${provenanceLabelFor(s.provenance)})`)
            .join("\n")
        : "(No Studio skills attached to this agent)"),
  );
  const skillsSection: ContextPreviewSection = {
    id: "available_skills",
    title: "Available Skills (Layer 2)",
    priority: 97,
    status: effectiveSkillsList.length > 0 ? "included" : "empty",
    content: skillsContent,
    estimatedTokens: catalogSummary.text ? estimateTokensUtf8(catalogSummary.text) : 0,
    provenance: skillSectionProvenance,
    provenanceLabel: provenanceLabelFor(skillSectionProvenance),
    atRiskOfTrimming: false,
    notes: [
      provenanceLabelFor(skillSectionProvenance),
      ...(effectiveStep?.readSkillEnabled ? ["compact catalog only"] : []),
    ],
  };

  // 2. Step Instructions (priority 95)
  const stepText = sanitizePreviewText(
    typeof config.taskInstruction === "string" ? config.taskInstruction.trim() : "",
  );
  const stepSection: ContextPreviewSection = {
    id: "step_instructions",
    title: "Step Instructions",
    priority: 95,
    status: stepText ? "included" : "empty",
    content: stepText || "(No step-level taskInstruction configured)",
    estimatedTokens: stepText ? estimateTokensUtf8(stepText) : 0,
    atRiskOfTrimming: false,
    notes: stepText ? ["Additive after base system prompt"] : ["Optional step override"],
  };

  // 3. Incoming Input Summary (priority 90)
  const inputMode = effectiveStep?.inputMode ?? (config.inputMode === "last_value" ? "last_value" : "auto");
  const incomingEdges = edges.filter((e) => e.target === nodeId);
  const incomingShapes = incomingEdges.map((edge) => {
    const src = nodes.find((n) => n.id === edge.source);
    if (!src) return `${edge.source}: (missing node)`;
    const srcSchema =
      src.type === "input"
        ? src.contract?.outputSchema ?? src.contract?.inputSchema
        : src.contract?.outputSchema;
    const label = resolveLabel(src);
    return srcSchema
      ? `${label}: ${summarizeJsonSchema(srcSchema)}`
      : `${label}: <uncontracted runtime output placeholder>`;
  });
  const incomingContent = sanitizePreviewText(
    [
      `Input mode: ${inputMode === "last_value" ? "last_value (latest predecessor)" : "auto (join branches or last value)"}`,
      isDeltaResume
        ? "Resume payload: CONTINUATION INPUT (latest loop feedback or review handoff)"
        : incomingShapes.length > 0
          ? `Expected upstream shape:\n- ${incomingShapes.join("\n- ")}`
          : "Expected upstream shape: <workflow input / predecessor placeholder>",
    ].join("\n"),
  );
  const incomingSection: ContextPreviewSection = {
    id: "incoming_input",
    title: "Incoming Input Summary",
    priority: 90,
    status: "included",
    content: incomingContent,
    estimatedTokens: estimateTokensUtf8(incomingContent),
    atRiskOfTrimming: false,
    notes: [isDeltaResume ? "Continuation input" : `inputMode: ${inputMode}`],
  };

  // 4. Selected Upstream Results (priority 70)
  const selectedResultIds = Array.isArray(config.nodeResultIds)
    ? config.nodeResultIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const upstreamDeps = projection.resultDependencies.filter((d) => d.targetNodeId === nodeId);
  const brokenRefs = upstreamDeps.filter((d) => d.status !== "valid");
  if (brokenRefs.length > 0) {
    warnings.push(`${brokenRefs.length} selected upstream result reference(s) are missing or unreachable.`);
  }
  const upstreamLines =
    upstreamDeps.length > 0
      ? upstreamDeps.map((dep) =>
          dep.status === "valid"
            ? `- ${dep.sourceLabel} (upstream result placeholder)`
            : `- ${dep.sourceLabel} [${dep.status.toUpperCase()}: ${dep.reason ?? "unavailable"}]`,
        )
      : selectedResultIds.map((id) => `- ${id}`);
  const upstreamContent = sanitizePreviewText(
    upstreamLines.length > 0
      ? upstreamLines.join("\n")
      : "(No explicit upstream nodeResultIds selected)",
  );
  const upstreamSection: ContextPreviewSection = {
    id: "upstream_results",
    title: "Selected Upstream Results",
    priority: 70,
    status:
      brokenRefs.length > 0 ? "warning" : upstreamLines.length > 0 ? "included" : "empty",
    content: upstreamContent,
    estimatedTokens: upstreamLines.length > 0 ? estimateTokensUtf8(upstreamContent) : 0,
    atRiskOfTrimming: false,
    notes:
      brokenRefs.length > 0
        ? [`${brokenRefs.length} broken/unreachable reference(s)`]
        : [`${upstreamLines.length} selected`],
  };

  // 5. Shared / Long-Term Memory Inputs (priority 65)
  const upstreamIds = getUpstreamNodeIds(definition, nodeId);
  const memoryNodes = nodes.filter(
    (n) =>
      n.type === "memory" &&
      (upstreamIds.has(n.id) || edges.some((e) => e.source === n.id && e.target === nodeId)),
  );
  const memoryLines: string[] = [];
  for (const mem of memoryNodes) {
    const mc = mem.config as MemoryNodeConfig;
    memoryLines.push(`- ${resolveLabel(mem)} (${mc.memoryType}:${mc.key || "<unset>"}, mode: ${mc.mode})`);
  }
  if (agent?.memory?.enabled) {
    const stMax = effectiveStep?.shortTermMemoryMaxTokens ?? agent.memory.shortTerm?.maxTokens;
    memoryLines.push(
      `- Agent memory (${agent.memory.scope}, mode: ${agent.memory.mode}${stMax ? `, maxTokens: ${stMax}` : ""})`,
    );
    if (agent.memory.longTerm?.enabled) {
      const scopes = (agent.memory.longTerm.readableNamespaces ?? []).map((ns) => ns.scope);
      const scopeText = scopes.length > 0 ? scopes.join(", ") : "default";
      memoryLines.push(`- Agent long-term memory (${scopeText})`);
    }
  }
  const memoryContent = sanitizePreviewText(
    memoryLines.length > 0 ? memoryLines.join("\n") : "(No connected Memory nodes or agent memory enabled)",
  );
  const memorySection: ContextPreviewSection = {
    id: "memory_inputs",
    title: "Shared & Long-Term Memory Inputs",
    priority: 65,
    status: memoryLines.length > 0 ? "included" : "empty",
    content: memoryContent,
    estimatedTokens: memoryLines.length > 0 ? estimateTokensUtf8(memoryContent) : 0,
    atRiskOfTrimming: false,
    notes: memoryNodes.length > 0 ? [`${memoryNodes.length} connected memory node(s)`] : [],
  };

  // 6. Active Tool Subset (priority 45)
  const resolvedTools: ResolvedToolPreviewItem[] = [];
  if (agent) {
    const hasStepOverride = Array.isArray(config.activeTools);
    const effectiveToolSet = new Set(effectiveStep?.toolIds ?? []);
    for (const toolId of agent.tools) {
      const tool = toolById.get(toolId);
      const mcpAlias = tool?.category === "mcp" ? getMcpServerAlias(tool) ?? undefined : undefined;
      let status: ResolvedToolPreviewItem["status"];
      if (!tool || tool.enabled === false) {
        status = "disabled";
      } else if (!hasStepOverride) {
        status = "inherited";
      } else if (effectiveToolSet.has(toolId)) {
        status = "active";
      } else {
        status = "restricted";
      }
      resolvedTools.push({
        id: toolId,
        name: tool?.name ?? toolId,
        category: tool?.category ?? "unknown",
        ...(mcpAlias ? { mcpServerAlias: mcpAlias } : {}),
        status,
      });
    }
  }
  const activeToolItems = resolvedTools.filter((t) => t.status === "inherited" || t.status === "active");
  const toolsSummaryLines = resolvedTools.map((t) => {
    const scope = t.mcpServerAlias ? `MCP:${t.mcpServerAlias}` : t.category;
    return `- ${t.name} [${scope}] (${t.status})`;
  });
  const modeSummary = effectiveStep
    ? `Execution mode: ${effectiveStep.executionMode} (maxToolSteps: ${effectiveStep.maxToolSteps})${agent && !supportsActiveTools(agent.backend) ? " · step tool filtering unsupported by backend" : ""}`
    : "Execution mode: unlinked";
  const toolsContent = sanitizePreviewText(
    [modeSummary, ...(toolsSummaryLines.length > 0 ? toolsSummaryLines : ["(No callable tools)"])].join("\n"),
  );
  const toolsSection: ContextPreviewSection = {
    id: "active_tools",
    title: "Active Tool Subset",
    priority: 45,
    status: activeToolItems.length > 0 ? "included" : "empty",
    content: toolsContent,
    estimatedTokens: activeToolItems.length > 0 ? estimateTokensUtf8(toolsContent) : 0,
    atRiskOfTrimming: false,
    notes: [
      `${activeToolItems.length}/${resolvedTools.length} active`,
      effectiveStep ? effectiveStep.executionMode : "single_turn",
    ],
  };

  // 7. Session Continuation Behavior (priority 35)
  const sessionLines = [
    `Mode: ${sessionMode}`,
    ...(sessionKey ? [`Session key: ${sessionKey}`] : []),
    ...(supportsResumeView ? [`Resume prompt mode: ${resumePromptMode}`] : []),
    ...(sharedPeerLabels.length > 0 ? [`Shared with: ${sharedPeerLabels.join(", ")}`] : []),
    ...(config.reinvokeOnClarification ? ["Re-invokes same session after clarification"] : []),
  ];
  const sessionContent = sanitizePreviewText(sessionLines.join("\n"));
  const sessionSection: ContextPreviewSection = {
    id: "session_continuation",
    title: "Session Continuation Behavior",
    priority: 35,
    status: "included",
    content: sessionContent,
    estimatedTokens: estimateTokensUtf8(sessionContent),
    atRiskOfTrimming: false,
    notes: [sessionMode, ...(supportsResumeView ? [`resume: ${resumePromptMode}`] : [])],
  };

  // 8. Output Contract Requirements (priority 25)
  const outputSchema = node?.contract?.outputSchema;
  const maxBytes = node?.contract?.maxPayloadBytes ?? DEFAULT_CONTRACT_PAYLOAD_BYTES;
  const captureEvidence = node?.contract?.captureEvidence === true;
  const hasContract = Boolean(node?.contract);
  const contractContent = sanitizePreviewText(
    [
      `Output schema: ${summarizeJsonSchema(outputSchema)}`,
      `Max payload bytes: ${maxBytes}`,
      `Evidence capture: ${captureEvidence ? "enabled" : "disabled"}`,
    ].join("\n"),
  );
  const contractSection: ContextPreviewSection = {
    id: "output_contract",
    title: "Output Contract Requirements",
    priority: 25,
    status: hasContract ? "included" : "empty",
    content: contractContent,
    estimatedTokens: hasContract ? estimateTokensUtf8(contractContent) : 0,
    atRiskOfTrimming: false,
    notes: hasContract ? [`limit ${maxBytes} B`] : ["No output contract"],
  };

  const sections: ContextPreviewSection[] = [
    basePromptSection,
    wsSection,
    skillsSection,
    stepSection,
    incomingSection,
    upstreamSection,
    memorySection,
    toolsSection,
    sessionSection,
    contractSection,
  ];

  // Token Budget Accounting
  const windowInfo = resolveModelContextWindow(agent?.backend);
  const overrideMaxTokens = effectiveStep?.modelSettings.maxTokens;
  const reservedOutputTokens =
    typeof overrideMaxTokens === "number" && overrideMaxTokens > 0 && overrideMaxTokens < windowInfo.contextWindowTokens
      ? Math.min(DEFAULT_RESERVED_OUTPUT_TOKENS, overrideMaxTokens)
      : DEFAULT_RESERVED_OUTPUT_TOKENS;
  const availableInputTokens = Math.max(1024, windowInfo.contextWindowTokens - reservedOutputTokens);

  let cumulative = 0;
  for (const section of sections) {
    cumulative += section.estimatedTokens;
    if (cumulative > availableInputTokens && section.estimatedTokens > 0 && section.priority < 90) {
      section.atRiskOfTrimming = true;
    }
  }
  const estimatedInputTokens = cumulative;
  const overBudget = estimatedInputTokens > availableInputTokens;
  if (overBudget) {
    warnings.push(
      `Estimated input (${estimatedInputTokens} tokens) exceeds available input budget (${availableInputTokens} tokens). Lower-priority context may be trimmed.`,
    );
  }

  const budget: ContextPreviewTokenBudget = {
    contextWindowTokens: windowInfo.contextWindowTokens,
    contextWindowSource: windowInfo.source,
    reservedOutputTokens,
    availableInputTokens,
    estimatedInputTokens,
    utilizationRatio: Number((estimatedInputTokens / availableInputTokens).toFixed(4)),
    overBudget,
    estimateDisclaimer: CONTEXT_ESTIMATE_DISCLAIMER,
  };

  const copyableText = sanitizePreviewText(
    [
      `EFFECTIVE CONTEXT PREVIEW — ${node ? resolveLabel(node) : nodeId} (${visitMode === "resume" ? "Loop Continuation" : "First Visit"})`,
      `Agent: ${agent ? `${agent.name} [${agentBackendLabel(agent.backend)}]` : "Unlinked / Unavailable"}`,
      `Estimated tokens: ~${budget.estimatedInputTokens} / ${budget.availableInputTokens} available (${budget.contextWindowTokens} window, ${budget.contextWindowSource === "known_model" ? "known model" : "default 128k"}) — ${budget.estimateDisclaimer}`,
      "",
      ...sections.map(
        (s) =>
          `## [P${s.priority}] ${s.title} (~${s.estimatedTokens} tokens · ${s.status}${s.atRiskOfTrimming ? " · TRIM RISK" : ""})\n${s.content}`,
      ),
    ].join("\n\n"),
  );

  return {
    nodeId,
    nodeLabel: node ? resolveLabel(node) : nodeId,
    linkedAgent: agent
      ? {
          id: agent.id,
          name: sanitizePreviewText(agent.name),
          backendLabel: sanitizePreviewText(agentBackendLabel(agent.backend)),
          enabled: agent.enabled !== false,
        }
      : null,
    visitMode,
    supportsResumeView,
    sessionSummary: {
      sessionMode,
      ...(sessionKey ? { sessionKey } : {}),
      resumePromptMode,
      sharedPeerLabels,
    },
    tools: resolvedTools,
    skills: resolvedSkills,
    workspaceInstructions: {
      bindingStatus: wsBindingStatus,
      provenance: wsProvenance,
      files: wsFiles,
      warnings: wsWarnings,
    },
    sections,
    budget,
    copyableText,
    warnings,
  };
}
