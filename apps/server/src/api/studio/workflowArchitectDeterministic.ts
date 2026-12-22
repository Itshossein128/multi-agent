/**
 * Pure deterministic, pattern-aware workflow scaffold synthesizer (Feature 029).
 *
 * Inspects only sanitized agent and tool metadata (never credentials) to turn
 * a plain-language goal or team description into an auto-arranged, archetype-valid
 * WorkflowDefinition with a role-to-agent mapping plan.
 */

import {
  NODE_CONTRACT_VERSION,
  createAutonomousSwarmConfig,
  createApiBackend,
  createEdge,
  createEmptyDefinition,
  createEvaluatorOptimizerConfig,
  createHierarchicalSupervisorConfig,
  createLinearPipelineConfig,
  createNode,
  uid,
  type AgentNodeConfig,
  type AgentRecord,
  type ApprovalNodeConfig,
  type ConditionNodeConfig,
  type MemoryNodeConfig,
  type ProposedAgentSpec,
  type ScaffoldRoleBinding,
  type ToolRecord,
  type WorkflowArchetypeCategory,
  type WorkflowDefinition,
  type WorkflowEdge,
  type WorkflowNode,
} from "@multi-agent/types";

export interface DeterministicScaffoldInput {
  prompt: string;
  name?: string;
  preferredArchetype?: WorkflowArchetypeCategory | "auto";
  agents: readonly AgentRecord[];
  tools: readonly ToolRecord[];
}

export interface DeterministicScaffoldOutput {
  suggestedName: string;
  archetype: WorkflowArchetypeCategory;
  rationale: string;
  workflow: WorkflowDefinition;
  roleBindings: ScaffoldRoleBinding[];
}

interface RoleBlueprint {
  roleKey: string;
  roleLabel: string;
  keywords: string[];
  description: string;
  systemPrompt: string;
  taskInstruction: string;
  outputSchema?: Record<string, unknown>;
}

const DEFAULT_MODEL_BACKEND = createApiBackend("openai", "gpt-4o-mini");

function normalizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s_-]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length >= 3),
  );
}

function inferWorkflowName(prompt: string, explicitName?: string): string {
  const trimmedExplicit = explicitName?.trim();
  if (trimmedExplicit) return trimmedExplicit.slice(0, 200);
  const firstClause = prompt
    .trim()
    .split(/[.!?\n]/)[0]
    ?.replace(/\s+/g, " ")
    .trim();
  if (!firstClause) return "Scaffolded Workflow";
  const words = firstClause.split(" ").slice(0, 6).join(" ");
  const cleaned = words.replace(/[,;:]+$/, "");
  return cleaned.length > 0
    ? `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`.slice(0, 200)
    : "Scaffolded Workflow";
}

function detectArchetype(
  prompt: string,
  preferred?: WorkflowArchetypeCategory | "auto",
): { archetype: WorkflowArchetypeCategory; rationale: string } {
  if (preferred && preferred !== "auto") {
    return {
      archetype: preferred,
      rationale: `Using your selected ${preferred} orchestration archetype.`,
    };
  }
  const lower = prompt.toLowerCase();
  if (/\b(swarm|peer|handoff|collaborat|debate|consensus|multi-?peer)\b/.test(lower)) {
    return {
      archetype: "autonomous-swarm",
      rationale: "Detected peer handoff/collaboration signals; selected Autonomous Swarm with bounded hops.",
    };
  }
  if (/\b(evaluat|critic|optimi[sz]|iterat|loop|revis|refine|retry until|score|quality gate)\b/.test(lower)) {
    return {
      archetype: "evaluator-optimizer",
      rationale: "Detected iterative critique/refinement signals; selected Evaluator-Optimizer with a bounded loop.",
    };
  }
  if (/\b(supervisor|manager|orchestrat|delegat|coordinator|lead agent|router)\b/.test(lower)) {
    return {
      archetype: "hierarchical-supervisor",
      rationale: "Detected supervisor/delegation signals; selected Hierarchical Supervisor with routing and approval gate.",
    };
  }
  return {
    archetype: "linear-pipeline",
    rationale: "Selected Linear Pipeline (acyclic DAG) for clear sequential and/or parallel stage handoffs.",
  };
}

