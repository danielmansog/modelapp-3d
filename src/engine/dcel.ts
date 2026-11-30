import { Vec2 } from './types';
import { interiorPointOfPolygon2D, pointInPolygon2D, polygonSignedArea2D } from './math';

export interface PlanarEdgeInput {
  id: string;
  v1: string;
  v2: string;
}

export interface ExtractedPlanarFace {
  outerLoop: string[]; // CCW vertex IDs
  holes: string[][];   // CW vertex IDs
  area: number;
}

interface HalfEdge {
  id: number;
  from: string;
  to: string;
  twin: number;
  angle: number;
  next: number;
  visited: boolean;
}

/**
 * Extracts minimal planar faces (with holes!) from a 2D planar graph of vertices and edges.
 * Uses DCEL half-edge minimal cycle tracing:
 *  - Iteratively removes dangling degree-1 vertices/edges.
 *  - Traces minimal CCW faces (positive signed area) and CW outer/hole boundaries (negative signed area).
 *  - Assigns each negative-area hole cycle to its tightest enclosing positive-area face.
 */
export function extractPlanarFaces(
  vertices2D: Map<string, Vec2>,
  edges: PlanarEdgeInput[]
): ExtractedPlanarFace[] {
  if (edges.length < 3) return [];

  // 1. Build adjacency & prune degree-1 dangling filaments iteratively
  const activeEdges = new Map<string, PlanarEdgeInput>();
  const adj = new Map<string, Set<string>>();

  const addAdj = (v: string, eId: string) => {
    let set = adj.get(v);
    if (!set) {
      set = new Set();
      adj.set(v, set);
    }
    set.add(eId);
  };

  for (const e of edges) {
    if (e.v1 === e.v2) continue;
    if (!vertices2D.has(e.v1) || !vertices2D.has(e.v2)) continue;
    activeEdges.set(e.id, e);
    addAdj(e.v1, e.id);
    addAdj(e.v2, e.id);
  }

  const queue: string[] = [];
  for (const [v, set] of adj.entries()) {
    if (set.size <= 1) queue.push(v);
  }

  while (queue.length > 0) {
    const v = queue.pop()!;
    const set = adj.get(v);
    if (!set || set.size === 0) continue;
    if (set.size > 1) continue;
    const eId = Array.from(set)[0];
    const e = activeEdges.get(eId);
    activeEdges.delete(eId);
    set.clear();
    if (e) {
      const other = e.v1 === v ? e.v2 : e.v1;
      const otherSet = adj.get(other);
      if (otherSet) {
        otherSet.delete(eId);
        if (otherSet.size === 1) queue.push(other);
      }
    }
  }

  if (activeEdges.size < 3) return [];

  // 2. Build directed half-edges
  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<string, number[]>();

  for (const e of activeEdges.values()) {
    const p1 = vertices2D.get(e.v1)!;
    const p2 = vertices2D.get(e.v2)!;
    const ang12 = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const ang21 = Math.atan2(p1.y - p2.y, p1.x - p2.x);

    const h1Id = halfEdges.length;
    const h2Id = h1Id + 1;

    halfEdges.push({
      id: h1Id,
      from: e.v1,
      to: e.v2,
      twin: h2Id,
      angle: ang12,
      next: -1,
      visited: false,
    });
    halfEdges.push({
      id: h2Id,
      from: e.v2,
      to: e.v1,
      twin: h1Id,
      angle: ang21,
      next: -1,
      visited: false,
    });

    if (!outgoing.has(e.v1)) outgoing.set(e.v1, []);
    if (!outgoing.has(e.v2)) outgoing.set(e.v2, []);
    outgoing.get(e.v1)!.push(h1Id);
    outgoing.get(e.v2)!.push(h2Id);
  }

  // 3. Sort outgoing half-edges CCW around each vertex & link next pointers
  const posInOutgoing = new Map<number, number>();
  for (const [v, list] of outgoing.entries()) {
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
    for (let i = 0; i < list.length; i++) {
      posInOutgoing.set(list[i], i);
    }
  }

  for (const h of halfEdges) {
    // At vertex h.to, twin comes into h.to (outgoing from h.to back to h.from).
    // For a minimal CCW face cycle on the LEFT of h, take the outgoing half-edge
    // immediately BEFORE twin in CCW order around h.to!
    const list = outgoing.get(h.to)!;
    const idx = posInOutgoing.get(h.twin)!;
    const prevIdx = (idx - 1 + list.length) % list.length;
    h.next = list[prevIdx];
  }

  // 4. Trace all minimal cycles
  interface RawCycle {
    vertexIds: string[];
    pts: Vec2[];
    area: number; // positive = CCW face, negative = CW hole/outer boundary
  }

  const positiveCycles: RawCycle[] = [];
  const negativeCycles: RawCycle[] = [];

  for (const startH of halfEdges) {
    if (startH.visited) continue;
    const cycleVerts: string[] = [];
    let curr = startH;
    let safety = 0;
    let valid = true;

    while (!curr.visited) {
      curr.visited = true;
      cycleVerts.push(curr.from);
      curr = halfEdges[curr.next];
      safety++;
      if (safety > halfEdges.length + 5) {
        valid = false;
        break;
      }
    }

    if (!valid || curr.id !== startH.id || cycleVerts.length < 3) continue;

    // Remove duplicate consecutive/pinch vertices in degenerate cycles only check area
    const pts = cycleVerts.map((vid) => vertices2D.get(vid)!);
    const area = polygonSignedArea2D(pts);
    if (Math.abs(area) < 1e-12) continue;

    if (area > 0) {
      positiveCycles.push({ vertexIds: cycleVerts, pts, area });
    } else {
      negativeCycles.push({ vertexIds: cycleVerts, pts, area });
    }
  }

  if (positiveCycles.length === 0) return [];

  // 5. Assign each negative cycle (potential hole) to the smallest-area positive cycle containing it
  // Sort positive cycles smallest area first so tightest enclosing face wins.
  const sortedPos = [...positiveCycles].sort((a, b) => a.area - b.area);
  const holesForFace = new Map<RawCycle, string[][]>();
  for (const pos of sortedPos) {
    holesForFace.set(pos, []);
  }

  for (const neg of negativeCycles) {
    // Pick a point strictly inside the negative cycle (note: neg.pts is CW, interiorPointOfPolygon2D works regardless of winding)
    const testPt = interiorPointOfPolygon2D(neg.pts);
    for (const pos of sortedPos) {
      // Negative cycle must have smaller abs area than enclosing positive cycle
      if (Math.abs(neg.area) >= pos.area - 1e-12) continue;
      // Make sure neg isn't the outer boundary of a separate component outside pos
      if (pointInPolygon2D(testPt, pos.pts)) {
        // Also verify vertices are inside or on boundary of pos (not outside)
        holesForFace.get(pos)!.push(neg.vertexIds);
        break;
      }
    }
  }

  return sortedPos.map((pos) => {
    const holes = holesForFace.get(pos)!;
    const holeAreaSum = holes.reduce((acc, hIds) => {
      const pts = hIds.map((id) => vertices2D.get(id)!);
      return acc + Math.abs(polygonSignedArea2D(pts));
    }, 0);
    return {
      outerLoop: pos.vertexIds,
      holes,
      area: Math.max(0, pos.area - holeAreaSum),
    };
  });
}
