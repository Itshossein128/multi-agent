import {
  getUpstreamNodeIds,
  type AgentNodeConfig,
  type AgentResumePromptMode,
  type MemoryNodeConfig,
  type ToolNodeConfig,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./index";

export type UpstreamResultDependencyStatus = "valid" | "missing" | "self" | "unreachable";

export interface UpstreamResultDependency {
  id: string;
  sourceNodeId: string;
  sourceLabel: string;
  targetNodeId: string;
  targetLabel: string;
  status: UpstreamResultDependencyStatus;
  reason?: string;
}

export interface SessionGroupLink {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
}

export interface SessionGroup {
  id: string;
  sessionKey: string;
  groupIndex: number;
  nodeIds: string[];
  isSingleton: boolean;
  links: SessionGroupLink[];
}

export interface NodeSessionIndicator {
  nodeId: string;
  mode: "node" | "shared";
  sessionKey?: string;
  groupIndex?: number;
  isSingleton?: boolean;
  resumePromptMode: AgentResumePromptMode;
}

export type MemoryScope = MemoryNodeConfig["memoryType"];
export type MemoryOperationMode = MemoryNodeConfig["mode"];

export interface MemoryCoupling {
  id: string;
  memoryType: MemoryScope;
  key: string;
  writerNodeId: string;
  readerNodeId: string;
}

export interface MemoryNodeIndicator {
  nodeId: string;
  memoryType: MemoryScope;
  key: string;
  mode: MemoryOperationMode;
  coupledCount: number;
}

export interface DataflowProjection {
  resultDependencies: UpstreamResultDependency[];
  brokenResultRefsByNodeId: Record<string, UpstreamResultDependency[]>;
  sessionGroups: SessionGroup[];
  sessionByNodeId: Record<string, NodeSessionIndicator>;
  memoryCouplings: MemoryCoupling[];
  memoryByNodeId: Record<string, MemoryNodeIndicator>;
  relatedNodeIdsByNodeId: Record<string, string[]>;
}

export interface DataflowProjectionOptions {
  /** Optional canvas label resolver (e.g., agent/tool name lookup). */
  getNodeLabel?: (node: WorkflowNode) => string;
}

const VALID_MEMORY_SCOPES = new Set<MemoryScope>(["short_term", "long_term", "shared"]);
const VALID_MEMORY_MODES = new Set<MemoryOperationMode>(["read", "write", "read_write"]);

function defaultNodeLabel(node: WorkflowNode): string {
  return node.type;
}

function addAdjacency(map: Map<string, Set<string>>, a: string, b: string): void {
  if (!a || !b || a === b) return;
  let setA = map.get(a);
  if (!setA) {
    setA = new Set<string>();
    map.set(a, setA);
  }
  setA.add(b);
  let setB = map.get(b);
  if (!setB) {
    setB = new Set<string>();
    map.set(b, setB);
  }
  setB.add(a);
}

/**
 * Pure read-only projection of implicit dataflow and shared-state relationships
 * from an existing WorkflowDefinition.
 */
export function projectWorkflowDataflow(
  definition: WorkflowDefinition,
  options: DataflowProjectionOptions = {},
): DataflowProjection {
  const resolveLabel = options.getNodeLabel ?? defaultNodeLabel;
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const adjacency = new Map<string, Set<string>>();

  const resultDependencies: UpstreamResultDependency[] = [];
  const brokenResultRefsByNodeId: Record<string, UpstreamResultDependency[]> = {};

  // 1. Explicit upstream result dependencies (nodeResultIds)
  for (const node of nodes) {
    if (node.type !== "agent" && node.type !== "tool") continue;
    const config = node.config as AgentNodeConfig | ToolNodeConfig;
    const rawIds = config.nodeResultIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) continue;

    const upstreamIds = getUpstreamNodeIds(definition, node.id);
    const seenSources = new Set<string>();
    const targetLabel = resolveLabel(node);

    for (const sourceNodeId of rawIds) {
      if (typeof sourceNodeId !== "string" || !sourceNodeId.trim() || seenSources.has(sourceNodeId)) continue;
      seenSources.add(sourceNodeId);

      const sourceNode = nodesById.get(sourceNodeId);
      const sourceLabel = sourceNode ? resolveLabel(sourceNode) : "Missing node";
      let status: UpstreamResultDependencyStatus;
      let reason: string | undefined;

      if (sourceNodeId === node.id) {
        status = "self";
        reason = "A step cannot reference its own result.";
      } else if (!sourceNode) {
        status = "missing";
        reason = `Referenced node "${sourceNodeId}" is missing from the workflow.`;
      } else if (!upstreamIds.has(sourceNodeId)) {
        status = "unreachable";
        reason = `"${sourceLabel}" has no directed control-flow path reaching "${targetLabel}".`;
      } else {
        status = "valid";
      }

      const dep: UpstreamResultDependency = {
        id: `result:${sourceNodeId}:${node.id}`,
        sourceNodeId,
        sourceLabel,
        targetNodeId: node.id,
        targetLabel,
        status,
        ...(reason ? { reason } : {}),
      };
      resultDependencies.push(dep);
      if (status === "valid" || status === "unreachable") {
        addAdjacency(adjacency, sourceNodeId, node.id);
      }
      if (status !== "valid") {
        const list = brokenResultRefsByNodeId[node.id] ?? [];
        list.push(dep);
        brokenResultRefsByNodeId[node.id] = list;
      }
    }
  }

  // 2. Shared session groups & per-node persistent sessions
  const sharedNodesByKey = new Map<string, Array<{ node: WorkflowNode; resumePromptMode: AgentResumePromptMode }>>();
  const sessionByNodeId: Record<string, NodeSessionIndicator> = {};

  for (const node of nodes) {
    if (node.type !== "agent") continue;
    const config = node.config as AgentNodeConfig;
    const resumePromptMode: AgentResumePromptMode = config.resumePromptMode === "full" ? "full" : "delta";
    if (config.sessionMode === "node") {
      sessionByNodeId[node.id] = {
        nodeId: node.id,
        mode: "node",
        resumePromptMode,
      };
      continue;
    }
    if (config.sessionMode === "shared") {
      const key = typeof config.sessionKey === "string" ? config.sessionKey.trim() : "";
      if (!key) continue;
      const list = sharedNodesByKey.get(key) ?? [];
      list.push({ node, resumePromptMode });
      sharedNodesByKey.set(key, list);
    }
  }

  const sortedSessionKeys = [...sharedNodesByKey.keys()].sort((a, b) => a.localeCompare(b));
  const sessionGroups: SessionGroup[] = sortedSessionKeys.map((sessionKey, groupIndex) => {
    const entries = sharedNodesByKey.get(sessionKey) ?? [];
    const nodeIds = entries.map((entry) => entry.node.id);
    const links: SessionGroupLink[] = [];
    for (let i = 0; i < nodeIds.length - 1; i++) {
      const sourceNodeId = nodeIds[i]!;
      const targetNodeId = nodeIds[i + 1]!;
      links.push({
        id: `session-link:${sessionKey}:${sourceNodeId}:${targetNodeId}`,
        sourceNodeId,
        targetNodeId,
      });
    }
    for (let i = 0; i < nodeIds.length; i++) {
      for (let j = i + 1; j < nodeIds.length; j++) {
        addAdjacency(adjacency, nodeIds[i]!, nodeIds[j]!);
      }
    }
    for (const entry of entries) {
      sessionByNodeId[entry.node.id] = {
        nodeId: entry.node.id,
        mode: "shared",
        sessionKey,
        groupIndex,
        isSingleton: nodeIds.length === 1,
        resumePromptMode: entry.resumePromptMode,
      };
    }
    return {
      id: `session:${sessionKey}`,
      sessionKey,
      groupIndex,
      nodeIds,
      isSingleton: nodeIds.length === 1,
      links,
    };
  });

  // 3. Memory key coupling (strictly matched on exact (memoryType, key))
  const memoryCouplings: MemoryCoupling[] = [];
  const memoryByNodeId: Record<string, MemoryNodeIndicator> = {};
  const memoryNodesByPair = new Map<
    string,
    { memoryType: MemoryScope; key: string; nodes: Array<{ nodeId: string; mode: MemoryOperationMode }> }
  >();

  for (const node of nodes) {
    if (node.type !== "memory") continue;
    const config = node.config as MemoryNodeConfig;
    const key = typeof config.key === "string" ? config.key.trim() : "";
    if (!key || !VALID_MEMORY_SCOPES.has(config.memoryType) || !VALID_MEMORY_MODES.has(config.mode)) {
      continue;
    }
    const pairKey = `${config.memoryType}\u0000${key}`;
    let bucket = memoryNodesByPair.get(pairKey);
    if (!bucket) {
      bucket = { memoryType: config.memoryType, key, nodes: [] };
      memoryNodesByPair.set(pairKey, bucket);
    }
    bucket.nodes.push({ nodeId: node.id, mode: config.mode });
  }

  const peerCountsByNodeId = new Map<string, Set<string>>();
  for (const bucket of memoryNodesByPair.values()) {
    const writers = bucket.nodes.filter((n) => n.mode === "write" || n.mode === "read_write");
    const readers = bucket.nodes.filter((n) => n.mode === "read" || n.mode === "read_write");
    for (const writer of writers) {
      for (const reader of readers) {
        if (writer.nodeId === reader.nodeId) continue;
        memoryCouplings.push({
          id: `memory:${bucket.memoryType}:${bucket.key}:${writer.nodeId}:${reader.nodeId}`,
          memoryType: bucket.memoryType,
          key: bucket.key,
          writerNodeId: writer.nodeId,
          readerNodeId: reader.nodeId,
        });
        addAdjacency(adjacency, writer.nodeId, reader.nodeId);
        let wPeers = peerCountsByNodeId.get(writer.nodeId);
        if (!wPeers) {
          wPeers = new Set<string>();
          peerCountsByNodeId.set(writer.nodeId, wPeers);
        }
        wPeers.add(reader.nodeId);
        let rPeers = peerCountsByNodeId.get(reader.nodeId);
        if (!rPeers) {
          rPeers = new Set<string>();
          peerCountsByNodeId.set(reader.nodeId, rPeers);
        }
        rPeers.add(writer.nodeId);
      }
    }
    for (const entry of bucket.nodes) {
      memoryByNodeId[entry.nodeId] = {
        nodeId: entry.nodeId,
        memoryType: bucket.memoryType,
        key: bucket.key,
        mode: entry.mode,
        coupledCount: peerCountsByNodeId.get(entry.nodeId)?.size ?? 0,
      };
    }
  }

  const relatedNodeIdsByNodeId: Record<string, string[]> = {};
  for (const [nodeId, peers] of adjacency.entries()) {
    relatedNodeIdsByNodeId[nodeId] = [...peers];
  }

  return {
    resultDependencies,
    brokenResultRefsByNodeId,
    sessionGroups,
    sessionByNodeId,
    memoryCouplings,
    memoryByNodeId,
    relatedNodeIdsByNodeId,
  };
}
