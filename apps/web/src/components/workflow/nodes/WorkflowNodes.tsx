"use client";

import React from "react";
import { Handle, NodeProps, NodeTypes, Position } from "@xyflow/react";
import {
  AlertTriangle,
  Bot,
  Boxes,
  Circle,
  CheckCircle2,
  Clock3,
  LoaderCircle,
  CircleMinus,
  CircleAlert,
  Database,
  GitBranch,
  GitFork,
  GitMerge,
  Link2,
  LogIn,
  LogOut,
  Plug,
  Repeat,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  AgentNodeConfig,
  AgentRecord,
  ApprovalNodeConfig,
  ConditionNodeConfig,
  MemoryNodeConfig,
  NODE_TYPE_META,
  ToolNodeConfig,
  type ToolRecord,
  WorkflowNode,
  agentBackendLabel,
  getMcpServerAlias,
  getMcpToolName,
  type MemoryNodeIndicator,
  type NodeSessionIndicator,
} from "@/lib/workflow/types";
import type { SkillRecord } from "@multi-agent/types";
import { cn } from "@/lib/utils";
import { APPROVAL_HANDLE_AFFORDANCES } from "@/lib/workflow/canvasRoutingHandles";

import type { CanvasNodeLiveStatus, LiveWorkflowNodeDataFields } from "../live/liveCanvas.types";

export interface WorkflowNodeData extends Record<string, unknown>, LiveWorkflowNodeDataFields {
  node: WorkflowNode;
  agent?: AgentRecord;
  tool?: ToolRecord;
  agentTools?: ToolRecord[];
  /** Optional resolved organization skills attached to this agent (backward compatible with RunExecutionGraph). */
  agentSkills?: SkillRecord[];
  /** Optional indicator that Layer 3 workspace instructions are in scope for this step. */
  workspaceInstructionsInScope?: boolean;
  isToolDropTarget?: boolean;
  issueCount: number;
  issueTitle?: string;
  overlaySession?: NodeSessionIndicator;
  overlayMemory?: MemoryNodeIndicator;
  overlayBrokenRefCount?: number;
  overlayDimmed?: boolean;
}

function useNodeData(props: NodeProps): WorkflowNodeData {
  return props.data as WorkflowNodeData;
}

const HANDLE_CLASS =
  "!h-2.5 !w-2.5 !rounded-full !border-2 !border-zinc-950 !bg-zinc-500 hover:!bg-indigo-400";

const liveClasses: Record<CanvasNodeLiveStatus, string> = {
  idle: "ring-1 ring-zinc-600",
  running: "ring-2 ring-indigo-400 border-indigo-400",
  waiting_human: "ring-2 ring-amber-400 border-amber-400",
  completed: "ring-2 ring-emerald-400 border-emerald-400",
  failed: "ring-2 ring-red-400 border-red-400",
  stopped: "ring-1 ring-zinc-400 border-zinc-400",
  skipped: "opacity-50 border-dashed ring-1 ring-zinc-500",
};

function LiveStatusBadge({ liveStatus, liveErrorCode, waitingApproval }: LiveWorkflowNodeDataFields) {
  const status = waitingApproval ? "waiting_human" : liveStatus;
  if (!status) return null;
  const Icon = { idle: Circle, running: LoaderCircle, waiting_human: Clock3, completed: CheckCircle2, failed: CircleAlert, stopped: CircleMinus, skipped: CircleMinus }[status];
  const label = { idle: "Idle", running: "Running", waiting_human: "Waiting for approval", completed: "Completed", failed: "Failed", stopped: "Stopped", skipped: "Skipped" }[status];
  return <div className="mt-2 flex items-center gap-1.5 border-t border-zinc-800 pt-1.5 text-xs text-zinc-200" role="status">
    <Icon aria-hidden="true" className={cn("h-3.5 w-3.5", status === "running" && "animate-spin motion-reduce:animate-none")} />
    <span>{label}{status === "failed" && liveErrorCode ? ` · ${liveErrorCode}` : ""}</span>
  </div>;
}

interface NodeShellProps extends LiveWorkflowNodeDataFields {
  selected: boolean;
  node: WorkflowNode;
  issueCount: number;
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  issueTitle?: string;
  isToolDropTarget?: boolean;
  overlayBrokenRefCount?: number;
  overlayDimmed?: boolean;
  showTarget?: boolean;
  showSource?: boolean;
  children?: React.ReactNode;
}

