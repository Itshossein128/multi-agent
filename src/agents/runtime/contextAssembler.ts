import { estimateTokensUtf8, type AgentRecord } from "@multi-agent/types";
import { serializeHandoffForContext, type AgentHandoff } from "./handoff";
import type { MemoryAccessContext } from "../../memory/contracts";
import { DefaultMemoryContextFormatter } from "../../memory/application/memoryContextFormatter";
import { type ShortTermHistories, type HistoryEntry, boundHistory, boundedInteger, boundText, historyKey } from "./shortTermMemory";
import type { RuntimeMemoryDependencies } from "../../memory/contracts";
import {
  DEFAULT_WORKING_MEMORY_CONTEXT_BUDGET_TOKENS,
  WORKING_MEMORY_CONTEXT_HEADER,
  WORKING_MEMORY_CONTEXT_FOOTER,
  selectWorkingMemoryForContext,
  serializeWorkingMemoryForContext,
  workingMemoryDiagnostics,
  type WorkingMemoryDiagnostics,
  type WorkingMemoryEntries,
  type WorkingMemorySelection,
} from "./workingMemory";

// ─── Context Source Types ────────────────────────────────────────────────────

export type ContextSource =
  | "system"
  | "workspace_instructions"
  | "skill_catalog"
  | "step_instruction"
  | "task"
  | "history"
  | "long_term_memory"
  | "handoff"
  | "working_memory"
  | "runtime_state"
  | "previous_output"
  | "metadata";

// ─── Context Item ────────────────────────────────────────────────────────────

export interface ContextItem {
  /** Stable identifier for deduplication and diagnostics. */
  id: string;
  /** Where this context came from. */
  source: ContextSource;
  /** Higher priority = included first when budget is tight. */
  priority: number;
  /** The actual content to be serialized by the executor. */
  content: unknown;
  /** Estimated tokens consumed by this item. */
  estimatedTokens: number;
  /** If true, this item must never be pruned by the assembler. */
  required?: boolean;
  /** Provider-specific provenance metadata (not sent to model). */
  metadata?: Record<string, unknown>;
}

// Handoff context request fields
export interface ContextAssemblyRequest {
  runId: string;
  workflowId: string;
  nodeId: string;
  agentId: string;
  agent: AgentRecord;
  task: unknown;
  systemPrompt?: string;
  /** Layer 3 bounded, redacted AGENTS.md text (API & local opt-in only; never CLI). */
  workspaceInstructionsText?: string;
  /** Layer 2 compact skill catalog summary (API ReAct/Auto only; never CLI or local). */
  skillCatalogText?: string;
  /** Additive step task instruction; does not replace systemPrompt. */
  taskInstruction?: string;
  history?: HistoryEntry[];
  longTermMemoryContext?: string;
  longTermMemoryEvents?: unknown[];
  /** Phase 8: which retrieved memories were injected, with token accounting by kind. */
  longTermMemoryMeta?: { memoryIds: string[]; tokens: number; tokensByKind: { semantic: number; episodic: number; procedural: number } };
  handoffs?: Record<string, AgentHandoff>;
  /** Run-scoped structured working memory entries from checkpointed state. */
  workingMemory?: WorkingMemoryEntries;
  /** Sub-budget for working memory; defaults to DEFAULT_WORKING_MEMORY_CONTEXT_BUDGET_TOKENS. */
  workingMemoryBudgetTokens?: number;
  previousOutput?: unknown;
  branchState?: string;
  runtimeState?: Record<string, unknown>;
  memoryAccess?: MemoryAccessContext;
  model?: {
    provider?: string;
    model?: string;
    contextWindowTokens?: number;
  };
  metadata?: Record<string, unknown>;
}

// ─── Assembled Context ───────────────────────────────────────────────────────

