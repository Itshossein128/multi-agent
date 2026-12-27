"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ReactFlowProvider } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useWorkflowStore } from "@/store/useWorkflowStore";
import { EditorToolbar } from "@/components/workflow/EditorToolbar";
import { NodePalette } from "@/components/workflow/NodePalette";
import { FlowCanvas } from "@/components/workflow/FlowCanvas";
import { PropertiesPanel } from "@/components/workflow/PropertiesPanel";
import { StatusBar } from "@/components/workflow/StatusBar";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { TriangleAlert } from "lucide-react";
import { useLiveCanvasSession } from "./live/useLiveCanvasSession";
import { isDesignMutationAllowed } from "./live/liveCanvas.types";
import { LiveApprovalBanner } from "./live/LiveApprovalBanner";
import { LiveRunTray } from "./live/LiveRunTray";
import { NodeExecutionInspector } from "./live/NodeExecutionInspector";
import { WorkflowSwitcher } from "./WorkflowSwitcher";
import { InlineAgentDrawer } from "./InlineAgentDrawer";
import { useOptionalOrg } from "@/components/organization/OrgProvider";
import { cn } from "@/lib/utils";
import { useRunStore } from "@/store/useRunStore";
import { useRunReplayController } from "./live/useRunReplayController";
import { TimeTravelScrubber } from "./live/TimeTravelScrubber";
import { StepPlaygroundDrawer } from "./playground/StepPlaygroundDrawer";
import { ForkFromCheckpointDialog } from "./live/ForkFromCheckpointDialog";
import { ForkLineageBadge } from "@/components/runs/ForkLineageBadge";
import { runService } from "@/services/runService";
import type { RunCheckpointEntry, RunCheckpointsResponse } from "@multi-agent/types";

export const STUDIO_TEST_STEP_EVENT = "studio:test-step";

type MobileEditorPanel = "canvas" | "palette" | "properties";

