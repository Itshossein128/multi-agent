import type { ApprovalRequest, RunEvent } from "@multi-agent/types";
import { ApprovalManager } from "../apps/server/src/runtime/approvalManager";
import type { ApprovalManagerDependencies } from "../apps/server/src/runtime/approvalManager";
import type { RunStoreContract } from "../apps/server/src/runtime/store/contracts";
import { runtimeGuardrailsFromEnvironment } from "../apps/server/src/runtime/guardrails";

// ── Lightweight mock helpers ─────────────────────────────────────────────

interface MockStoreState {
  runStatus: string;
  approvalMap: Map<string, Map<string, ApprovalRequest>>;
  eventLog: RunEvent[];
  timers: Map<string, Map<string, NodeJS.Timeout>>;
}

function createMockStore(): RunStoreContract & { state: MockStoreState } {
  const state: MockStoreState = {
    runStatus: "running",
    approvalMap: new Map(),
    eventLog: [],
    timers: new Map(),
  };

  const store: RunStoreContract & { state: MockStoreState } = {
    state,

    create: jest.fn(),
    getMemoryOwner: jest.fn(),
    list: jest.fn().mockReturnValue([]),
    subscribe: jest.fn().mockReturnValue(() => {}),
    cancel: jest.fn(),

    get(runId: string) {
      return {
        run: { id: runId, status: state.runStatus } as never,
        events: state.eventLog.filter((e) => e.runId === runId),
        listeners: new Set(),
        abort: new AbortController(),
        approvals: Array.from(state.approvalMap.get(runId)?.values() ?? []),
        approvalTimers: new Map(),
      } as never;
    },

    append(_runId: string, event: RunEvent) {
      state.eventLog.push(event);
      return event;
    },

    events(_runId: string, _after?: number) {
      return state.eventLog;
    },

    update(_runId: string, patch: Record<string, unknown>) {
      if (patch.status) state.runStatus = patch.status as string;
      return { id: _runId, status: state.runStatus } as never;
    },

    addApproval(runId: string, approval: ApprovalRequest, _timeoutSeconds?: number) {
      if (!state.approvalMap.has(runId)) state.approvalMap.set(runId, new Map());
      state.approvalMap.get(runId)!.set(approval.id, approval);
    },

    getApproval(runId: string, approvalId: string) {
      return state.approvalMap.get(runId)?.get(approvalId);
    },

    listApprovals(runId: string) {
      return Array.from(state.approvalMap.get(runId)?.values() ?? []);
    },

    updateApproval(runId: string, approvalId: string, patch: Partial<ApprovalRequest>) {
      const existing = state.approvalMap.get(runId)?.get(approvalId);
      if (!existing) return undefined;
      const updated = { ...existing, ...patch };
      state.approvalMap.get(runId)!.set(approvalId, updated);
      return updated;
    },

    setApprovalTimer(runId: string, approvalId: string, timer: NodeJS.Timeout) {
      if (!state.timers.has(runId)) state.timers.set(runId, new Map());
      state.timers.get(runId)!.set(approvalId, timer);
    },

    clearApprovalTimer(runId: string, approvalId: string) {
      const timer = state.timers.get(runId)?.get(approvalId);
      if (timer) clearTimeout(timer);
      state.timers.get(runId)?.delete(approvalId);
    },

    signal(_runId: string) {
      return new AbortController().signal;
    },
  };

  return store;
}

/** Minimal async-iterable stub for agentRuntime.execute */
async function* agentExecuteStub() {
  yield { type: "agent.completed", payload: { content: "ok" } } as never;
}

function createMockDeps(store: RunStoreContract): ApprovalManagerDependencies {
  return {
    store,
    checkpointers: new Map(),
    pausedContext: new Map(),
    branchControllers: new Map(),
    agentRuntime: { execute: agentExecuteStub },
    guardrails: runtimeGuardrailsFromEnvironment(),
    credentialPrincipalForRun: () => undefined,
    appendAgentEvent: () => {},
    runGraph: async () => {},
    signal: () => new AbortController().signal,
    fail: () => {},
  };
}

// ── Tests ────────────────────────────────────────────────────────────────