export interface AssembledContext {
  /** Selected items in priority order, ready for executor serialization. */
  items: ContextItem[];
  /** Token budget accounting. */
  budget: {
    maxTokens: number;
    reservedOutputTokens: number;
    availableInputTokens: number;
    usedTokens: number;
    droppedTokens: number;
  };
  /** Items that were dropped due to budget constraints. */
  droppedItems: { id: string; source: ContextSource; reason: string }[];
  /** Assembly diagnostics. */
  diagnostics: {
    itemCount: number;
    droppedItemCount: number;
    sources: Record<ContextSource, { count: number; tokens: number }>;
    /** Counts only â€” entry contents are never reported here. */
    workingMemory: WorkingMemoryDiagnostics;
  };
}

// ─── Token Estimator ─────────────────────────────────────────────────────────

export interface TokenEstimator {
  estimate(value: unknown): number;
}

/** UTF-8 byte count as a conservative token upper bound. Safe, deterministic, no dependencies. */
export class Utf8ByteEstimator implements TokenEstimator {
  estimate(value: unknown): number {
    return estimateTokensUtf8(value);
  }
}

// ─── Default Token Budget ────────────────────────────────────────────────────

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_RESERVED_OUTPUT = 8_000;

function resolveInputBudget(model?: { contextWindowTokens?: number }, reservedOutput?: number): number {
  const window = model?.contextWindowTokens && model.contextWindowTokens > 0
    ? model.contextWindowTokens
    : DEFAULT_CONTEXT_WINDOW;
  const output = reservedOutput ?? DEFAULT_RESERVED_OUTPUT;
  return Math.max(1024, window - output);
}

// ─── Priority Constants ──────────────────────────────────────────────────────

export const PRIORITY = {
  SYSTEM: 100,
  /** Layer 3: bounded, redacted workspace AGENTS.md instructions (opt-in API/local only). */
  WORKSPACE_INSTRUCTIONS: 98,
  /** Layer 2: compact on-demand skill catalog (API ReAct/Auto only). */
  SKILL_CATALOG: 97,
  /** After base system, before task/input. */
  STEP_INSTRUCTION: 95,
  TASK: 90,
  HANDOFF: 70,
  WORKING_MEMORY: 65,
  RUNTIME_STATE: 60,
  LONG_TERM_MEMORY: 50,
  HISTORY: 40,
  PREVIOUS_OUTPUT: 30,
  METADATA: 10,
} as const;

// ─── ContextAssembler ────────────────────────────────────────────────────────

export interface ContextAssembler {
  assemble(request: ContextAssemblyRequest): Promise<AssembledContext>;
}

export interface DefaultContextAssemblerOptions {
  estimator?: TokenEstimator;
  defaultInputBudget?: number;
  memoryDependencies?: RuntimeMemoryDependencies;
  now?: () => number;
}

export class DefaultContextAssembler implements ContextAssembler {
  private readonly estimator: TokenEstimator;
  private readonly defaultInputBudget: number;
  private readonly memoryDeps?: RuntimeMemoryDependencies;

  constructor(private readonly options: DefaultContextAssemblerOptions = {}) {
    this.estimator = options.estimator ?? new Utf8ByteEstimator();
    this.defaultInputBudget = options.defaultInputBudget ?? resolveInputBudget();
    this.memoryDeps = options.memoryDependencies;
  }

