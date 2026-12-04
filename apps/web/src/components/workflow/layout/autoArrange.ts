/**
 * Pure hierarchical top→bottom layout for Studio Auto-Arrange.
 * Breaks cycles via DFS back-edge removal before longest-path ranking,
 * and respects node width/height so cards never overlap horizontally or vertically.
 * Layout only — does not mutate edge semantics or node configs.
 */

export interface AutoArrangeNodeInput {
  id: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
}

export interface AutoArrangeEdgeInput {
  source: string;
  target: string;
}

const DEFAULT_NODE_WIDTH = 280;
const DEFAULT_NODE_HEIGHT = 150;
const HORIZONTAL_PADDING = 80;
const VERTICAL_PADDING = 90;
const MIN_RANK_STEP_Y = 230;
const ORIGIN_X = 80;
const ORIGIN_Y = 80;

function effectiveWidth(node: AutoArrangeNodeInput): number {
  if (typeof node.width === "number" && Number.isFinite(node.width) && node.width > 0) {
    return Math.max(node.width, 224);
  }
  return DEFAULT_NODE_WIDTH;
}

function effectiveHeight(node: AutoArrangeNodeInput): number {
  if (typeof node.height === "number" && Number.isFinite(node.height) && node.height > 0) {
    return Math.max(node.height, 96);
  }
  return DEFAULT_NODE_HEIGHT;
}

/**
 * Remove cycle-closing back-edges using deterministic DFS so the remaining graph
 * is a strict DAG suitable for exact longest-path layering without rank explosion.
 */
function buildAcyclicEdges(
  nodes: ReadonlyArray<AutoArrangeNodeInput>,
  edges: ReadonlyArray<AutoArrangeEdgeInput>,
): AutoArrangeEdgeInput[] {
  const idSet = new Set(nodes.map((n) => n.id));
  const incomingCount = new Map<string, number>();
  const outgoing = new Map<string, AutoArrangeEdgeInput[]>();
  for (const node of nodes) {
    incomingCount.set(node.id, 0);
    outgoing.set(node.id, []);
  }

  for (const edge of edges) {
    if (!idSet.has(edge.source) || !idSet.has(edge.target)) continue;
    if (edge.source === edge.target) continue;
    outgoing.get(edge.source)!.push(edge);
    incomingCount.set(edge.target, (incomingCount.get(edge.target) ?? 0) + 1);
  }

  // Visit roots first (in-degree 0), preserving stable prior vertical/horizontal order.
  const orderedNodes = [...nodes].sort((a, b) => {
    const degA = (incomingCount.get(a.id) ?? 0) === 0 ? 0 : 1;
    const degB = (incomingCount.get(b.id) ?? 0) === 0 ? 0 : 1;
    if (degA !== degB) return degA - degB;
    return a.position.y - b.position.y || a.position.x - b.position.x || a.id.localeCompare(b.id);
  });

  // 0 = unvisited, 1 = on active recursion stack, 2 = completed
  const state = new Map<string, 0 | 1 | 2>();
  const dagEdges: AutoArrangeEdgeInput[] = [];

  const visit = (id: string) => {
    state.set(id, 1);
    for (const edge of outgoing.get(id) ?? []) {
      const targetState = state.get(edge.target) ?? 0;
      if (targetState === 1) {
        // Back-edge closing a cycle — omit from DAG layering.
        continue;
      }
      dagEdges.push(edge);
      if (targetState === 0) {
        visit(edge.target);
      }
    }
    state.set(id, 2);
  };

  for (const node of orderedNodes) {
    if ((state.get(node.id) ?? 0) === 0) {
      visit(node.id);
    }
  }

  return dagEdges;
}

/**
 * Assign layers by longest-path from roots on the cycle-broken DAG.
 * Within each rank, pack left→right using actual node widths + generous padding.
 * Between ranks, step vertically using the tallest node in the rank + padding.
 */
export function computeAutoArrangePositions(
  nodes: ReadonlyArray<AutoArrangeNodeInput>,
  edges: ReadonlyArray<AutoArrangeEdgeInput>,
): Map<string, { x: number; y: number }> {
  if (nodes.length === 0) return new Map();

  const nodeById = new Map(nodes.map((n) => [n.id, n] as const));
  const ids = nodes.map((n) => n.id);
  const dagEdges = buildAcyclicEdges(nodes, edges);

  const inDegree = new Map<string, number>();
  const dagOutgoing = new Map<string, string[]>();
  for (const id of ids) {
    inDegree.set(id, 0);
    dagOutgoing.set(id, []);
  }
  for (const edge of dagEdges) {
    dagOutgoing.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  // Exact longest-path ranking via Kahn topological sweep on the cycle-free DAG.
  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const id of ids) {
    if ((inDegree.get(id) ?? 0) === 0) {
      rank.set(id, 0);
      queue.push(id);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const ru = rank.get(u) ?? 0;
    for (const v of dagOutgoing.get(u) ?? []) {
      const candidate = ru + 1;
      const current = rank.get(v);
      if (current === undefined || candidate > current) {
        rank.set(v, candidate);
      }
      const nextDeg = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0) {
        queue.push(v);
      }
    }
  }

  // Fallback safety for any unranked node (should never occur on a valid DAG).
  for (const id of ids) {
    if (!rank.has(id)) rank.set(id, 0);
  }

  const byRank = new Map<number, string[]>();
  for (const id of ids) {
    const r = rank.get(id) ?? 0;
    const list = byRank.get(r) ?? [];
    list.push(id);
    byRank.set(r, list);
  }

  // Stable order within rank: preserve previous relative x when possible.
  for (const [, list] of byRank) {
    list.sort((a, b) => {
      const ax = nodeById.get(a)?.position.x ?? 0;
      const bx = nodeById.get(b)?.position.x ?? 0;
      return ax - bx || a.localeCompare(b);
    });
  }

  const positions = new Map<string, { x: number; y: number }>();
  const ranks = [...byRank.keys()].sort((a, b) => a - b);
  let currentY = ORIGIN_Y;

  for (const r of ranks) {
    const list = byRank.get(r) ?? [];
    const widths = list.map((id) => effectiveWidth(nodeById.get(id)!));
    const heights = list.map((id) => effectiveHeight(nodeById.get(id)!));
    const totalRowWidth =
      widths.reduce((sum, w) => sum + w, 0) + Math.max(list.length - 1, 0) * HORIZONTAL_PADDING;

    let cursorX = ORIGIN_X - totalRowWidth / 2;
    list.forEach((id, index) => {
      positions.set(id, { x: Math.round(cursorX), y: Math.round(currentY) });
      cursorX += widths[index] + HORIZONTAL_PADDING;
    });

    const maxRankHeight = heights.length > 0 ? Math.max(...heights) : DEFAULT_NODE_HEIGHT;
    currentY += Math.max(MIN_RANK_STEP_Y, maxRankHeight + VERTICAL_PADDING);
  }

  return positions;
}