function matchExistingAgent(
  blueprint: RoleBlueprint,
  enabledAgents: readonly AgentRecord[],
  alreadyMatched: Set<string>,
): { agent?: AgentRecord; reason?: string } {
  let bestScore = 0;
  let bestAgent: AgentRecord | undefined;
  let bestTokens: string[] = [];

  for (const agent of enabledAgents) {
    if (alreadyMatched.has(agent.id)) continue;
    const haystack = `${agent.name} ${agent.description} ${agent.systemPrompt}`.toLowerCase();
    const matchedTokens: string[] = [];
    let score = 0;
    for (const kw of blueprint.keywords) {
      if (haystack.includes(kw)) {
        score += agent.name.toLowerCase().includes(kw) ? 3 : 1;
        matchedTokens.push(kw);
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestAgent = agent;
      bestTokens = matchedTokens;
    }
  }

  if (bestAgent && bestScore >= 2) {
    return {
      agent: bestAgent,
      reason: `Matched "${bestAgent.name}" on role keywords: ${[...new Set(bestTokens)].slice(0, 3).join(", ")}.`,
    };
  }
  return {};
}

function matchToolsForRole(
  blueprint: RoleBlueprint,
  promptWords: Set<string>,
  enabledTools: readonly ToolRecord[],
): string[] {
  const roleKeywords = new Set([...blueprint.keywords, ...normalizeWords(blueprint.description)]);
  const matched: string[] = [];
  for (const tool of enabledTools) {
    const toolText = `${tool.name} ${tool.description} ${tool.category}`.toLowerCase();
    const hitsRole = [...roleKeywords].some((kw) => kw.length >= 4 && toolText.includes(kw));
    const hitsPrompt = [...promptWords].some((kw) => kw.length >= 4 && tool.name.toLowerCase().includes(kw));
    if (hitsRole && hitsPrompt) matched.push(tool.id);
  }
  return matched.slice(0, 4);
}

function buildRoleBinding(
  blueprint: RoleBlueprint,
  nodeIds: string[],
  promptWords: Set<string>,
  enabledAgents: readonly AgentRecord[],
  enabledTools: readonly ToolRecord[],
  alreadyMatched: Set<string>,
): ScaffoldRoleBinding {
  const match = matchExistingAgent(blueprint, enabledAgents, alreadyMatched);
  if (match.agent) {
    alreadyMatched.add(match.agent.id);
    return {
      roleKey: blueprint.roleKey,
      roleLabel: blueprint.roleLabel,
      nodeIds,
      recommendedMode: "existing",
      matchedAgentId: match.agent.id,
      matchReason: match.reason,
      proposedAgent: {
        roleKey: blueprint.roleKey,
        name: blueprint.roleLabel,
        description: blueprint.description,
        systemPrompt: blueprint.systemPrompt,
        backend: { ...DEFAULT_MODEL_BACKEND },
        tools: matchToolsForRole(blueprint, promptWords, enabledTools),
      },
    };
  }

  const suggestedTools = matchToolsForRole(blueprint, promptWords, enabledTools);
  const proposedAgent: ProposedAgentSpec = {
    roleKey: blueprint.roleKey,
    name: blueprint.roleLabel,
    description: blueprint.description,
    systemPrompt: blueprint.systemPrompt,
    backend: { ...DEFAULT_MODEL_BACKEND },
    executionMode: suggestedTools.length > 0 ? "react" : "single_turn",
    tools: suggestedTools,
  };

  return {
    roleKey: blueprint.roleKey,
    roleLabel: blueprint.roleLabel,
    nodeIds,
    recommendedMode: "create",
    proposedAgent,
  };
}

function makeAgentNode(position: { x: number; y: number }, blueprint: RoleBlueprint, agentId?: string | null): WorkflowNode {
  const node = createNode("agent", position, {
    agentId: agentId ?? null,
    taskInstruction: blueprint.taskInstruction,
  } satisfies Partial<AgentNodeConfig>);
  if (blueprint.outputSchema) {
    node.contract = {
      version: NODE_CONTRACT_VERSION,
      outputSchema: blueprint.outputSchema,
    };
  }
  return node;
}

function extractParallelReviewRoles(prompt: string): RoleBlueprint[] {
  const lower = prompt.toLowerCase();
  const roles: RoleBlueprint[] = [];
  if (/security|vuln|auth|owasp|audit/.test(lower)) {
    roles.push({
      roleKey: "security_reviewer",
      roleLabel: "Security Reviewer",
      keywords: ["security", "audit", "vulnerability", "review", "auth"],
      description: "Inspects inputs and code for security vulnerabilities and policy risks.",
      systemPrompt: "You are a security specialist. Identify vulnerabilities, authorization gaps, and concrete remediations.",
      taskInstruction: "Review the submission for security risks, secret exposure, and access-control gaps.",
    });
  }
  if (/perf|latency|scalab|memory|benchmark/.test(lower)) {
    roles.push({
      roleKey: "performance_reviewer",
      roleLabel: "Performance Reviewer",
      keywords: ["performance", "perf", "latency", "scale", "review"],
      description: "Analyzes bottlenecks, latency, concurrency, and resource usage.",
      systemPrompt: "You are a performance engineer. Identify bottlenecks, memory risks, and optimization opportunities.",
      taskInstruction: "Review the submission for performance bottlenecks, unnecessary allocations, and scaling issues.",
    });
  }
  if (/qa|quality|test|verify|compliance|accessibility|a11y/.test(lower) && roles.length < 2) {
    roles.push({
      roleKey: "quality_reviewer",
      roleLabel: "Quality Reviewer",
      keywords: ["quality", "qa", "test", "verify", "review"],
      description: "Checks correctness, test coverage, and acceptance criteria compliance.",
      systemPrompt: "You are a QA reviewer. Check correctness, edge cases, and verification coverage.",
      taskInstruction: "Review the submission for correctness, missing edge cases, and test gaps.",
    });
  }
  while (roles.length < 2) {
    const idx = roles.length + 1;
    roles.push({
      roleKey: `specialist_reviewer_${idx}`,
      roleLabel: idx === 1 ? "Technical Reviewer" : "Risk Reviewer",
      keywords: ["review", "specialist", "analyst", "check"],
      description: `Parallel specialist reviewer #${idx}.`,
      systemPrompt: "Provide focused, evidence-backed review findings from your assigned perspective.",
      taskInstruction: `Analyze the task from specialist perspective ${idx} and return structured findings.`,
    });
  }
  return roles.slice(0, 2);
}

export function synthesizeDeterministicScaffold(input: DeterministicScaffoldInput): DeterministicScaffoldOutput {
  const prompt = input.prompt.trim();
  const lower = prompt.toLowerCase();
  const suggestedName = inferWorkflowName(prompt, input.name);
  const { archetype, rationale } = detectArchetype(prompt, input.preferredArchetype);
  const promptWords = normalizeWords(prompt);
  const enabledAgents = input.agents.filter((agent) => agent.enabled !== false && !agent.isSystem);
  const enabledTools = input.tools.filter((tool) => tool.enabled !== false);
  const alreadyMatched = new Set<string>();

  const wantsApproval = /\b(approv|human|sign[- ]?off|review gate|manual gate|confirm before)\b/.test(lower);
  const wantsParallel = /\b(parallel|simultaneous|concurrent|two .*review|multiple .*review|fan[- ]?out)\b/.test(lower);
  const wantsMemory = /\b(remember|memory|persist|recall|context store|knowledge)\b/.test(lower);

  const nodes: WorkflowNode[] = [];
  const edges: WorkflowEdge[] = [];
  const roleBindings: ScaffoldRoleBinding[] = [];

  const inputNode = createNode("input", { x: 360, y: 60 }, {
    inputKey: "request",
    description: "Primary task or goal input.",
  });
  nodes.push(inputNode);

  let archetypeConfig = createEmptyDefinition(suggestedName).archetypeConfig;

  if (archetype === "hierarchical-supervisor") {
    const supervisorRole: RoleBlueprint = {
      roleKey: "supervisor",
      roleLabel: "Supervisor",
      keywords: ["supervisor", "manager", "orchestrator", "lead", "coordinator", "planner"],
      description: "Coordinates tasks, routes work to specialists, and decides completion.",
      systemPrompt: "You are a team supervisor. Analyze incoming requests and output a JSON routing decision with field 'decision' set to 'route_worker' or 'done'.",
      taskInstruction: "Break down the request and emit { \"decision\": \"route_worker\" } to delegate or { \"decision\": \"done\" } when complete.",
      outputSchema: {
        type: "object",
        properties: { decision: { type: "string", enum: ["route_worker", "done"] } },
        required: ["decision"],
      },
    };
    const workerRole: RoleBlueprint = {
      roleKey: "worker",
      roleLabel: "Specialist Worker",
      keywords: ["worker", "engineer", "executor", "writer", "developer", "analyst", "specialist"],
      description: "Executes delegated work packages assigned by the supervisor.",
      systemPrompt: "You are a specialist worker. Complete the delegated task thoroughly and summarize your deliverable.",
      taskInstruction: "Execute the delegated work package and return a clear deliverable summary.",
    };

    const hub = makeAgentNode({ x: 360, y: 240 }, supervisorRole);
    const router = createNode("condition", { x: 360, y: 420 }, {
      branches: [
        { key: "route_worker", label: "Delegate to worker" },
        { key: "done", label: "Complete" },
      ],
      valueSource: "last_value",
      valueField: "decision",
      unknownRoute: "done",
    } satisfies ConditionNodeConfig);
    const worker = makeAgentNode({ x: 160, y: 600 }, workerRole);
    const approval = createNode("approval", { x: 160, y: 780 }, {
      message: "Approve the specialist deliverable before finalizing?",
      approvalType: "manual",
      reviewInput: true,
      allowedDecisions: ["approved", "rejected"],
      timeoutSeconds: 0,
    } satisfies ApprovalNodeConfig);
    const output = createNode("output", { x: 360, y: 960 });

    nodes.push(hub, router, worker, approval, output);
    edges.push(
      createEdge({ source: inputNode.id, target: hub.id }),
      createEdge({ source: hub.id, target: router.id }),
      createEdge({ source: router.id, target: worker.id, kind: "conditional", branchKey: "route_worker", label: "route_worker" }),
      createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "done", label: "done" }),
      createEdge({ source: worker.id, target: approval.id }),
      createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "approved", label: "approved" }),
      createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "rejected", label: "rejected" }),
    );

    archetypeConfig = createHierarchicalSupervisorConfig(hub.id, {
      recursionGuards: [],
      maxExecutionSteps: 1000,
      humanApprovalGateRequired: true,
    });

    const supBinding = buildRoleBinding(supervisorRole, [hub.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    const wrkBinding = buildRoleBinding(workerRole, [worker.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    if (supBinding.matchedAgentId) (hub.config as AgentNodeConfig).agentId = supBinding.matchedAgentId;
    if (wrkBinding.matchedAgentId) (worker.config as AgentNodeConfig).agentId = wrkBinding.matchedAgentId;
    roleBindings.push(supBinding, wrkBinding);
  } else if (archetype === "evaluator-optimizer") {
    const generatorRole: RoleBlueprint = {
      roleKey: "generator",
      roleLabel: "Generator",
      keywords: ["generator", "writer", "drafter", "builder", "engineer", "author"],
      description: "Produces and iteratively refines candidate solutions using evaluator feedback.",
      systemPrompt: "You generate high-quality solutions and carefully incorporate feedback on revision attempts.",
      taskInstruction: "Produce the deliverable or revise it based on the latest evaluator feedback.",
    };
    const evaluatorRole: RoleBlueprint = {
      roleKey: "evaluator",
      roleLabel: "Evaluator",
      keywords: ["evaluator", "critic", "reviewer", "qa", "judge", "verifier"],
      description: "Scores candidate output and decides pass or revision with concrete feedback.",
      systemPrompt: "You are a strict evaluator. Output JSON with 'decision' set to 'pass' or 'fail' and concrete 'feedback'.",
      taskInstruction: "Evaluate the candidate output and emit { \"decision\": \"pass\" | \"fail\", \"feedback\": \"...\" }.",
      outputSchema: {
        type: "object",
        properties: {
          decision: { type: "string", enum: ["pass", "fail", "exhausted"] },
          feedback: { type: "string" },
        },
        required: ["decision"],
      },
    };

    const generator = makeAgentNode({ x: 360, y: 240 }, generatorRole);
    const evaluator = makeAgentNode({ x: 360, y: 420 }, evaluatorRole);
    const router = createNode("condition", { x: 360, y: 600 }, {
      branches: [
        { key: "pass", label: "Pass" },
        { key: "fail", label: "Revise" },
        { key: "exhausted", label: "Max iterations" },
      ],
      valueSource: "last_value",
      valueField: "decision",
      unknownRoute: "exhausted",
    } satisfies ConditionNodeConfig);
    const output = createNode("output", { x: 360, y: 800 });

    nodes.push(generator, evaluator, router, output);
    edges.push(
      createEdge({ source: inputNode.id, target: generator.id }),
      createEdge({ source: generator.id, target: evaluator.id }),
      createEdge({ source: evaluator.id, target: router.id }),
      createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "pass", label: "pass" }),
      createEdge({ source: router.id, target: generator.id, kind: "conditional", branchKey: "fail", label: "fail" }),
      createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "exhausted", label: "exhausted" }),
    );

    archetypeConfig = createEvaluatorOptimizerConfig({
      generatorNodeIds: [generator.id],
      evaluatorNodeIds: [evaluator.id],
      maxIterations: 3,
      passBranch: "pass",
      failBranch: "fail",
      exhaustionOutcome: "exit_path",
      exhaustionBranch: "exhausted",
    });

    const genBinding = buildRoleBinding(generatorRole, [generator.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    const evalBinding = buildRoleBinding(evaluatorRole, [evaluator.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    if (genBinding.matchedAgentId) (generator.config as AgentNodeConfig).agentId = genBinding.matchedAgentId;
    if (evalBinding.matchedAgentId) (evaluator.config as AgentNodeConfig).agentId = evalBinding.matchedAgentId;
    roleBindings.push(genBinding, evalBinding);
  } else if (archetype === "autonomous-swarm") {
    const leadPeerRole: RoleBlueprint = {
      roleKey: "lead_peer",
      roleLabel: "Lead Peer",
      keywords: ["lead", "planner", "architect", "research", "analyst", "peer"],
      description: "Starts collaboration, proposes solutions, and hands off open questions to peers.",
      systemPrompt: "You collaborate with specialist peers. Solve what you can and emit a handoff decision when peer input is needed.",
      taskInstruction: "Analyze the problem and collaborate with peer specialists until ready to conclude.",
    };
    const specialistPeerRole: RoleBlueprint = {
      roleKey: "specialist_peer",
      roleLabel: "Specialist Peer",
      keywords: ["specialist", "reviewer", "critic", "engineer", "analyst", "peer"],
      description: "Contributes domain critique and hands back refined insights.",
      systemPrompt: "You are a collaborating peer specialist. Challenge assumptions, resolve open gaps, and report findings.",
      taskInstruction: "Review the peer handoff, add specialized analysis, and decide whether to hand off or finalize.",
    };

    const peerA = makeAgentNode({ x: 180, y: 240 }, leadPeerRole);
    const peerB = makeAgentNode({ x: 540, y: 240 }, specialistPeerRole);
    const router = createNode("condition", { x: 360, y: 460 }, {
      branches: [
        { key: "handoff", label: "Handoff" },
        { key: "done", label: "Done" },
      ],
      valueSource: "last_value",
      valueField: "decision",
      unknownRoute: "done",
    } satisfies ConditionNodeConfig);
    const output = createNode("output", { x: 360, y: 660 });

    nodes.push(peerA, peerB, router, output);
    edges.push(
      createEdge({ source: inputNode.id, target: peerA.id }),
      createEdge({ source: peerA.id, target: router.id }),
      createEdge({ source: router.id, target: peerB.id, kind: "conditional", branchKey: "handoff", label: "handoff" }),
      createEdge({ source: peerB.id, target: router.id }),
      createEdge({ source: router.id, target: output.id, kind: "conditional", branchKey: "done", label: "done" }),
    );

    archetypeConfig = createAutonomousSwarmConfig({
      maxHops: 10,
      maxDepth: 5,
      maxActivePeerTasks: 4,
      terminationBranch: "done",
    });

    const leadBinding = buildRoleBinding(leadPeerRole, [peerA.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    const specBinding = buildRoleBinding(specialistPeerRole, [peerB.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    if (leadBinding.matchedAgentId) (peerA.config as AgentNodeConfig).agentId = leadBinding.matchedAgentId;
    if (specBinding.matchedAgentId) (peerB.config as AgentNodeConfig).agentId = specBinding.matchedAgentId;
    roleBindings.push(leadBinding, specBinding);
  } else {
    // linear-pipeline (supports optional parallel fan-out, memory, and approval gate)
    let cursorY = 220;
    let lastNodeId = inputNode.id;

    if (wantsMemory) {
      const memNode = createNode("memory", { x: 360, y: cursorY }, {
        memoryType: "long_term",
        mode: "read_write",
        key: "workflow_context",
      } satisfies MemoryNodeConfig);
      nodes.push(memNode);
      edges.push(createEdge({ source: lastNodeId, target: memNode.id }));
      lastNodeId = memNode.id;
      cursorY += 180;
    }

    const plannerRole: RoleBlueprint = {
      roleKey: "planner",
      roleLabel: "Planner",
      keywords: ["plan", "planner", "architect", "strategist", "analyst", "breakdown"],
      description: "Decomposes the request into clear, actionable steps.",
      systemPrompt: "You are a concise technical planner. Break the input request into clear, verifiable tasks.",
      taskInstruction: "Break down the incoming request into concrete steps and criteria.",
    };
    const planner = makeAgentNode({ x: 360, y: cursorY }, plannerRole);
    nodes.push(planner);
    edges.push(createEdge({ source: lastNodeId, target: planner.id }));
    const plannerBinding = buildRoleBinding(plannerRole, [planner.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
    if (plannerBinding.matchedAgentId) (planner.config as AgentNodeConfig).agentId = plannerBinding.matchedAgentId;
    roleBindings.push(plannerBinding);
    lastNodeId = planner.id;
    cursorY += 190;

    if (wantsParallel) {
      const split = createNode("parallel_split", { x: 360, y: cursorY });
      nodes.push(split);
      edges.push(createEdge({ source: lastNodeId, target: split.id }));
      cursorY += 170;

      const reviewerRoles = extractParallelReviewRoles(prompt);
      const branchNodes: WorkflowNode[] = [];
      reviewerRoles.forEach((role, index) => {
        const x = index === 0 ? 180 : 540;
        const node = makeAgentNode({ x, y: cursorY }, role);
        nodes.push(node);
        branchNodes.push(node);
        edges.push(createEdge({ source: split.id, target: node.id }));
        const binding = buildRoleBinding(role, [node.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
        if (binding.matchedAgentId) (node.config as AgentNodeConfig).agentId = binding.matchedAgentId;
        roleBindings.push(binding);
      });
      cursorY += 190;

      const join = createNode("parallel_join", { x: 360, y: cursorY });
      nodes.push(join);
      for (const branchNode of branchNodes) {
        edges.push(createEdge({ source: branchNode.id, target: join.id }));
      }
      lastNodeId = join.id;
      cursorY += 170;

      const synthRole: RoleBlueprint = {
        roleKey: "synthesizer",
        roleLabel: "Synthesizer",
        keywords: ["synth", "synthesizer", "merge", "combin", "consolidat", "summar"],
        description: "Merges parallel specialist findings into one unified recommendation.",
        systemPrompt: "You synthesize multiple specialist reviews into a clear, prioritized summary with concrete action items.",
        taskInstruction: "Merge findings from all parallel reviewers and resolve any contradictions.",
      };
      const synth = makeAgentNode({ x: 360, y: cursorY }, synthRole);
      (synth.config as AgentNodeConfig).nodeResultIds = branchNodes.map((n) => n.id);
      nodes.push(synth);
      edges.push(createEdge({ source: lastNodeId, target: synth.id }));
      const synthBinding = buildRoleBinding(synthRole, [synth.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
      if (synthBinding.matchedAgentId) (synth.config as AgentNodeConfig).agentId = synthBinding.matchedAgentId;
      roleBindings.push(synthBinding);
      lastNodeId = synth.id;
      cursorY += 190;
    } else {
      const executorRole: RoleBlueprint = {
        roleKey: "executor",
        roleLabel: "Executor",
        keywords: ["executor", "builder", "writer", "engineer", "developer", "implement", "worker"],
        description: "Carries out the plan and produces the deliverable.",
        systemPrompt: "You execute well-defined plans accurately and produce clear, ready-to-review deliverables.",
        taskInstruction: "Execute the plan from the previous step and produce the final output.",
      };
      const executor = makeAgentNode({ x: 360, y: cursorY }, executorRole);
      nodes.push(executor);
      edges.push(createEdge({ source: lastNodeId, target: executor.id }));
      const execBinding = buildRoleBinding(executorRole, [executor.id], promptWords, enabledAgents, enabledTools, alreadyMatched);
      if (execBinding.matchedAgentId) (executor.config as AgentNodeConfig).agentId = execBinding.matchedAgentId;
      roleBindings.push(execBinding);
      lastNodeId = executor.id;
      cursorY += 190;
    }

    const output = createNode("output", { x: 360, y: wantsApproval ? cursorY + 190 : cursorY });

    if (wantsApproval) {
      const approval = createNode("approval", { x: 360, y: cursorY }, {
        message: "Review the synthesized result and approve final delivery?",
        approvalType: "manual",
        timeoutSeconds: 0,
        reviewInput: true,
        allowedDecisions: ["approved", "rejected"],
      } satisfies ApprovalNodeConfig);
      nodes.push(approval, output);
      edges.push(
        createEdge({ source: lastNodeId, target: approval.id }),
        createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "approved", label: "approved" }),
        createEdge({ source: approval.id, target: output.id, kind: "conditional", branchKey: "rejected", label: "rejected" }),
      );
    } else {
      nodes.push(output);
      edges.push(createEdge({ source: lastNodeId, target: output.id }));
    }

    archetypeConfig = createLinearPipelineConfig();
  }

  const workflow: WorkflowDefinition = {
    ...createEmptyDefinition(suggestedName),
    id: uid("wf"),
    archetype,
    archetypeConfig,
    nodes,
    edges,
  };

  return {
    suggestedName,
    archetype,
    rationale,
    workflow,
    roleBindings,
  };
}
