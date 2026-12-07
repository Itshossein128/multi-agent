import {
  createAgentRecord,
  createEdge,
  createEmptyDefinition,
  createNode,
  nowIso,
  type AgentNodeConfig,
  type WorkflowDefinition,
} from "@multi-agent/types";
import { MemorySaver } from "@langchain/langgraph";
import { RunExecutor } from "../apps/server/src/runtime/runExecutor";
import { InMemoryRunStore } from "../apps/server/src/runtime/runStore";
import { extractStructuredResultEnvelope } from "../apps/server/src/runtime/execUtils";
import { buildClarificationPackage, recoverPendingApprovalClarification } from "../apps/server/src/api/clarification";

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for condition");
}

describe("CLI fenced-JSON needs_human pause and fail-closed workflow gates", () => {
  const principal = { userId: "user-hil", tenantId: "tenant-hil", principalKind: "user" as const };

  test("extractStructuredResultEnvelope normalizes event #186 fenced needs_human payload", () => {
    const raw = [
      "**Stage 4.2 is blocked. Route the workflow to Stage 3 clarification.**",
      "",
      "```json",
      JSON.stringify({
        status: "needs_human",
        blocked_stage: "4.2",
        next: "clarify",
        retry_implementation: false,
        required_input: "Authoritative employer rulings or explicit scope deferrals for C03–C08",
        resume_when: "B01 is ratified and plan.md and tasks.md are approved",
      }),
      "```",
    ].join("\n");

    const extracted = extractStructuredResultEnvelope(raw) as Record<string, unknown>;
    expect(extracted).toMatchObject({
      contractVersion: 1,
      status: "needs_human",
      needsHuman: {
        purpose: "approval",
        reason: "Authoritative employer rulings or explicit scope deferrals for C03–C08",
      },
    });
  });

  test("CLI agent emitting fenced needs_human with questions pauses for clarification and resumes with answers", async () => {
    const store = new InMemoryRunStore();
    const agent = createAgentRecord({ name: "SpecKit Clarify CLI" });
    const nIn = createNode("input", { x: 0, y: 0 });
    const nClarify = createNode("agent", { x: 1, y: 0 }, {
      agentId: agent.id,
      reinvokeOnClarification: true,
    } as AgentNodeConfig);
    const nOut = createNode("output", { x: 2, y: 0 });
    const workflow: WorkflowDefinition = {
      ...createEmptyDefinition("CLI Clarification Pause Test"),
      nodes: [nIn, nClarify, nOut],
      edges: [
        createEdge({ source: nIn.id, target: nClarify.id }),
        createEdge({ source: nClarify.id, target: nOut.id }),
      ],
    };

    const seenInputs: unknown[] = [];
    let turn = 0;
    const executor = new RunExecutor(
      store,
      {
        async *execute(input) {
          turn += 1;
          seenInputs.push(input.input);
          if (turn === 1) {
            const markdownWithNeedsHuman = [
              "Employer rulings required before planning:",
              "```json",
              JSON.stringify({
                status: "needs_human",
                reason: "Unresolved employer scope decisions C03 and C08",
                questions: [
                  { id: "Q1", question: "Which shift model should C03 use?", options: { A: "Single shift", B: "Multi-shift" } },
                  { id: "Q2", question: "Is 3-day weather forecast mandatory for C08?" },
                ],
              }),
              "```",
            ].join("\n");
            yield {
              type: "agent.completed" as const,
              timestamp: nowIso(),
              agentId: input.agent.id,
              nodeId: input.nodeId,
              runId: input.runId,
              payload: { content: markdownWithNeedsHuman },
            };
            return;
          }
          yield {
            type: "agent.completed" as const,
            timestamp: nowIso(),
            agentId: input.agent.id,
            nodeId: input.nodeId,
            runId: input.runId,
            payload: { content: "Clarifications recorded in spec.md; ready for plan." },
          };
        },
      },
      new MemorySaver(),
    );

    const runId = executor.start({ workflow, agents: [agent], input: { phase: "A.1" } }, undefined, principal);
    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");

    const approvals = store.listApprovals(runId);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].status).toBe("requested");
    expect(approvals[0].message).toContain("Unresolved employer scope decisions C03 and C08");

    const envelope = approvals[0].context?.envelope as { needsHuman?: { purpose?: string; questions?: Array<{ id: string; prompt: string }> } };
    expect(envelope?.needsHuman?.purpose).toBe("clarification");
    expect(envelope?.needsHuman?.questions?.map((q) => q.id)).toEqual(["Q1", "Q2"]);

    executor.resolveApproval(runId, approvals[0].id, {
      decision: "approved",
      response: "Clarification answers provided",
      clarificationAnswers: [
        { questionId: "Q1", value: "Option A: Single shift" },
        { questionId: "Q2", value: "Defer 3-day forecast to Phase A.2" },
      ],
    });

    await waitFor(() => store.get(runId)?.run.status === "completed");
    expect(turn).toBe(2);
    expect(JSON.stringify(seenInputs[1])).toContain("Option A: Single shift");
    expect(store.get(runId)?.run.output).toEqual({ content: "Clarifications recorded in spec.md; ready for plan." });
  });

  test.each([
    { status: "needs_human" },
    '```json\n{"status":"needs_human","reason":"Approve the proposal"}\n```',
  ])("approving a needs-human result advances past its agent (%j)", async (content) => {
    const store = new InMemoryRunStore();
    const agent = createAgentRecord({ name: "Implementer needing approval" });
    const input = createNode("input", { x: 0, y: 0 });
    const implement = createNode("agent", { x: 1, y: 0 }, { agentId: agent.id });
    const output = createNode("output", { x: 2, y: 0 });
    const workflow: WorkflowDefinition = {
      ...createEmptyDefinition("Approve implementer"),
      nodes: [input, implement, output],
      edges: [createEdge({ source: input.id, target: implement.id }), createEdge({ source: implement.id, target: output.id })],
    };
    let calls = 0;
    const executor = new RunExecutor(store, {
      async *execute(invocation) {
        calls += 1;
        yield {
          type: "agent.completed" as const,
          timestamp: nowIso(),
          agentId: invocation.agent.id,
          nodeId: invocation.nodeId,
          runId: invocation.runId,
          payload: { content },
        };
      },
    }, new MemorySaver());

    const runId = executor.start({ workflow, agents: [agent], input: {} }, undefined, principal);
    await waitFor(() => Boolean(store.getPausedContext(runId)));
    const [approval] = store.listApprovals(runId);
    executor.resolveApproval(runId, approval.id, { decision: "approved" });
    await waitFor(() => store.get(runId)?.run.status === "completed");

    expect(calls).toBe(1);
    expect(store.listApprovals(runId)).toEqual([expect.objectContaining({ status: "approved" })]);
    expect(store.events(runId)).toContainEqual(expect.objectContaining({ type: "node.started", nodeId: output.id }));
  });

  test("CLI agent emitting fenced status='blocked' halts fail-closed instead of pretending success", async () => {
    const store = new InMemoryRunStore();
    const agent = createAgentRecord({ name: "Blocked Implementer" });
    const nIn = createNode("input", { x: 0, y: 0 });
    const nImpl = createNode("agent", { x: 1, y: 0 }, { agentId: agent.id });
    const nOut = createNode("output", { x: 2, y: 0 });
    const workflow: WorkflowDefinition = {
      ...createEmptyDefinition("CLI Blocked Fail-Closed Test"),
      nodes: [nIn, nImpl, nOut],
      edges: [
        createEdge({ source: nIn.id, target: nImpl.id }),
        createEdge({ source: nImpl.id, target: nOut.id }),
      ],
    };

    const executor = new RunExecutor(store, {
      async *execute(input) {
        yield {
          type: "agent.completed" as const,
          timestamp: nowIso(),
          agentId: input.agent.id,
          nodeId: input.nodeId,
          runId: input.runId,
          payload: {
            content: 'Prerequisite missing.\n```json\n{"status":"blocked","blocked_stage":"4.2","reason":"plan.md and tasks.md do not exist"}\n```',
          },
        };
      },
    });

    const runId = executor.start({ workflow, agents: [agent], input: {} }, undefined, principal);
    await waitFor(() => store.get(runId)?.run.status === "failed");
    expect(store.get(runId)?.run.result?.status).toBe("blocked");
  });

  test("extractStructuredResultEnvelope extracts singular question + array options from both fenced string and plain object", () => {
    const payloadObj = {
      contractVersion: 1,
      status: "needs_human",
      questionId: "FR-004",
      question: "Which official progress metric should A.8.01 use?",
      whyItMatters: "Determines the acceptance baseline.",
      recommendedOption: "A",
      options: [
        { id: "A", label: "Approved physical progress" },
        { id: "B", label: "Financial progress" },
      ],
      answerFormat: "Reply FR-004 = A to accept recommendation.",
    };

    for (const input of [payloadObj, `\`\`\`json\n${JSON.stringify(payloadObj, null, 2)}\n\`\`\``]) {
      const extracted = extractStructuredResultEnvelope(input) as {
        status?: string;
        needsHuman?: { purpose?: string; reason?: string; questions?: Array<{ id: string; prompt: string }> };
      };
      expect(extracted.status).toBe("needs_human");
      expect(extracted.needsHuman?.purpose).toBe("clarification");
      expect(extracted.needsHuman?.questions).toHaveLength(1);
      expect(extracted.needsHuman?.questions?.[0]?.id).toBe("FR-004");
      expect(extracted.needsHuman?.questions?.[0]?.prompt).toContain("Approved physical progress");
      expect(extracted.needsHuman?.questions?.[0]?.prompt).toContain("Recommended: A");
    }
  });

  test("recoverPendingApprovalClarification & buildClarificationPackage recover questions for already-paused approvals", () => {
    const rawValue = `\`\`\`json\n${JSON.stringify({
      contractVersion: 1,
      status: "needs_human",
      questionId: "FR-004",
      question: "Which metric should A.8.01 use?",
      options: [{ id: "A", label: "Physical" }, { id: "B", label: "Financial" }],
    })}\n\`\`\``;
    const approval = {
      id: "apr-paused-1",
      runId: "run-paused-1",
      nodeId: "node-speckit-clarify",
      status: "requested" as const,
      message: "Agent requested human clarification or decision before proceeding.",
      requestedAt: nowIso(),
      context: {
        kind: "agent_needs_human",
        purpose: "approval",
        envelope: {
          contractVersion: 1,
          status: "needs_human" as const,
          value: rawValue,
          needsHuman: {
            reason: "Agent requested human clarification or decision before proceeding.",
            purpose: "approval" as const,
          },
        },
      },
      metadata: { approvalType: "manual" as const, timeoutSeconds: 0 },
    };
    const recovered = recoverPendingApprovalClarification(approval);
    expect(recovered?.questions).toHaveLength(1);
    expect(recovered?.questions[0]?.id).toBe("FR-004");

    const pkg = buildClarificationPackage({
      run: {
        id: "run-paused-1",
        workflowId: "wf-1",
        status: "waiting_for_human",
        startedAt: nowIso(),
        currentNodeId: "node-speckit-clarify",
        result: approval.context.envelope,
        metadata: {},
      },
      approvals: [approval],
    });
    expect(pkg.status).toBe("pending");
    expect(pkg.canSubmit).toBe(true);
    expect(pkg.continuation).toBe("resume");
    expect(pkg.questions).toHaveLength(1);
    expect(pkg.questions[0]?.id).toBe("FR-004");
  });

  test("reinvokeOnClarification handles two sequential needs_human questions (FR-004 then FR-005) in the same node", async () => {
    const store = new InMemoryRunStore();
    const agent = createAgentRecord({ name: "SpecKit Clarify Multi-Turn" });
    const nIn = createNode("input", { x: 0, y: 0 });
    const nClarify = createNode("agent", { x: 1, y: 0 }, {
      agentId: agent.id,
      reinvokeOnClarification: true,
    } as AgentNodeConfig);
    const nOut = createNode("output", { x: 2, y: 0 });
    const workflow: WorkflowDefinition = {
      ...createEmptyDefinition("Sequential Clarification Test"),
      nodes: [nIn, nClarify, nOut],
      edges: [
        createEdge({ source: nIn.id, target: nClarify.id }),
        createEdge({ source: nClarify.id, target: nOut.id }),
      ],
    };

    const seenInputs: unknown[] = [];
    let turn = 0;
    const executor = new RunExecutor(
      store,
      {
        async *execute(input) {
          turn += 1;
          seenInputs.push(input.input);
          if (turn === 1) {
            yield {
              type: "agent.completed" as const,
              timestamp: nowIso(),
              agentId: input.agent.id,
              nodeId: input.nodeId,
              runId: input.runId,
              payload: {
                content: `\`\`\`json\n${JSON.stringify({
                  status: "needs_human",
                  questionId: "FR-004",
                  question: "Official metric for FR-004?",
                  options: [{ id: "A", label: "Physical" }, { id: "B", label: "Financial" }],
                })}\n\`\`\``,
              },
            };
            return;
          }
          if (turn === 2) {
            yield {
              type: "agent.completed" as const,
              timestamp: nowIso(),
              agentId: input.agent.id,
              nodeId: input.nodeId,
              runId: input.runId,
              payload: {
                content: `\`\`\`json\n${JSON.stringify({
                  status: "needs_human",
                  questionId: "FR-005",
                  question: "Reporting period for FR-005?",
                  options: [{ id: "M", label: "Monthly" }, { id: "W", label: "Weekly" }],
                })}\n\`\`\``,
              },
            };
            return;
          }
          yield {
            type: "agent.completed" as const,
            timestamp: nowIso(),
            agentId: input.agent.id,
            nodeId: input.nodeId,
            runId: input.runId,
            payload: { content: JSON.stringify({ ready_for_planning: true, answered: ["FR-004", "FR-005"] }) },
          };
        },
      },
      new MemorySaver(),
    );

    const runId = executor.start({ workflow, agents: [agent], input: { taskId: "A.8.01" } }, undefined, principal);
    await waitFor(() => store.get(runId)?.run.status === "waiting_for_human");
    const firstApproval = store.listApprovals(runId).find((a) => a.status === "requested");
    expect(firstApproval).toBeDefined();
    expect((firstApproval?.context as { purpose?: string })?.purpose).toBe("clarification");
    expect((firstApproval?.context as { envelope?: { needsHuman?: { questions?: Array<{ id: string }> } } })?.envelope?.needsHuman?.questions?.[0]?.id).toBe("FR-004");

    executor.resolveApproval(runId, firstApproval!.id, {
      decision: "approved",
      clarificationAnswers: [{ questionId: "FR-004", value: "A" }],
    });

    await waitFor(() =>
      store.get(runId)?.run.status === "failed" ||
      (store.get(runId)?.run.status === "waiting_for_human" &&
      store.listApprovals(runId).some((a) => a.status === "requested" && a.id !== firstApproval!.id)),
    );
    expect(store.get(runId)?.run.status).toBe("waiting_for_human");
    const secondApproval = store.listApprovals(runId).find((a) => a.status === "requested");
    expect(secondApproval).toBeDefined();
    expect((secondApproval?.context as { purpose?: string })?.purpose).toBe("clarification");
    expect((secondApproval?.context as { envelope?: { needsHuman?: { questions?: Array<{ id: string }> } } })?.envelope?.needsHuman?.questions?.[0]?.id).toBe("FR-005");

    executor.resolveApproval(runId, secondApproval!.id, {
      decision: "approved",
      clarificationAnswers: [{ questionId: "FR-005", value: "M" }],
    });

    await waitFor(() => ["completed", "failed"].includes(store.get(runId)?.run.status ?? ""));
    expect(store.get(runId)?.run.status).toBe("completed");
    expect(turn).toBe(3);
    expect(seenInputs[1]).toMatchObject({ clarificationAnswers: [{ questionId: "FR-004", value: "A" }] });
    expect(seenInputs[2]).toMatchObject({ clarificationAnswers: [{ questionId: "FR-005", value: "M" }] });
  });
});