  async assemble(request: ContextAssemblyRequest): Promise<AssembledContext> {
    const inputBudget = request.model?.contextWindowTokens
      ? resolveInputBudget(request.model)
      : this.defaultInputBudget;
    const reservedOutput = DEFAULT_RESERVED_OUTPUT;

    // 1. Acquire all context items
    const items: ContextItem[] = [];

    // System instructions — always required, highest priority
    const systemText = request.systemPrompt || "You are a helpful workflow agent.";
    items.push({
      id: `system:${request.agentId}`,
      source: "system",
      priority: PRIORITY.SYSTEM,
      content: { type: "system", text: systemText },
      estimatedTokens: this.estimator.estimate(systemText),
      required: true,
    });

    // Layer 3 — bounded workspace instructions (opt-in API/local only)
    const workspaceInstructionsText =
      typeof request.workspaceInstructionsText === "string"
        ? request.workspaceInstructionsText.trim()
        : "";
    if (workspaceInstructionsText) {
      items.push({
        id: `workspace-instructions:${request.nodeId}`,
        source: "workspace_instructions",
        priority: PRIORITY.WORKSPACE_INSTRUCTIONS,
        content: { type: "workspace_instructions", text: workspaceInstructionsText },
        estimatedTokens: this.estimator.estimate(workspaceInstructionsText),
        required: false,
      });
    }

    // Layer 2 — compact skill catalog (API ReAct/Auto only)
    const skillCatalogText =
      typeof request.skillCatalogText === "string" ? request.skillCatalogText.trim() : "";
    if (skillCatalogText) {
      items.push({
        id: `skill-catalog:${request.nodeId}`,
        source: "skill_catalog",
        priority: PRIORITY.SKILL_CATALOG,
        content: { type: "skill_catalog", text: skillCatalogText },
        estimatedTokens: this.estimator.estimate(skillCatalogText),
        required: false,
      });
    }

    // Additive step instruction — after base system, before task/input
    const stepInstruction =
      typeof request.taskInstruction === "string" ? request.taskInstruction.trim() : "";
    if (stepInstruction) {
      items.push({
        id: `step-instruction:${request.nodeId}`,
        source: "step_instruction",
        priority: PRIORITY.STEP_INSTRUCTION,
        content: { type: "step_instruction", text: stepInstruction },
        estimatedTokens: this.estimator.estimate(stepInstruction),
        required: true,
      });
    }

    // Current task — always required
    const taskText = typeof request.task === "string"
      ? request.task
      : JSON.stringify(request.task ?? {});
    items.push({
      id: `task:${request.nodeId}`,
      source: "task",
      priority: PRIORITY.TASK,
      content: { type: "task", text: taskText },
      estimatedTokens: this.estimator.estimate(taskText),
      required: true,
    });

    // Node input may be replaced by a predecessor's output. Preserve the
    // user's original workflow request as required, executor-visible context.
    const runtimeState = { ...request.runtimeState };
    if (Object.prototype.hasOwnProperty.call(runtimeState, "workflowInput")) {
      const originalText = `ORIGINAL WORKFLOW INPUT:\n${JSON.stringify(runtimeState.workflowInput ?? {})}`;
      items.push({
        id: `workflow-input:${request.workflowId}`,
        source: "task",
        priority: PRIORITY.TASK + 1,
        content: { type: "task", text: originalText },
        estimatedTokens: this.estimator.estimate(originalText),
        required: true,
      });
      delete runtimeState.workflowInput;
    }

    // Structured handoffs from predecessor agents
    if (request.handoffs) {
      const handoffEntries = Object.entries(request.handoffs)
        .sort(([a], [b]) => a.localeCompare(b)); // deterministic ordering
      for (const [sourceNodeId, handoff] of handoffEntries) {
        const handoffText = serializeHandoffForContext(handoff);
        items.push({
          id: `handoff:${sourceNodeId}:${handoff.id}`,
          source: "handoff",
          priority: PRIORITY.HANDOFF,
          content: { type: "handoff", handoff, text: handoffText },
          estimatedTokens: this.estimator.estimate(handoffText),
          required: false,
          metadata: {
            handoffId: handoff.id,
            sourceNodeId,
            sourceAgentId: handoff.sourceAgentId,
            status: handoff.status,
            findingCount: handoff.findings.length,
            decisionCount: handoff.decisions.length,
          },
        });
      }
    }

    // Runtime state (memory, branch) — if present, as separate items
    // Run-scoped structured working memory. Only entries this viewer may see are
    // candidates: workflow-scoped entries plus the viewer's own agent-private
    // entries. Another agent's private entries are never selected.
    const workingMemorySelection: WorkingMemorySelection = selectWorkingMemoryForContext(request.workingMemory, {
      agentId: request.agentId,
      runId: request.runId,
      budgetTokens: request.workingMemoryBudgetTokens ?? DEFAULT_WORKING_MEMORY_CONTEXT_BUDGET_TOKENS,
      estimate: (value) => this.estimator.estimate(value),
    });
    if (workingMemorySelection.selected.length > 0) {
      const workingMemoryText = serializeWorkingMemoryForContext(workingMemorySelection.selected);
      items.push({
        id: `working-memory:${request.runId}:${request.agentId}`,
        source: "working_memory",
        priority: PRIORITY.WORKING_MEMORY,
        content: {
          type: "working_memory",
          entries: workingMemorySelection.selected,
          text: workingMemoryText,
        },
        estimatedTokens: this.estimator.estimate(workingMemoryText),
        metadata: {
          activeCount: workingMemorySelection.selected.length,
          droppedByBudget: workingMemorySelection.dropped.length,
        },
      });
    }

    if (request.runtimeState) {
      const stateText = JSON.stringify(runtimeState);
      if (stateText !== "{}") {
        items.push({
          id: `runtime:${request.nodeId}`,
          source: "runtime_state",
          priority: PRIORITY.RUNTIME_STATE,
          content: { type: "runtime_state", data: runtimeState },
          estimatedTokens: this.estimator.estimate(stateText),
          metadata: { keys: Object.keys(runtimeState) },
        });
      }
    }

    // Branch state — if present
    if (request.branchState) {
      items.push({
        id: `branch:${request.nodeId}:${request.branchState}`,
        source: "runtime_state",
        priority: PRIORITY.RUNTIME_STATE,
        content: { type: "branch_state", value: request.branchState },
        estimatedTokens: this.estimator.estimate(request.branchState),
      });
    }

    // Long-term memory — retrieve from memory service if available
    if (request.longTermMemoryContext) {
      let ltmContext = request.longTermMemoryContext;
      const duplicateMemoryIds: string[] = [];
      try {
        const parsed = JSON.parse(ltmContext) as {
          type?: string;
          warning?: string;
          memories?: Array<{
            id: string;
            kind?: string;
            subject?: string;
            content?: string;
            namespace?: { scope?: string; id?: string };
            updatedAt?: string;
            supersededByMemoryId?: string;
            supersedesMemoryId?: string;
            [key: string]: unknown;
          }>;
        };
        if (parsed && Array.isArray(parsed.memories) && parsed.memories.length > 0) {
          const higherPriorityTexts: string[] = [];
          if (typeof request.task === "string") higherPriorityTexts.push(request.task.toLowerCase());
          else if (request.task) higherPriorityTexts.push(JSON.stringify(request.task).toLowerCase());
          if (request.handoffs) {
            for (const h of Object.values(request.handoffs)) {
              higherPriorityTexts.push(serializeHandoffForContext(h).toLowerCase());
            }
          }
          if (workingMemorySelection.selected.length > 0) {
            higherPriorityTexts.push(serializeWorkingMemoryForContext(workingMemorySelection.selected).toLowerCase());
          }

          // 1. Explicit temporal supersession
          const droppedIds = new Set<string>();
          for (const a of parsed.memories) {
            for (const b of parsed.memories) {
              if (a.id === b.id) continue;
              if (a.supersededByMemoryId === b.id || b.supersedesMemoryId === a.id) {
                droppedIds.add(a.id);
              }
            }
          }

          // 2. Cross-scope precedence & conflict resolution: run > agent > project > organization
          const SCOPE_PRECEDENCE: Record<string, number> = {
            workflow: 4,
            run: 4,
            agent: 3,
            project: 2,
            user: 2,
            organization: 1,
          };

          for (let i = 0; i < parsed.memories.length; i++) {
            const a = parsed.memories[i];
            if (droppedIds.has(a.id)) continue;
            for (let j = i + 1; j < parsed.memories.length; j++) {
              const b = parsed.memories[j];
              if (droppedIds.has(b.id)) continue;

              const isConflict = Boolean(
                (a.subject && b.subject && a.subject.toLowerCase() === b.subject.toLowerCase()) ||
                (a.supersededByMemoryId && a.supersededByMemoryId === b.id) ||
                (b.supersededByMemoryId && b.supersededByMemoryId === a.id)
              );

              if (isConflict) {
                const rankA = SCOPE_PRECEDENCE[a.namespace?.scope ?? "organization"] ?? 1;
                const rankB = SCOPE_PRECEDENCE[b.namespace?.scope ?? "organization"] ?? 1;
                if (rankA > rankB) {
                  droppedIds.add(b.id);
                } else if (rankB > rankA) {
                  droppedIds.add(a.id);
                  break;
                } else {
                  // Same scope rank: newer updatedAt wins
                  const timeA = Date.parse(a.updatedAt ?? "") || 0;
                  const timeB = Date.parse(b.updatedAt ?? "") || 0;
                  if (timeB > timeA) {
                    droppedIds.add(a.id);
                    break;
                  } else if (timeA > timeB) {
                    droppedIds.add(b.id);
                  }
                }
              }
            }
          }

          const retainedMemories: Array<{ id: string; kind?: string; content?: string }> = [];
          for (const mem of parsed.memories) {
            if (droppedIds.has(mem.id)) {
              duplicateMemoryIds.push(mem.id);
              continue;
            }
            const content = typeof mem.content === "string" ? mem.content.toLowerCase().trim() : "";
            const isSubsumed = content.length > 10 && higherPriorityTexts.some(src => src.includes(content));
            if (isSubsumed) {
              duplicateMemoryIds.push(mem.id);
            } else {
              retainedMemories.push(mem);
            }
          }

          if (duplicateMemoryIds.length > 0) {
            if (retainedMemories.length === 0) {
              ltmContext = "";
            } else {
              parsed.memories = retainedMemories;
              ltmContext = JSON.stringify(parsed);
            }
          }
        }
      } catch {
        // Fall back to unaltered context
      }

      if (ltmContext.trim()) {
        items.push({
          id: `memory:${request.agentId}:${request.nodeId}`,
          source: "long_term_memory",
          priority: PRIORITY.LONG_TERM_MEMORY,
          content: { type: "long_term_memory", text: ltmContext },
          estimatedTokens: this.estimator.estimate(ltmContext),
          // Phase 8/9: memoryIds/tokens record which retrieved memories the assembler
          // actually accepted (retrieved ≠ injected). IDs and counts only, never content.
          metadata: {
            events: request.longTermMemoryEvents,
            ...(request.longTermMemoryMeta ? {
              memoryIds: request.longTermMemoryMeta.memoryIds.filter(id => !duplicateMemoryIds.includes(id)),
              memoryTokens: request.longTermMemoryMeta.tokens,
              tokensByKind: request.longTermMemoryMeta.tokensByKind,
            } : {}),
            ...(duplicateMemoryIds.length > 0 ? { crossSourceDuplicateMemoryIds: duplicateMemoryIds } : {}),
          },
        });
      }
    }

    // Short-term history — bounded entries
    if (request.history && request.history.length > 0) {
      const historyText = request.history.map(h =>
        `USER: ${typeof h.input === "string" ? h.input : JSON.stringify(h.input)}` +
        `${h.toolSummary ? `\nTOOLS:\n${h.toolSummary}` : ""}` +
        `\nASSISTANT: ${typeof h.output === "string" ? h.output : JSON.stringify(h.output)}`
      ).join("\n\n");
      items.push({
        id: `history:${request.agentId}:${request.runId}`,
        source: "history",
        priority: PRIORITY.HISTORY,
        content: { type: "history", entries: request.history },
        estimatedTokens: this.estimator.estimate(historyText),
        metadata: { entryCount: request.history.length },
      });
    }

    // Previous output — only if no handoffs exist (raw fallback)
    // When structured handoffs are available, raw output is not included as context
    // to prevent context bloat. Raw output remains in run events for observability.
    if (request.previousOutput !== undefined && !request.handoffs) {
      const prevText = typeof request.previousOutput === "string"
        ? request.previousOutput
        : JSON.stringify(request.previousOutput);
      items.push({
        id: `prev:${request.nodeId}`,
        source: "previous_output",
        priority: PRIORITY.PREVIOUS_OUTPUT,
        content: { type: "previous_output", text: prevText },
        estimatedTokens: this.estimator.estimate(prevText),
      });
    }

    // Metadata — lowest priority
    if (request.metadata && Object.keys(request.metadata).length > 0) {
      const metaText = JSON.stringify(request.metadata);
      items.push({
        id: `meta:${request.nodeId}`,
        source: "metadata",
        priority: PRIORITY.METADATA,
        content: { type: "metadata", data: request.metadata },
        estimatedTokens: this.estimator.estimate(metaText),
      });
    }

    // 2. Sort by priority (descending), then deterministic tie-break by ID
    items.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

    // 3. Select items within budget
    const selected: ContextItem[] = [];
    const dropped: AssembledContext["droppedItems"] = [];
    const sourceStats: Record<string, { count: number; tokens: number }> = {};
    let usedTokens = 0;
    let droppedTokens = 0;

    for (const item of items) {
      if (item.required || usedTokens + item.estimatedTokens <= inputBudget) {
        selected.push(item);
        usedTokens += item.estimatedTokens;
        const src = sourceStats[item.source] ?? { count: 0, tokens: 0 };
        src.count++;
        src.tokens += item.estimatedTokens;
        sourceStats[item.source] = src;
      } else if (item.required) {
        // Required item exceeds budget — include it anyway (better than losing system/task)
        selected.push(item);
        usedTokens += item.estimatedTokens;
        const src = sourceStats[item.source] ?? { count: 0, tokens: 0 };
        src.count++;
        src.tokens += item.estimatedTokens;
        sourceStats[item.source] = src;
      } else {
        dropped.push({ id: item.id, source: item.source, reason: "budget_exceeded" });
        droppedTokens += item.estimatedTokens;
      }
    }

    // 4. Build diagnostics
    const sources: Record<ContextSource, { count: number; tokens: number }> = {
      system: sourceStats["system"] ?? { count: 0, tokens: 0 },
      workspace_instructions: sourceStats["workspace_instructions"] ?? { count: 0, tokens: 0 },
      skill_catalog: sourceStats["skill_catalog"] ?? { count: 0, tokens: 0 },
      step_instruction: sourceStats["step_instruction"] ?? { count: 0, tokens: 0 },
      task: sourceStats["task"] ?? { count: 0, tokens: 0 },
      history: sourceStats["history"] ?? { count: 0, tokens: 0 },
      long_term_memory: sourceStats["long_term_memory"] ?? { count: 0, tokens: 0 },
      handoff: sourceStats["handoff"] ?? { count: 0, tokens: 0 },
      working_memory: sourceStats["working_memory"] ?? { count: 0, tokens: 0 },
      runtime_state: sourceStats["runtime_state"] ?? { count: 0, tokens: 0 },
      previous_output: sourceStats["previous_output"] ?? { count: 0, tokens: 0 },
      metadata: sourceStats["metadata"] ?? { count: 0, tokens: 0 },
    };

    return {
      items: selected,
      budget: {
        maxTokens: inputBudget,
        reservedOutputTokens: reservedOutput,
        availableInputTokens: inputBudget,
        usedTokens,
        droppedTokens,
      },
      droppedItems: dropped,
      diagnostics: {
        itemCount: selected.length,
        droppedItemCount: dropped.length,
        sources: sources as Record<ContextSource, { count: number; tokens: number }>,
        workingMemory: workingMemoryDiagnostics(
          request.workingMemory,
          { agentId: request.agentId, runId: request.runId },
          workingMemorySelection,
        ),
      },
    };
  }
}