function NodeShell({
  selected,
  liveStatus,
  liveErrorCode,
  waitingApproval,
  node,
  issueCount,
  issueTitle,
  isToolDropTarget,
  overlayBrokenRefCount,
  overlayDimmed,
  isReplayActive,
  icon,
  title,
  subtitle,
  showTarget = true,
  showSource = true,
  children,
}: NodeShellProps) {
  const meta = NODE_TYPE_META[node.type];
  return (
    <div
      data-live-status={waitingApproval ? "waiting_human" : liveStatus}
      data-overlay-dimmed={overlayDimmed ? "true" : undefined}
      title={issueTitle || undefined}
      data-issue-code={issueTitle?.includes("LINEAR_PIPELINE_CYCLE_FORBIDDEN") ? "LINEAR_PIPELINE_CYCLE_FORBIDDEN" : undefined}
      className={cn(
        "w-56 rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-xl backdrop-blur-md transition-all",
        selected ? cn(meta.borderSelected, "shadow-indigo-500/10") : meta.border,
        issueCount > 0 && "border-red-500/70 ring-1 ring-red-500/40",
        isToolDropTarget && "ring-2 ring-amber-400 border-amber-400",
        overlayDimmed && "opacity-40",
        liveStatus && liveClasses[waitingApproval ? "waiting_human" : liveStatus],
        isReplayActive && "ring-2 ring-sky-300 border-sky-300"
      )}
      data-replay-active={isReplayActive ? "true" : undefined}
    >
      {showTarget && <Handle type="target" position={Position.Top} id="in" className={HANDLE_CLASS} />}
      <div className="flex items-center gap-2">
        <div
          className={cn(
            "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md",
            meta.iconBg,
            meta.iconText
          )}
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-bold text-zinc-100 leading-tight">{title}</div>
          <div className="truncate text-[10px] text-zinc-400">{subtitle}</div>
        </div>
        {issueCount > 0 && (
          <CircleAlert className="h-3.5 w-3.5 flex-shrink-0 text-red-400" />
        )}
      </div>
      {children}
      {typeof overlayBrokenRefCount === "number" && overlayBrokenRefCount > 0 && (
        <div
          data-testid="node-overlay-broken-ref-badge"
          className="mt-1.5 flex items-center gap-1 rounded border border-rose-500/60 bg-rose-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200"
        >
          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>Broken upstream ref ({overlayBrokenRefCount})</span>
        </div>
      )}
      <LiveStatusBadge liveStatus={liveStatus} liveErrorCode={liveErrorCode} waitingApproval={waitingApproval} />
      {showSource && (
        <Handle type="source" position={Position.Bottom} id="out" className={HANDLE_CLASS} />
      )}
    </div>
  );
}

interface AgentToolChip {
  key: string;
  kind: "mcp" | "tool";
  label: string;
  title: string;
  muted: boolean;
}

const MAX_VISIBLE_TOOL_CHIPS = 4;
const MAX_VISIBLE_SKILL_CHIPS = 4;

interface AgentSkillChip {
  key: string;
  label: string;
  title: string;
  muted: boolean;
}

function buildAgentSkillChips(
  agent: AgentRecord,
  agentSkills: SkillRecord[] | undefined,
  activeSkills: string[] | undefined,
): { chips: AgentSkillChip[]; activeCount: number; skillsOffForStep: boolean } {
  const attached = agent.skills ?? [];
  const byId = new Map((agentSkills ?? []).map((s) => [s.id, s]));
  const skillsOffForStep = Array.isArray(activeSkills) && activeSkills.length === 0;
  const activeSet = Array.isArray(activeSkills) ? new Set(activeSkills) : null;
  const chips: AgentSkillChip[] = [];
  let activeCount = 0;

  for (const skillId of attached) {
    const resolved = byId.get(skillId);
    const enabled = resolved ? resolved.enabled !== false : true;
    const isActive = enabled && !skillsOffForStep && (activeSet === null || activeSet.has(skillId));
    if (isActive) activeCount += 1;
    const label = resolved?.slug ?? resolved?.name ?? skillId;
    chips.push({
      key: `skill:${skillId}`,
      label,
      title: !enabled
        ? `${label} (disabled)`
        : isActive
          ? label
          : `${label} (inactive for this step)`,
      muted: !isActive,
    });
  }

  return { chips, activeCount, skillsOffForStep };
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k tok`;
  }
  return `${Math.round(tokens)} tok`;
}

function formatCompactDuration(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")}s`;
  }
  return `${Math.round(ms)}ms`;
}