describe("ApprovalManager", () => {
  test.each([true, false])("an early review waits for a successful sibling checkpoint (ready=%s)", async ready => {
    const store = createMockStore();
    const deps = createMockDeps(store);
    deps.fail = jest.fn();
    deps.assertRunAccess = jest.fn(async () => { throw new Error("access check reached"); });
    const manager = new ApprovalManager(deps);
    const finish = manager.beginParallelReview("r");
    manager.handleApprovalRequested("r", {
      id: "review", value: { nodeId: "gate", message: "Review", approvalType: "manual", timeoutSeconds: 0 },
    });
    manager.resolveApproval("r", "review", { decision: "rejected", response: "fix search" });
    expect(deps.fail).not.toHaveBeenCalled();
    expect(deps.assertRunAccess).not.toHaveBeenCalled();
    deps.pausedContext.set("r", { workflow: {} as never, agents: [] });
    deps.checkpointers.set("r", {} as never);
    finish(ready);
    await Promise.resolve();
    expect(deps.assertRunAccess).toHaveBeenCalledTimes(ready ? 1 : 0);
    await Promise.resolve();
    expect(deps.fail).toHaveBeenCalledTimes(ready ? 1 : 0);
    if (ready) expect(deps.fail).toHaveBeenCalledWith("r", expect.objectContaining({ message: "access check reached" }));
  });

  describe("handleApprovalRequested", () => {
    test("creates approval record and updates run status", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: {
          nodeId: "node-approval",
          message: "Ship it?",
          approvalType: "manual",
          timeoutSeconds: 300,
        },
      });

      const approval = store.getApproval("run-1", "approval-1");
      expect(approval).toBeDefined();
      expect(approval!.status).toBe("requested");
      expect(approval!.message).toBe("Ship it?");
      expect(approval!.nodeId).toBe("node-approval");
      expect(store.state.runStatus).toBe("waiting_for_human");
    });

    test("appends run.paused and human_approval.requested events", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: {
          nodeId: "node-1",
          message: "Continue?",
          approvalType: "manual",
          timeoutSeconds: 300,
        },
      });

      const eventTypes = store.state.eventLog.map((e) => e.type);
      expect(eventTypes).toContain("run.paused");
      expect(eventTypes).toContain("human_approval.requested");
    });

    test("sets timeout timer for timeout-type approvals", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: {
          nodeId: "node-1",
          message: "Auto-approve?",
          approvalType: "timeout",
          timeoutSeconds: 0.01,
        },
      });

      expect(store.state.timers.get("run-1")?.has("approval-1")).toBe(true);
    });

    test("does not set timer for manual approvals", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: {
          nodeId: "node-1",
          message: "Manual?",
          approvalType: "manual",
          timeoutSeconds: 300,
        },
      });

      // No timer entry should exist for this run at all
      expect(store.state.timers.get("run-1")).toBeUndefined();
    });
  });

  describe("resolveApproval", () => {
    test("resolves an approval and updates status to approved", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "manual", timeoutSeconds: 300 },
      });

      manager.resolveApproval("run-1", "approval-1", { decision: "approved" });

      const approval = store.getApproval("run-1", "approval-1");
      expect(approval!.status).toBe("approved");
      expect(approval!.resolvedAt).toBeDefined();
      expect(store.state.runStatus).toBe("running");
    });

    test("appends resolved, approved, and resumed events", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "manual", timeoutSeconds: 300 },
      });

      manager.resolveApproval("run-1", "approval-1", { decision: "approved" });

      const eventTypes = store.state.eventLog.map((e) => e.type);
      expect(eventTypes).toContain("human_approval.approved");
      expect(eventTypes).toContain("human_approval.resolved");
      expect(eventTypes).toContain("run.resumed");
    });

    test("handles rejection", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "manual", timeoutSeconds: 300 },
      });

      manager.resolveApproval("run-1", "approval-1", { decision: "rejected" });

      const approval = store.getApproval("run-1", "approval-1");
      expect(approval!.status).toBe("rejected");
      const eventTypes = store.state.eventLog.map((e) => e.type);
      expect(eventTypes).toContain("human_approval.rejected");
    });

    test("throws when approval not found", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      expect(() => manager.resolveApproval("run-1", "missing", { decision: "approved" })).toThrow(/not found/);
    });

    test("throws when approval already resolved", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "manual", timeoutSeconds: 300 },
      });

      manager.resolveApproval("run-1", "approval-1", { decision: "approved" });
      expect(() => manager.resolveApproval("run-1", "approval-1", { decision: "approved" })).toThrow(/already been resolved/);
    });

    test("clears the approval timer on resolve", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "timeout", timeoutSeconds: 300 },
      });

      expect(store.state.timers.get("run-1")?.has("approval-1")).toBe(true);
      manager.resolveApproval("run-1", "approval-1", { decision: "approved" });
      expect(store.state.timers.get("run-1")?.has("approval-1")).toBe(false);
    });

    test.each(["completed", "failed", "cancelled"] as const)("throws when run is already %s", (terminalStatus) => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "manual", timeoutSeconds: 0 },
      });
      store.state.runStatus = terminalStatus;

      expect(() => manager.resolveApproval("run-1", "approval-1", { decision: "rejected", response: "fix" })).toThrow(
        /finished run/i,
      );
      expect(store.getApproval("run-1", "approval-1")?.status).toBe("requested");
    });
  });

  describe("rearmApprovalTimers", () => {
    test("re-arms pending approvals with remaining timeout", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "timeout", timeoutSeconds: 10 },
      });

      // Simulate timer cleared (e.g., after restart)
      store.clearApprovalTimer("run-1", "approval-1");
      expect(store.state.timers.get("run-1")?.has("approval-1")).toBe(false);

      manager.rearmApprovalTimers("run-1");
      expect(store.state.timers.get("run-1")?.has("approval-1")).toBe(true);
      store.clearApprovalTimer("run-1", "approval-1");
    });

    test("skips already-resolved approvals", () => {
      const store = createMockStore();
      const deps = createMockDeps(store);
      const manager = new ApprovalManager(deps);

      manager.handleApprovalRequested("run-1", {
        id: "approval-1",
        value: { nodeId: "n1", message: "Go?", approvalType: "timeout", timeoutSeconds: 10 },
      });

      manager.resolveApproval("run-1", "approval-1", { decision: "approved" });
      store.state.timers.get("run-1")?.delete("approval-1");

      manager.rearmApprovalTimers("run-1");
      expect(store.state.timers.get("run-1")?.has("approval-1")).toBe(false);
    });

    test("does not arm a timer or auto-approve manual approvals even when timeoutSeconds has elapsed", () => {
      jest.useFakeTimers();
      try {
        const store = createMockStore();
        const deps = createMockDeps(store);
        const manager = new ApprovalManager(deps);

        manager.handleApprovalRequested("run-1", {
          id: "approval-manual",
          value: { nodeId: "n1", message: "Manual review?", approvalType: "manual", timeoutSeconds: 300 },
        });
        // Simulate restart 10 minutes later (past default 300s timeoutSeconds)
        store.updateApproval("run-1", "approval-manual", {
          requestedAt: new Date(Date.now() - 600_000).toISOString(),
        });

        manager.rearmApprovalTimers("run-1");
        expect(store.state.timers.get("run-1")?.has("approval-manual")).toBeFalsy();

        jest.advanceTimersByTime(600_000);
        expect(store.getApproval("run-1", "approval-manual")?.status).toBe("requested");
        expect(store.state.runStatus).toBe("waiting_for_human");
      } finally {
        jest.useRealTimers();
      }
    });

    test("re-arms required approvals as fail-closed rejection rather than auto-approval", () => {
      jest.useFakeTimers();
      try {
        const store = createMockStore();
        const deps = createMockDeps(store);
        const manager = new ApprovalManager(deps);

        manager.handleApprovalRequested("run-1", {
          id: "approval-required",
          value: {
            nodeId: "n1",
            message: "Mandatory gate before code changes",
            approvalType: "required",
            timeoutSeconds: 60,
            onTimeout: "fail_closed",
          },
        });
        store.clearApprovalTimer("run-1", "approval-required");
        // Simulate restart 50s after request -> 10s remaining
        store.updateApproval("run-1", "approval-required", {
          requestedAt: new Date(Date.now() - 50_000).toISOString(),
        });

        manager.rearmApprovalTimers("run-1");
        expect(store.state.timers.get("run-1")?.has("approval-required")).toBe(true);

        jest.advanceTimersByTime(9_000);
        expect(store.getApproval("run-1", "approval-required")?.status).toBe("requested");

        jest.advanceTimersByTime(2_000);
        const resolved = store.getApproval("run-1", "approval-required");
        expect(resolved?.status).toBe("rejected");
        expect(resolved?.response).toBe("Approval request timed out (fail-closed)");
        expect(store.state.eventLog.map((e) => e.type)).toContain("human_approval.rejected");
        expect(store.state.eventLog.map((e) => e.type)).not.toContain("human_approval.approved");
      } finally {
        jest.useRealTimers();
      }
    });

    test("immediately fails closed when a required approval expired while the server was down", () => {
      jest.useFakeTimers();
      try {
        const store = createMockStore();
        const deps = createMockDeps(store);
        const manager = new ApprovalManager(deps);

        manager.handleApprovalRequested("run-1", {
          id: "approval-expired-required",
          value: { nodeId: "n1", message: "Required gate", approvalType: "required", timeoutSeconds: 30 },
        });
        store.clearApprovalTimer("run-1", "approval-expired-required");
        store.updateApproval("run-1", "approval-expired-required", {
          requestedAt: new Date(Date.now() - 120_000).toISOString(),
        });

        manager.rearmApprovalTimers("run-1");
        jest.advanceTimersByTime(10);

        const resolved = store.getApproval("run-1", "approval-expired-required");
        expect(resolved?.status).toBe("rejected");
        expect(resolved?.response).toBe("Approval request timed out (fail-closed)");
      } finally {
        jest.useRealTimers();
      }
    });

    test("re-arms timeout approvals as auto-approved using remaining time", () => {
      jest.useFakeTimers();
      try {
        const store = createMockStore();
        const deps = createMockDeps(store);
        const manager = new ApprovalManager(deps);

        manager.handleApprovalRequested("run-1", {
          id: "approval-timeout",
          value: { nodeId: "n1", message: "Auto-approve?", approvalType: "timeout", timeoutSeconds: 30 },
        });
        store.clearApprovalTimer("run-1", "approval-timeout");
        store.updateApproval("run-1", "approval-timeout", {
          requestedAt: new Date(Date.now() - 25_000).toISOString(),
        });

        manager.rearmApprovalTimers("run-1");
        jest.advanceTimersByTime(4_000);
        expect(store.getApproval("run-1", "approval-timeout")?.status).toBe("requested");

        jest.advanceTimersByTime(2_000);
        expect(store.getApproval("run-1", "approval-timeout")?.status).toBe("approved");
      } finally {
        jest.useRealTimers();
      }
    });

    test("falls back to human_approval.requested event when approval metadata lacks approvalType", () => {
      jest.useFakeTimers();
      try {
        const store = createMockStore();
        const deps = createMockDeps(store);
        const manager = new ApprovalManager(deps);

        manager.handleApprovalRequested("run-1", {
          id: "approval-event-only",
          value: { nodeId: "n1", message: "Required gate", approvalType: "required", timeoutSeconds: 20 },
        });
        store.clearApprovalTimer("run-1", "approval-event-only");
        // Strip metadata to simulate legacy persisted approval row
        store.updateApproval("run-1", "approval-event-only", { metadata: {} });

        manager.rearmApprovalTimers("run-1");
        jest.advanceTimersByTime(20_000);
        expect(store.getApproval("run-1", "approval-event-only")?.status).toBe("rejected");
      } finally {
        jest.useRealTimers();
      }
    });

    test("fails closed and never auto-approves when approvalType is missing or requestedAt is invalid", () => {
      jest.useFakeTimers();
      try {
        const store = createMockStore();
        const deps = createMockDeps(store);
        const manager = new ApprovalManager(deps);

        store.addApproval("run-1", {
          id: "approval-unknown-type",
          runId: "run-1",
          nodeId: "n1",
          status: "requested",
          message: "Legacy record without approvalType",
          requestedAt: new Date(Date.now() - 60_000).toISOString(),
          metadata: { timeoutSeconds: 10 },
        });
        store.addApproval("run-1", {
          id: "approval-bad-ts",
          runId: "run-1",
          nodeId: "n2",
          status: "requested",
          message: "Corrupt timestamp",
          requestedAt: "not-a-timestamp",
          metadata: { approvalType: "timeout", timeoutSeconds: 10 },
        });
        store.addApproval("run-1", {
          id: "approval-required-bad-ts",
          runId: "run-1",
          nodeId: "n3",
          status: "requested",
          message: "Required gate with corrupt timestamp",
          requestedAt: "not-a-timestamp",
          metadata: { approvalType: "required", timeoutSeconds: 10 },
        });

        manager.rearmApprovalTimers("run-1");
        expect(store.state.timers.get("run-1")?.has("approval-unknown-type")).toBeFalsy();
        expect(store.state.timers.get("run-1")?.has("approval-bad-ts")).toBeFalsy();
        expect(store.state.timers.get("run-1")?.has("approval-required-bad-ts")).toBe(true);

        // Required gate with invalid timestamp must not fire immediately on NaN; waits configured timeout then rejects
        jest.advanceTimersByTime(100);
        expect(store.getApproval("run-1", "approval-required-bad-ts")?.status).toBe("requested");

        jest.advanceTimersByTime(10_000);
        expect(store.getApproval("run-1", "approval-unknown-type")?.status).toBe("requested");
        expect(store.getApproval("run-1", "approval-bad-ts")?.status).toBe("requested");
        expect(store.getApproval("run-1", "approval-required-bad-ts")?.status).toBe("rejected");
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