const MOBILE_PANELS: Array<{ id: MobileEditorPanel; label: string }> = [
  { id: "canvas", label: "Canvas" },
  { id: "palette", label: "Nodes" },
  { id: "properties", label: "Properties" },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function LoadingState() {
  return (
    <div className="flex flex-1 items-center justify-center bg-zinc-950 text-zinc-400">
      <span className="flex items-center gap-2 text-sm">
        <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />
        Loading workflow…
      </span>
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-1 items-center justify-center bg-zinc-950 p-4">
      <Card className="w-full max-w-md border-zinc-800 bg-zinc-900/40">
        <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
          <TriangleAlert className="h-8 w-8 text-amber-400" />
          <p className="text-sm font-medium text-zinc-200">Could not load the workflow</p>
          <p className="text-xs text-zinc-500">{message}</p>
          <Button size="sm" onClick={onRetry} className="cursor-pointer">
            Retry
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export function WorkflowEditor() {
  return <Suspense fallback={<LoadingState />}><WorkflowEditorContent /></Suspense>;
}

function WorkflowEditorContent() {
  const searchParams = useSearchParams();
  const session = useLiveCanvasSession();
  const live = !isDesignMutationAllowed(session.mode);
  const { attachExistingRun, exitLive, liveDefinition, selectInspectNode } = session;
  const closeInspector = useCallback(() => selectInspectNode(null), [selectInspectNode]);
  const requestedRunId = searchParams.get("runId");
  const requestedWorkflowId = searchParams.get("workflowId") ?? undefined;
  const requestedNodeId = searchParams.get("focusNode");
  const [focusError, setFocusError] = useState<string | null>(null);
  const [mobilePanel, setMobilePanel] = useState<MobileEditorPanel>("canvas");
  const focused = useRef(false);
  const definition = useWorkflowStore((s) => s.definition);
  const flowHelpers = useWorkflowStore((s) => s.flowHelpers);
  const loadState = useWorkflowStore((s) => s.loadState);
  const loadError = useWorkflowStore((s) => s.loadError);
  const saveError = useWorkflowStore((s) => s.saveError);
  const loadWorkflow = useWorkflowStore((s) => s.loadWorkflow);
  const saveWorkflow = useWorkflowStore((s) => s.saveWorkflow);
  const undo = useWorkflowStore((s) => s.undo);
  const redo = useWorkflowStore((s) => s.redo);
  const clearSelection = useWorkflowStore((s) => s.clearSelection);
  const hydrateDataflowOverlay = useWorkflowStore((s) => s.hydrateDataflowOverlay);
  const toggleDataflowOverlay = useWorkflowStore((s) => s.toggleDataflowOverlay);
  const isDirty = useWorkflowStore((s) => s.isDirty);
  const agents = useWorkflowStore((s) => s.agents);
  const tools = useWorkflowStore((s) => s.tools);
  const skills = useWorkflowStore((s) => s.skills);
  const upsertAgentRecord = useWorkflowStore((s) => s.upsertAgentRecord);
  const cloneAgentForNode = useWorkflowStore((s) => s.cloneAgentForNode);
  const bindNewAgentToNode = useWorkflowStore((s) => s.bindNewAgentToNode);
  const orgRole = useOptionalOrg()?.org.role;
  const isViewer = orgRole === "viewer";
  const [inlineAgentDrawer, setInlineAgentDrawer] = useState<{
    mode: "edit" | "create";
    agentId: string | null;
    nodeId?: string;
  } | null>(null);
  const run = useRunStore((s) => s.run);
  const events = useRunStore((s) => s.events);
  const approvals = useRunStore((s) => s.approvals);
  const replay = useRunReplayController({ events, run, approvals });
  const [playgroundNodeId, setPlaygroundNodeId] = useState<string | null>(null);
  const [checkpoints, setCheckpoints] = useState<RunCheckpointsResponse | null>(null);
  const [forkTarget, setForkTarget] = useState<{ nodeId: string; attempt: number; checkpoint?: RunCheckpointEntry } | null>(null);
  const playgroundNode = useMemo(
    () => (playgroundNodeId ? (liveDefinition ?? definition).nodes.find((node) => node.id === playgroundNodeId) : undefined),
    [playgroundNodeId, liveDefinition, definition],
  );
  const forkNode = useMemo(
    () => (forkTarget ? (liveDefinition ?? definition).nodes.find((node) => node.id === forkTarget.nodeId) : undefined),
    [forkTarget, liveDefinition, definition],
  );

  useEffect(() => {
    hydrateDataflowOverlay();
  }, [hydrateDataflowOverlay]);

  useEffect(() => {
    const handler = (event: Event) => {
      const nodeId = (event as CustomEvent<{ nodeId?: string }>).detail?.nodeId;
      if (typeof nodeId === "string") setPlaygroundNodeId(nodeId);
    };
    window.addEventListener(STUDIO_TEST_STEP_EVENT, handler);
    return () => window.removeEventListener(STUDIO_TEST_STEP_EVENT, handler);
  }, []);

  useEffect(() => {
    if (!live || !session.attachedRunId) {
      setCheckpoints(null);
      return;
    }
    void Promise.resolve(runService.getRunCheckpoints?.(session.attachedRunId)).then((value) => { if (value) setCheckpoints(value); }).catch(() => setCheckpoints(null));
  }, [live, session.attachedRunId, run?.status]);

  useEffect(() => {
    setInlineAgentDrawer(null);
  }, [requestedWorkflowId]);

  // Initial load
  useEffect(() => {
    focused.current = false;
    const draft = useWorkflowStore.getState();
    if (draft.loadState === "ready" && (requestedRunId || draft.definition.id === requestedWorkflowId)) return;
    void loadWorkflow(requestedWorkflowId);
  }, [loadWorkflow, requestedWorkflowId, requestedRunId]);

  useEffect(() => {
    if (requestedRunId) void attachExistingRun(requestedRunId, requestedWorkflowId);
    else exitLive();
  }, [requestedRunId, requestedWorkflowId, attachExistingRun, exitLive]);

  useEffect(() => {
    if ((!live && loadState !== "ready") || (live && !liveDefinition) || !flowHelpers || focused.current) return;
    const nodeId = requestedNodeId;
    if (!nodeId) return;
    // Wait for the canvas layout before centering and reporting navigation results.
    const frame = requestAnimationFrame(() => {
      focused.current = true;
      const workflowId = requestedWorkflowId;
      if (workflowId && workflowId !== (live ? liveDefinition ?? definition : definition).id) { setFocusError("The requested workflow is not available in this browser’s saved workspace."); return; }
      const node = (live ? liveDefinition ?? definition : definition).nodes.find((item) => item.id === nodeId);
      if (!node) { setFocusError("The requested node no longer exists in this workflow."); return; }
      if (live) selectInspectNode(node.id);
      else useWorkflowStore.getState().selectNodeOnly(node.id);
      flowHelpers.setCenter(node.position.x + 112, node.position.y + 40, 1.1);
    });
    return () => cancelAnimationFrame(frame);
  }, [loadState, flowHelpers, definition, requestedNodeId, requestedWorkflowId, live, liveDefinition, selectInspectNode]);

  // Global keyboard shortcuts (Shift+D overlay toggle in all modes; Ctrl/Cmd+S/Z/Y in Design mode)
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;
      if (event.shiftKey && !mod && !event.altKey && event.key.toLowerCase() === "d") {
        event.preventDefault();
        toggleDataflowOverlay();
        return;
      }
      if (live) return;
      if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveWorkflow();
        return;
      }
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === "Escape") {
        clearSelection();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [live, saveWorkflow, undo, redo, clearSelection, toggleDataflowOverlay]);

  return (
    <ReactFlowProvider>
      <div className="flex min-h-0 flex-1 flex-col">
        {!live && <WorkflowSwitcher />}
        <EditorToolbar session={session} />
        {live && session.attachedRunId && (
          <div className="space-y-2 border-b border-zinc-800 px-3 py-2">
            {run && <ForkLineageBadge run={run} />}
            <TimeTravelScrubber
              controller={replay}
              runActive={Boolean(run && ["queued", "running", "waiting_for_human"].includes(run.status))}
            />
          </div>
        )}
        {session.error && <p role="alert" className="bg-red-950 p-3 text-sm text-red-200">{session.error}</p>}
        {saveError && <p role="alert" className="bg-red-950 p-3 text-sm text-red-200">{saveError}</p>}
        {focusError && <p role="status" className="bg-amber-950 p-3 text-sm text-amber-200">{focusError}</p>}

        {!live && loadState === "loading" && <LoadingState />}
        {!live && loadState === "error" && (
          <ErrorState message={loadError ?? "Unknown error"} onRetry={() => void loadWorkflow(requestedWorkflowId)} />
        )}

        {(live || loadState === "ready") && (
          <>
            {!live && (
              <div
                role="tablist"
                aria-label="Workflow editor panels"
                className="flex items-center gap-1 border-b border-zinc-800/80 bg-zinc-950 px-3 py-1.5 lg:hidden"
              >
                <div className="flex w-full items-center gap-1 rounded-lg border border-zinc-800/80 bg-zinc-900/60 p-0.5">
                  {MOBILE_PANELS.map((panel) => {
                    const selected = mobilePanel === panel.id;
                    return (
                      <button
                        key={panel.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setMobilePanel(panel.id)}
                        className={cn(
                          "min-h-8 flex-1 rounded-md px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer",
                          selected
                            ? "bg-indigo-600 text-white shadow-sm"
                            : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100",
                        )}
                      >
                        {panel.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
              {!live && (
                <NodePalette
                  className={mobilePanel === "palette" ? "flex flex-1 lg:flex-initial" : "hidden lg:flex"}
                  canWrite={!isViewer}
                  onCreateAgentInline={() => setInlineAgentDrawer({ mode: "create", agentId: null })}
                />
              )}
              <div
                className={cn(
                  "relative min-h-[55dvh] min-w-0 flex-1 lg:min-h-0",
                  !live && mobilePanel !== "canvas" ? "hidden lg:block" : "block",
                )}
              >
                <FlowCanvas
                  live={live}
                  liveDefinition={liveDefinition}
                  liveRegistry={session.liveRegistry}
                  selectedInspectNodeId={session.selectedInspectNodeId}
                  onInspectNode={selectInspectNode}
                  replayProjection={live ? replay.projection : null}
                  activeReplayNodeId={live ? replay.activeNodeId : null}
                  activeReplayEdgeId={live ? replay.activeEdgeId : null}
                />
                {live && session.attachedRunId && <LiveApprovalBanner key={session.attachedRunId} runId={session.attachedRunId} onInspectNode={selectInspectNode} onAttachRun={session.enterLive} />}
                {live && session.selectedInspectNodeId && (
                  <NodeExecutionInspector
                    nodeId={session.selectedInspectNodeId}
                    node={(liveDefinition ?? definition).nodes.find(node => node.id === session.selectedInspectNodeId)}
                    onClose={closeInspector}
                    eventsOverride={replay.prefixEvents}
                    isHistorical={replay.isHistorical}
                    onJumpToSequence={replay.jumpToSequence}
                    checkpoints={checkpoints?.checkpoints}
                    forkEligible={Boolean(checkpoints?.forkEligible)}
                    onOpenFork={(nodeId, attempt, checkpoint) => setForkTarget({ nodeId, attempt, checkpoint })}
                    onRestartFromStart={() => {
                      if (session.attachedRunId) {
                        void runService.retryRun(session.attachedRunId, "restart").then((created) => session.enterLive(created.runId));
                      }
                    }}
                    onTestThisStep={(nodeId) => setPlaygroundNodeId(nodeId)}
                  />
                )}
                {playgroundNode && (
                  <StepPlaygroundDrawer
                    open={Boolean(playgroundNode)}
                    workflowId={(liveDefinition ?? definition).id}
                    node={playgroundNode}
                    isWorkflowDirty={isDirty && (!live || liveDefinition?.id === definition.id)}
                    onSaveWorkflow={saveWorkflow}
                    onClose={() => setPlaygroundNodeId(null)}
                  />
                )}
                {run && forkNode && forkTarget && (
                  <ForkFromCheckpointDialog
                    open
                    run={run}
                    node={forkNode}
                    attempt={forkTarget.attempt}
                    checkpoint={forkTarget.checkpoint}
                    onClose={() => setForkTarget(null)}
                    onForked={(response) => {
                      setForkTarget(null);
                      void session.enterLive(response.runId);
                    }}
                    onRestartFromStart={() => {
                      setForkTarget(null);
                      if (session.attachedRunId) {
                        void runService.retryRun(session.attachedRunId, "restart").then((created) => session.enterLive(created.runId));
                      }
                    }}
                    onTestThisStep={(nodeId) => {
                      setForkTarget(null);
                      setPlaygroundNodeId(nodeId);
                    }}
                  />
                )}
              </div>
              {!live && (
                <PropertiesPanel
                  className={mobilePanel === "properties" ? "flex flex-1 lg:flex-initial" : "hidden lg:flex"}
                  onEditAgentInline={(agentId, nodeId) => setInlineAgentDrawer({ mode: "edit", agentId, nodeId })}
                  onCreateAgentInline={(nodeId) => setInlineAgentDrawer({ mode: "create", agentId: null, nodeId })}
                />
              )}
              {!live && inlineAgentDrawer && (
                <InlineAgentDrawer
                  open
                  mode={inlineAgentDrawer.mode}
                  agentId={inlineAgentDrawer.agentId}
                  nodeId={inlineAgentDrawer.nodeId}
                  agents={agents}
                  tools={tools}
                  skills={skills}
                  currentWorkflow={definition}
                  readOnly={isViewer}
                  onClose={() => setInlineAgentDrawer(null)}
                  onSaved={(saved, context) => {
                    const current = useWorkflowStore.getState();
                    if (current.loadState !== "ready" || current.definition.id !== definition.id) return;
                    if (context.mode === "create" && context.nodeId) {
                      bindNewAgentToNode(saved, context.nodeId);
                    } else {
                      upsertAgentRecord(saved);
                    }
                    setInlineAgentDrawer((prev) =>
                      prev ? { mode: "edit", agentId: saved.id, nodeId: context.nodeId } : null,
                    );
                  }}
                  cloneAgentAction={cloneAgentForNode}
                  onClonedForStep={(cloned, nodeId) => {
                    const current = useWorkflowStore.getState();
                    if (current.loadState !== "ready" || current.definition.id !== definition.id) return;
                    setInlineAgentDrawer({ mode: "edit", agentId: cloned.id, nodeId });
                  }}
                />
              )}
            </div>
            {live && session.attachedRunId ? <LiveRunTray runId={session.attachedRunId} definition={liveDefinition} onRetarget={session.enterLive} onJumpToEvent={replay.jumpToEvent} /> : <StatusBar />}
          </>
        )}
      </div>
    </ReactFlowProvider>
  );
}