function buildAgentToolChips(
  agent: AgentRecord,
  agentTools: ToolRecord[] | undefined,
  activeTools: string[] | undefined,
): { chips: AgentToolChip[]; activeCount: number; toolsOffForStep: boolean } {
  const byId = new Map((agentTools ?? []).map((t) => [t.id, t]));
  const toolsOffForStep = Array.isArray(activeTools) && activeTools.length === 0;
  const activeSet = Array.isArray(activeTools) ? new Set(activeTools) : null;

  const mcpGroups = new Map<string, { id: string; name: string; active: boolean }[]>();
  const regularTools: { id: string; name: string; active: boolean }[] = [];
  let activeCount = 0;

  for (const toolId of agent.tools) {
    const resolved = byId.get(toolId);
    const isActive = !toolsOffForStep && (activeSet === null || activeSet.has(toolId));
    if (isActive) activeCount++;

    if (resolved?.category === "mcp") {
      const alias = getMcpServerAlias(resolved) ?? "mcp";
      const list = mcpGroups.get(alias) ?? [];
      list.push({ id: toolId, name: resolved.name, active: isActive });
      mcpGroups.set(alias, list);
    } else {
      regularTools.push({
        id: toolId,
        name: resolved?.name ?? toolId,
        active: isActive,
      });
    }
  }

  const chips: AgentToolChip[] = [];

  for (const [alias, items] of mcpGroups.entries()) {
    const activeInGroup = items.filter((item) => item.active).length;
    const allMuted = activeInGroup === 0;
    const isPartial = activeInGroup > 0 && activeInGroup < items.length;
    const label = isPartial
      ? `MCP: ${alias} (${activeInGroup}/${items.length})`
      : items.length > 1
        ? `MCP: ${alias} (${items.length})`
        : `MCP: ${alias}`;
    chips.push({
      key: `mcp:${alias}`,
      kind: "mcp",
      label,
      title: `MCP server ${alias}: ${items.map((i) => i.name).join(", ")}`,
      muted: allMuted,
    });
  }

  for (const item of regularTools) {
    chips.push({
      key: `tool:${item.id}`,
      kind: "tool",
      label: item.name,
      title: item.active ? item.name : `${item.name} (inactive for this step)`,
      muted: !item.active,
    });
  }

  return { chips, activeCount, toolsOffForStep };
}

function AgentNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const {
    node,
    agent,
    agentTools,
    agentSkills,
    workspaceInstructionsInScope,
    isToolDropTarget,
    issueCount,
    issueTitle,
    liveActiveTool,
    liveToolCallCount,
    liveIsThinking,
    liveTokens,
    liveDurationMs,
    liveLoopIteration,
    overlaySession,
  } = data;
  const config = node.config as AgentNodeConfig;
  const linked = Boolean(config.agentId && agent);
  const hasPersistentSession =
    config.sessionMode === "node" || config.sessionMode === "shared";
  const sessionBadgeLabel =
    config.sessionMode === "shared"
      ? `Session: ${config.sessionKey?.trim() || "shared"}`
      : config.sessionMode === "node"
        ? "Session: node-persistent"
        : null;

  const toolSummary = agent
    ? buildAgentToolChips(agent, agentTools, config.activeTools)
    : null;
  const toolsSubtitle = agent
    ? Array.isArray(config.activeTools)
      ? `${toolSummary?.activeCount ?? 0}/${agent.tools.length} tools`
      : `${agent.tools.length} tools`
    : null;
  const visibleChips = toolSummary ? toolSummary.chips.slice(0, MAX_VISIBLE_TOOL_CHIPS) : [];
  const hiddenChips = toolSummary ? toolSummary.chips.slice(MAX_VISIBLE_TOOL_CHIPS) : [];

  const skillSummary =
    agent && (agent.skills?.length ?? 0) > 0
      ? buildAgentSkillChips(agent, agentSkills, config.activeSkills)
      : null;
  const visibleSkillChips = skillSummary ? skillSummary.chips.slice(0, MAX_VISIBLE_SKILL_CHIPS) : [];
  const hiddenSkillChips = skillSummary ? skillSummary.chips.slice(MAX_VISIBLE_SKILL_CHIPS) : [];

  const effectiveMode = config.executionMode ?? agent?.executionMode;
  const isReact =
    Boolean(agent) &&
    effectiveMode !== "single_turn" &&
    ((toolSummary?.activeCount ?? 0) > 0 ||
      (agent?.backend.type === "api" && (skillSummary?.activeCount ?? 0) > 0));
  const hasLiveMetrics =
    liveTokens !== undefined ||
    liveDurationMs !== undefined ||
    (liveLoopIteration !== undefined && liveLoopIteration > 0) ||
    (liveToolCallCount !== undefined && liveToolCallCount > 0);
  const hasLiveTelemetry = Boolean(liveActiveTool || liveIsThinking || hasLiveMetrics);

  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={node}
      issueCount={issueCount}
      issueTitle={issueTitle}
      isToolDropTarget={isToolDropTarget}
      icon={<Bot className="h-4 w-4" />}
      title={agent?.name ?? "Unlinked agent"}
      subtitle={agent ? `${agentBackendLabel(agent.backend)} · ${toolsSubtitle}` : "Not linked to an agent"}
    >
      {(isReact || (hasPersistentSession && sessionBadgeLabel)) && (
        <div
          data-testid={hasPersistentSession && sessionBadgeLabel ? "agent-node-session-badge" : "agent-node-mode-row"}
          className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-zinc-800/80 pt-1.5"
        >
          {isReact && (
            <span
              data-testid="agent-node-react-badge"
              className="rounded border border-indigo-500/35 bg-indigo-950/60 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide text-indigo-300"
            >
              ReAct
            </span>
          )}
          {hasPersistentSession && sessionBadgeLabel && (
            <span
              className="truncate rounded bg-indigo-950/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-300"
              title={sessionBadgeLabel}
            >
              {sessionBadgeLabel}
            </span>
          )}
          {overlaySession && (
            <span
              data-testid="node-overlay-session-badge"
              data-session-singleton={overlaySession.mode === "shared" ? String(Boolean(overlaySession.isSingleton)) : undefined}
              className={cn(
                "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-semibold",
                overlaySession.mode === "shared"
                  ? "border-violet-500/60 bg-violet-950/60 text-violet-200"
                  : "border-indigo-500/50 bg-indigo-950/50 text-indigo-200",
              )}
            >
              {overlaySession.mode === "shared" ? (
                <Link2 className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              ) : (
                <Repeat className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {overlaySession.mode === "shared"
                  ? overlaySession.isSingleton
                    ? `Shared (solo): ${overlaySession.sessionKey}`
                    : `Group: ${overlaySession.sessionKey}`
                  : "Node session"}
              </span>
            </span>
          )}
        </div>
      )}
      {hasLiveTelemetry && (
        <div
          data-testid="agent-live-telemetry"
          className="mt-1.5 space-y-1 border-t border-zinc-800/80 pt-1.5"
        >
          {liveActiveTool && (
            <div
              data-testid="agent-live-active-tool"
              className="flex items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-950/50 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
            >
              <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-amber-400" aria-hidden="true" />
              <span className="truncate">Calling {liveActiveTool}…</span>
            </div>
          )}
          {liveIsThinking && !liveActiveTool && (
            <div
              data-testid="agent-live-thinking"
              className="flex items-center gap-1.5 rounded-md border border-violet-500/35 bg-violet-950/50 px-1.5 py-0.5 text-[10px] font-medium text-violet-200"
            >
              <Sparkles className="h-2.5 w-2.5 shrink-0 animate-pulse text-violet-300" aria-hidden="true" />
              <span>Thinking…</span>
            </div>
          )}
          {hasLiveMetrics && (
            <div className="flex flex-wrap items-center gap-1">
              {liveLoopIteration !== undefined && liveLoopIteration > 0 && (
                <span
                  data-testid="agent-live-loop-iteration"
                  className="inline-flex items-center gap-0.5 rounded border border-sky-500/35 bg-sky-950/50 px-1.5 py-0.5 text-[9px] font-semibold text-sky-200"
                >
                  <Repeat className="h-2.5 w-2.5" aria-hidden="true" />
                  Iter {liveLoopIteration}
                </span>
              )}
              {(liveTokens !== undefined || liveDurationMs !== undefined) && (
                <span
                  data-testid="agent-live-metrics"
                  className="inline-flex items-center rounded border border-zinc-700/80 bg-zinc-900/80 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300"
                >
                  {[
                    liveTokens !== undefined ? formatCompactTokens(liveTokens) : null,
                    liveDurationMs !== undefined ? formatCompactDuration(liveDurationMs) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {liveToolCallCount !== undefined && liveToolCallCount > 0 && (
                <span
                  data-testid="agent-live-tool-count"
                  className="inline-flex items-center gap-0.5 rounded border border-amber-500/30 bg-amber-950/40 px-1.5 py-0.5 text-[9px] font-medium text-amber-200"
                >
                  <Wrench className="h-2.5 w-2.5" aria-hidden="true" />
                  {liveToolCallCount}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {agent?.description && (
        <p className="mt-1.5 line-clamp-2 border-t border-zinc-800/80 pt-1.5 text-[10px] leading-snug text-zinc-500">
          {agent.description}
        </p>
      )}
      {linked && agent && agent.systemPrompt.trim() === "" && (
        <p className="mt-1 text-[10px] text-amber-400/90">No system prompt</p>
      )}
      {agent && agent.tools.length > 0 && toolSummary && (
        <div
          data-testid="agent-node-tools-tray"
          className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-zinc-800/80 pt-1.5"
        >
          {toolSummary.toolsOffForStep && (
            <span
              data-testid="agent-node-tools-off"
              className="inline-flex items-center rounded border border-zinc-700/80 bg-zinc-900/80 px-1.5 py-0.5 text-[9px] font-medium text-zinc-400"
            >
              Tools off for step
            </span>
          )}
          {visibleChips.map((chip) => (
            <span
              key={chip.key}
              title={chip.title}
              data-tool-muted={chip.muted ? "true" : undefined}
              className={cn(
                "inline-flex max-w-[11rem] items-center gap-1 rounded border px-1.5 py-0.5 text-[9px] font-medium leading-tight",
                chip.kind === "mcp"
                  ? "border-violet-500/35 bg-violet-950/60 text-violet-200"
                  : "border-amber-500/30 bg-amber-950/40 text-amber-200",
                chip.muted && "opacity-45 line-through",
              )}
            >
              {chip.kind === "mcp" ? (
                <Plug className="h-2.5 w-2.5 shrink-0 text-violet-300" aria-hidden="true" />
              ) : (
                <Wrench className="h-2.5 w-2.5 shrink-0 text-amber-300" aria-hidden="true" />
              )}
              <span className="truncate">{chip.label}</span>
            </span>
          ))}
          {hiddenChips.length > 0 && (
            <span
              title={hiddenChips.map((c) => c.label).join(", ")}
              className="inline-flex items-center rounded border border-zinc-700/80 bg-zinc-900/80 px-1.5 py-0.5 text-[9px] font-semibold text-zinc-300"
            >
              +{hiddenChips.length}
            </span>
          )}
        </div>
      )}
      {((skillSummary && (agent?.skills?.length ?? 0) > 0) || workspaceInstructionsInScope) && (
        <div
          data-testid="agent-node-skills-tray"
          className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-zinc-800/80 pt-1.5"
        >
          {workspaceInstructionsInScope && (
            <span
              data-testid="agent-node-agents-md-badge"
              title="Workspace AGENTS.md instructions are in scope for this step"
              className="inline-flex items-center rounded border border-sky-500/35 bg-sky-950/50 px-1.5 py-0.5 font-mono text-[9px] font-medium text-sky-200"
            >
              AGENTS.md
            </span>
          )}
          {skillSummary?.skillsOffForStep && (
            <span
              data-testid="agent-node-skills-off"
              className="inline-flex items-center rounded border border-zinc-700/80 bg-zinc-900/80 px-1.5 py-0.5 text-[9px] font-medium text-zinc-400"
            >
              Skills off for step
            </span>
          )}
          {visibleSkillChips.map((chip) => (
            <span
              key={chip.key}
              title={chip.title}
              data-skill-muted={chip.muted ? "true" : undefined}
              className={cn(
                "inline-flex max-w-[10rem] items-center gap-1 rounded border border-emerald-500/30 bg-emerald-950/40 px-1.5 py-0.5 text-[9px] font-medium leading-tight text-emerald-200",
                chip.muted && "opacity-45 line-through",
              )}
            >
              <Sparkles className="h-2.5 w-2.5 shrink-0 text-emerald-300" aria-hidden="true" />
              <span className="truncate">{chip.label}</span>
            </span>
          ))}
          {hiddenSkillChips.length > 0 && (
            <span
              title={hiddenSkillChips.map((c) => c.label).join(", ")}
              data-testid="agent-node-skills-overflow"
              className="inline-flex items-center rounded border border-zinc-700/80 bg-zinc-900/80 px-1.5 py-0.5 text-[9px] font-semibold text-zinc-300"
            >
              +{hiddenSkillChips.length}
            </span>
          )}
        </div>
      )}
      {isToolDropTarget && (
        <div
          data-testid="agent-node-drop-hint"
          className="mt-1.5 rounded-md border border-amber-400/50 bg-amber-500/15 px-2 py-1 text-center text-[10px] font-semibold text-amber-200"
        >
          Drop to attach to agent
        </div>
      )}
    </NodeShell>
  );
}

function ToolNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const { node, tool, issueCount, issueTitle } = data;
  const config = node.config as ToolNodeConfig;
  const mcpServer = tool ? getMcpServerAlias(tool) : null;
  const mcpToolName = tool ? getMcpToolName(tool) : null;
  const categoryLabel =
    tool?.category === "mcp"
      ? mcpServer && mcpToolName
        ? `MCP · ${mcpServer}/${mcpToolName}`
        : mcpServer
          ? `MCP · ${mcpServer}`
          : "mcp"
      : tool?.category ?? "";

  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={node}
      issueCount={issueCount}
      issueTitle={issueTitle}
      icon={<Wrench className="h-4 w-4" />}
      title={tool?.name ?? "Unlinked tool"}
      subtitle={tool ? `${categoryLabel}${tool.enabled ? "" : " · disabled"}` : "Not linked to a tool"}
    >
      <div className="mt-1.5 flex items-center gap-1 border-t border-zinc-800/80 pt-1.5">
        <span
          data-testid="tool-node-deterministic-badge"
          className="rounded border border-amber-500/30 bg-amber-950/50 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300"
        >
          Deterministic · no LLM
        </span>
      </div>
      {tool?.description && (
        <p className="mt-1.5 line-clamp-2 border-t border-zinc-800/80 pt-1.5 text-[10px] leading-snug text-zinc-500">
          {tool.description}
        </p>
      )}
      {!config.toolId && (
        <p className="mt-1 text-[10px] text-amber-400/90">No tool selected</p>
      )}
    </NodeShell>
  );
}

function ApprovalNodeComponent(props: NodeProps) {
  const { node, issueCount, issueTitle } = useNodeData(props);
  const config = node.config as ApprovalNodeConfig;
  return (
    <NodeShell
      {...useNodeData(props)}
      selected={Boolean(props.selected)}
      node={node}
      issueCount={issueCount}
      issueTitle={issueTitle}
      icon={<ShieldCheck className="h-4 w-4" />}
      title="Human Approval"
      subtitle={config.message || "No message configured"}
      showSource={false}
    >
      <div className="mt-1.5 flex items-center gap-1.5 border-t border-zinc-800/80 pt-1.5">
        <span className="rounded bg-cyan-950/50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
          {config.approvalType === "timeout" ? `Timeout ${config.timeoutSeconds}s` : "Manual"}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-end justify-center gap-2 border-t border-zinc-800/80 pt-3">
        {APPROVAL_HANDLE_AFFORDANCES.map((outcome) => (
          <div key={outcome.handleId} className="relative flex min-w-[4.25rem] flex-col items-center pb-2.5">
            <span
              className={cn(
                "mb-1 truncate rounded px-1.5 py-0.5 text-[10px] font-semibold",
                outcome.handleId === "approved" && "bg-emerald-950/60 text-emerald-300",
                outcome.handleId === "rejected" && "bg-red-950/60 text-red-300",
                outcome.handleId === "needs_clarification" && "bg-amber-950/60 text-amber-300",
              )}
              title={outcome.accessibleName}
            >
              {outcome.accessibleName}
            </span>
            <Handle
              type="source"
              position={Position.Bottom}
              id={outcome.handleId}
              aria-label={outcome.accessibleName}
              title={outcome.accessibleName}
              className={cn(HANDLE_CLASS, outcome.colorClass)}
              style={{ position: "absolute", bottom: 0, left: "50%", transform: "translateX(-50%)" }}
            />
          </div>
        ))}
      </div>
    </NodeShell>
  );
}

function MemoryNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const { node, issueCount, issueTitle, overlayMemory } = data;
  const config = node.config as MemoryNodeConfig;
  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={node}
      issueCount={issueCount}
      issueTitle={issueTitle}
      icon={<Database className="h-4 w-4" />}
      title={config.key || "Memory"}
      subtitle={`${config.memoryType.replace("_", " ")} · ${config.mode.replace("_", " ")}`}
    >
      {overlayMemory && (
        <div
          data-testid="node-overlay-memory-badge"
          className="mt-1.5 flex items-center justify-between gap-1.5 border-t border-zinc-800/80 pt-1.5 text-[10px]"
        >
          <span className="inline-flex min-w-0 items-center gap-1 rounded border border-amber-500/50 bg-amber-950/50 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-200">
            <Database className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {overlayMemory.memoryType}:{overlayMemory.key}
            </span>
          </span>
          {overlayMemory.coupledCount > 0 && (
            <span className="shrink-0 text-[9px] text-amber-300">
              {overlayMemory.coupledCount} peer{overlayMemory.coupledCount === 1 ? "" : "s"}
            </span>
          )}
        </div>
      )}
    </NodeShell>
  );
}

function ConditionNodeComponent(props: NodeProps) {
  const { node, issueCount, issueTitle } = useNodeData(props);
  const liveData = useNodeData(props);
  const config = node.config as ConditionNodeConfig;
  const branches = config.branches;
  return (
    <div
      data-live-status={liveData.waitingApproval ? "waiting_human" : liveData.liveStatus}
      data-overlay-dimmed={liveData.overlayDimmed ? "true" : undefined}
      title={issueTitle || undefined}
      data-issue-code={issueTitle?.includes("LINEAR_PIPELINE_CYCLE_FORBIDDEN") ? "LINEAR_PIPELINE_CYCLE_FORBIDDEN" : undefined}
      className={cn(
        "min-w-56 max-w-sm rounded-xl border bg-zinc-950/95 px-3 py-2.5 shadow-xl backdrop-blur-md transition-all",
        props.selected
          ? cn(NODE_TYPE_META.condition.borderSelected, "shadow-indigo-500/10")
          : NODE_TYPE_META.condition.border,
        issueCount > 0 && "border-red-500/70 ring-1 ring-red-500/40",
        liveData.overlayDimmed && "opacity-40",
        liveData.liveStatus && liveClasses[liveData.waitingApproval ? "waiting_human" : liveData.liveStatus],
        liveData.isReplayActive && "ring-2 ring-sky-300 border-sky-300"
      )}
      data-replay-active={liveData.isReplayActive ? "true" : undefined}
    >
      <Handle type="target" position={Position.Top} id="in" className={HANDLE_CLASS} />
      <div className="flex items-center gap-2">
        <div
          className={cn(
            "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md",
            NODE_TYPE_META.condition.iconBg,
            NODE_TYPE_META.condition.iconText
          )}
        >
          <GitBranch className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold text-zinc-100 leading-tight">Condition / Router</div>
          <div className="text-[10px] text-zinc-400">
            {branches.length} branch{branches.length === 1 ? "" : "es"}
          </div>
        </div>
        {issueCount > 0 && <CircleAlert className="h-3.5 w-3.5 flex-shrink-0 text-red-400" />}
      </div>

      <LiveStatusBadge {...liveData} />
      {/* One labeled chip per branch with its own non-overlapping handle */}
      <div className="mt-2 flex flex-wrap items-end justify-center gap-2 border-t border-zinc-800/80 pt-3">
        {branches.map((branch, index) => {
          const label = branch.label || branch.key || "?";
          const handleId = branch.key || `branch-${index}`;
          return (
            <div key={handleId} className="relative flex min-w-[3.75rem] max-w-[6.5rem] flex-col items-center pb-2.5">
              <span
                className="mb-1 truncate rounded bg-orange-950/50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-300"
                title={`branch: ${branch.key || label}`}
              >
                {label}
              </span>
              <Handle
                type="source"
                position={Position.Bottom}
                id={handleId}
                aria-label={`Branch ${label}`}
                title={`Branch ${label}`}
                className={HANDLE_CLASS}
                style={{ position: "absolute", bottom: 0, left: "50%", transform: "translateX(-50%)" }}
              />
            </div>
          );
        })}
        {branches.length === 0 && (
          <span className="text-[10px] text-zinc-500">No branches defined</span>
        )}
      </div>
    </div>
  );
}

function InputNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const config = data.node.config as { inputKey?: string; acceptedFormats?: "text" | "json" | "both" };
  const formatLabel =
    config.acceptedFormats === "text"
      ? "Text"
      : config.acceptedFormats === "json"
        ? "JSON"
        : "Text & JSON";
  const keyLabel = config.inputKey?.trim() || "input";
  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      icon={<LogIn className="h-4 w-4" />}
      title="Input"
      subtitle={`${keyLabel} · ${formatLabel}`}
      showTarget={false}
    />
  );
}

function OutputNodeComponent(props: NodeProps) {
  const { node, issueCount, issueTitle } = useNodeData(props);
  return (
    <NodeShell
      {...useNodeData(props)}
      selected={Boolean(props.selected)}
      node={node}
      issueCount={issueCount}
      issueTitle={issueTitle}
      icon={<LogOut className="h-4 w-4" />}
      title="Output"
      subtitle="Workflow exit point"
      showSource={false}
    />
  );
}

function ParallelSplitNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const summary = data.liveParallelSummary;
  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={data.node}
      issueCount={data.issueCount}
      issueTitle={data.issueTitle}
      icon={<GitFork className="h-4 w-4" />}
      title={NODE_TYPE_META.parallel_split.label}
      subtitle={NODE_TYPE_META.parallel_split.description}
    >
      {summary && summary.total > 0 && (
        <div
          data-testid="parallel-live-summary"
          className="mt-1.5 flex items-center justify-between gap-1.5 border-t border-zinc-800/80 pt-1.5 text-[10px]"
        >
          <span className="font-medium text-sky-300">
            Branches {summary.completed}/{summary.total}
          </span>
          {summary.failed > 0 && (
            <span className="rounded bg-rose-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-rose-300">
              {summary.failed} failed
            </span>
          )}
        </div>
      )}
    </NodeShell>
  );
}

function ParallelJoinNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const policy = (data.node.config as { joinPolicy?: string }).joinPolicy ?? "all_success";
  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={data.node}
      issueCount={data.issueCount}
      issueTitle={data.issueTitle}
      icon={<GitMerge className="h-4 w-4" />}
      title={NODE_TYPE_META.parallel_join.label}
      subtitle={`Join: ${policy}`}
    />
  );
}

function SubgraphNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const workflowId = (data.node.config as { workflowId?: string }).workflowId?.trim() || "unset";
  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={data.node}
      issueCount={data.issueCount}
      issueTitle={data.issueTitle}
      icon={<Boxes className="h-4 w-4" />}
      title={NODE_TYPE_META.subgraph.label}
      subtitle={workflowId}
    >
      {data.liveSubgraphDepth !== undefined && (
        <div
          data-testid="subgraph-live-depth"
          className="mt-1.5 flex items-center gap-1 border-t border-zinc-800/80 pt-1.5"
        >
          <span className="rounded border border-indigo-500/35 bg-indigo-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-indigo-300">
            Depth {data.liveSubgraphDepth}
          </span>
        </div>
      )}
    </NodeShell>
  );
}

function DynamicFanoutNodeComponent(props: NodeProps) {
  const data = useNodeData(props);
  const cfg = data.node.config as {
    label?: string;
    targetAgentId?: string;
    workflowId?: string;
    itemsField?: string;
    maxConcurrency?: number;
  };
  const title = cfg.label?.trim() || NODE_TYPE_META.dynamic_fanout.label;
  const target = cfg.targetAgentId?.trim() || cfg.workflowId?.trim() || "unset";
  const field = cfg.itemsField?.trim() ? ` · ${cfg.itemsField.trim()}` : "";
  const concurrency = cfg.maxConcurrency ?? 4;
  const fanout = data.liveFanoutSummary;
  const pct = fanout && fanout.total > 0 ? Math.min(100, Math.round(((fanout.completed + fanout.failed) / fanout.total) * 100)) : 0;
  return (
    <NodeShell
      {...data}
      selected={Boolean(props.selected)}
      node={data.node}
      issueCount={data.issueCount}
      issueTitle={data.issueTitle}
      icon={<GitFork className="h-4 w-4" />}
      title={title}
      subtitle={`${target}${field} (×${concurrency})`}
    >
      {fanout && (
        <div
          data-testid="fanout-live-summary"
          className="mt-1.5 space-y-1 border-t border-zinc-800/80 pt-1.5 text-[10px]"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="font-medium text-sky-300">
              {fanout.completed}/{fanout.total} items
            </span>
            {fanout.failed > 0 && (
              <span className="rounded bg-rose-950/60 px-1.5 py-0.5 text-[9px] font-semibold text-rose-300">
                {fanout.failed} failed
              </span>
            )}
          </div>
          {fanout.total > 0 && (
            <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className={cn("h-full transition-all", fanout.failed > 0 ? "bg-amber-400" : "bg-emerald-400")}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </div>
      )}
    </NodeShell>
  );
}

/** React Flow node-type registry — add new node types here. */
export const workflowNodeTypes: NodeTypes = {
  agent: AgentNodeComponent,
  tool: ToolNodeComponent,
  approval: ApprovalNodeComponent,
  memory: MemoryNodeComponent,
  condition: ConditionNodeComponent,
  input: InputNodeComponent,
  output: OutputNodeComponent,
  parallel_split: ParallelSplitNodeComponent,
  parallel_join: ParallelJoinNodeComponent,
  subgraph: SubgraphNodeComponent,
  dynamic_fanout: DynamicFanoutNodeComponent,
};
