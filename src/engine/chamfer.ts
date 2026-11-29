import { Face, Vec3 } from './types';
import { BRepModel } from './model';
import { EPS, add3, computePolygonNormal, cross3, dot3, len3, normalize3, scale3, sub3 } from './math';

export type ChamferMode = 'flat' | 'round';

export interface ChamferOptions {
  mode: ChamferMode;
  /** flat: setback distance measured on each face. round: fillet radius. */
  size: number;
  /** Arc segments for round mode (ignored for flat). */
  segments?: number;
}

interface LoopRef {
  loop: string[];
  /** Neighbor of A (other than B) in this face loop. */
  xA: string;
  /** Neighbor of B (other than A) in this face loop. */
  xB: string;
}

interface EndInfo {
  vId: string;
  x1: string; // neighbor on face 1 side
  x2: string; // neighbor on face 2 side
  endFace: Face | null;
  points: Vec3[]; // profile points, index 0 on face 1, last on face 2
}

export interface ChamferPlan {
  edgeId: string;
  mode: ChamferMode;
  f1: Face;
  f2: Face;
  ref1: LoopRef;
  ref2: LoopRef;
  endA: EndInfo;
  endB: EndInfo;
  /** Setback measured perpendicular to the edge on each face. */
  setback: number;
  /** Inner angle between the faces (radians). */
  angle: number;
  /** Inward directions on each face, perpendicular to the edge. */
  d1: Vec3;
  d2: Vec3;
}

export type ChamferPlanResult = { ok: true; plan: ChamferPlan } | { ok: false; reason: string };

export const DEFAULT_FILLET_SEGMENTS = 8;

function loopSignedArea(model: BRepModel, loop: string[], n: Vec3): number {
  let acc = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < loop.length; i++) {
    const p = model.vertices.get(loop[i])?.p;
    const q = model.vertices.get(loop[(i + 1) % loop.length])?.p;
    if (!p || !q) continue;
    acc = add3(acc, cross3(p, q));
  }
  return dot3(acc, n) / 2;
}

/** Finds the loop of `face` that contains the directed or reversed edge a-b. */
function findEdgeInFace(
  model: BRepModel,
  face: Face,
  a: string,
  b: string
): { ref: LoopRef; inward: Vec3 } | null {
  const loops = [face.outerLoop, ...face.holes];
  for (let li = 0; li < loops.length; li++) {
    const loop = loops[li];
    const len = loop.length;
    for (let i = 0; i < len; i++) {
      const cur = loop[i];
      const nxt = loop[(i + 1) % len];
      const forward = cur === a && nxt === b;
      const backward = cur === b && nxt === a;
      if (!forward && !backward) continue;

      const iA = forward ? i : (i + 1) % len;
      const iB = forward ? (i + 1) % len : i;
      const xA = forward ? loop[(iA - 1 + len) % len] : loop[(iA + 1) % len];
      const xB = forward ? loop[(iB + 1) % len] : loop[(iB - 1 + len) % len];

      const pFrom = model.vertices.get(cur)!.p;
      const pTo = model.vertices.get(nxt)!.p;
      const n = normalize3(face.normal);
      const left = normalize3(cross3(n, sub3(pTo, pFrom)));
      const area = loopSignedArea(model, loop, n);
      const isOuter = li === 0;
      // Interior lies on the left of a CCW outer loop and on the left of a CW hole loop.
      const interiorOnLeft = isOuter ? area > 0 : area < 0;
      return { ref: { loop, xA, xB }, inward: interiorOnLeft ? left : scale3(left, -1) };
    }
  }
  return null;
}

function loopNeighbors(loop: string[], vId: string): [string, string] | null {
  const i = loop.indexOf(vId);
  if (i < 0) return null;
  const len = loop.length;
  return [loop[(i - 1 + len) % len], loop[(i + 1) % len]];
}

/** Cross-section profile offsets (perpendicular to the edge), from face 1 to face 2. */
function buildProfile(
  mode: ChamferMode,
  d1: Vec3,
  d2: Vec3,
  setback: number,
  angle: number,
  segments: number
): Vec3[] {
  const t1 = scale3(d1, setback);
  const t2 = scale3(d2, setback);
  if (mode === 'flat') return [t1, t2];

  const radius = setback * Math.tan(angle / 2);
  const bis = normalize3(add3(d1, d2));
  const center = scale3(bis, radius / Math.sin(angle / 2));
  const v1 = sub3(t1, center);
  const v2 = sub3(t2, center);
  const phi = Math.PI - angle;
  const sinPhi = Math.sin(phi);
  const out: Vec3[] = [];
  for (let k = 0; k <= segments; k++) {
    const s = k / segments;
    if (k === 0) {
      out.push(t1);
      continue;
    }
    if (k === segments) {
      out.push(t2);
      continue;
    }
    const w1 = Math.sin((1 - s) * phi) / sinPhi;
    const w2 = Math.sin(s * phi) / sinPhi;
    out.push(add3(center, add3(scale3(v1, w1), scale3(v2, w2))));
  }
  return out;
}

function planEnd(
  model: BRepModel,
  vId: string,
  x1: string,
  x2: string,
  f1: Face,
  f2: Face,
  axis: Vec3,
  profile: Vec3[]
): { ok: true; end: EndInfo } | { ok: false; reason: string } {
  const V = model.vertices.get(vId)!.p;
  const P1 = model.vertices.get(x1)!.p;
  const P2 = model.vertices.get(x2)!.p;

  // Faces touching the vertex other than the two faces of the edge
  let endFace: Face | null = null;
  for (const f of model.faces.values()) {
    if (f.id === f1.id || f.id === f2.id) continue;
    if (!model.faceUsesVertex(f, vId)) continue;
    const loops = [f.outerLoop, ...f.holes];
    let matches = false;
    for (const loop of loops) {
      const nb = loopNeighbors(loop, vId);
      if (nb && ((nb[0] === x1 && nb[1] === x2) || (nb[0] === x2 && nb[1] === x1))) {
        matches = true;
        break;
      }
    }
    if (!matches || endFace) {
      return { ok: false, reason: 'El extremo de la arista toca más de tres caras; no se puede achaflanar.' };
    }
    endFace = f;
  }

  let endNormal: Vec3;
  if (endFace) {
    endNormal = normalize3(endFace.normal);
  } else {
    const m = cross3(normalize3(sub3(P1, V)), normalize3(sub3(P2, V)));
    endNormal = len3(m) > 1e-6 ? normalize3(m) : axis;
  }
  const denom = dot3(endNormal, axis);
  if (Math.abs(denom) < 0.05) {
    return { ok: false, reason: 'La cara del extremo es casi paralela a la arista.' };
  }

  const points = profile.map((o) => {
    const s = -dot3(endNormal, o) / denom;
    return add3(V, add3(o, scale3(axis, s)));
  });

  // The first/last profile points must land inside the neighbouring edges
  const checkOnEdge = (p: Vec3, from: Vec3, to: Vec3): boolean => {
    const dir = sub3(to, from);
    const L = len3(dir);
    if (L < EPS) return false;
    const t = dot3(sub3(p, from), dir) / (L * L);
    return t > 1e-6 && L * (1 - t) > 1e-5;
  };
  if (!checkOnEdge(points[0], V, P1) || !checkOnEdge(points[points.length - 1], V, P2)) {
    return { ok: false, reason: 'La medida es demasiado grande para las caras adyacentes.' };
  }

  return { ok: true, end: { vId, x1, x2, endFace, points } };
}

export function planChamfer(model: BRepModel, edgeId: string, opts: ChamferOptions): ChamferPlanResult {
  const edge = model.edges.get(edgeId);
  if (!edge) return { ok: false, reason: 'Arista no encontrada.' };
  if (!(opts.size > EPS)) return { ok: false, reason: 'La medida debe ser mayor que cero.' };

  const faces = model.getFacesForEdge(edgeId);
  if (faces.length !== 2) {
    return { ok: false, reason: 'La arista debe estar entre exactamente dos caras.' };
  }
  const [f1, f2] = faces;
  const A = edge.v1;
  const B = edge.v2;
  const pA = model.vertices.get(A)?.p;
  const pB = model.vertices.get(B)?.p;
  if (!pA || !pB) return { ok: false, reason: 'Arista no válida.' };

  const r1 = findEdgeInFace(model, f1, A, B);
  const r2 = findEdgeInFace(model, f2, A, B);
  if (!r1 || !r2) return { ok: false, reason: 'Topología de caras no válida.' };

  const d1 = r1.inward;
  const d2 = r2.inward;
  const cosA = Math.max(-1, Math.min(1, dot3(d1, d2)));
  const angle = Math.acos(cosA);
  if (angle > Math.PI - (3 * Math.PI) / 180) {
    return { ok: false, reason: 'Las caras son coplanares: no hay esquina que achaflanar.' };
  }
  if (angle < (3 * Math.PI) / 180) {
    return { ok: false, reason: 'El ángulo entre las caras es demasiado agudo.' };
  }

  const axis = normalize3(sub3(pB, pA));
  const segments = Math.max(2, Math.min(64, Math.round(opts.segments ?? DEFAULT_FILLET_SEGMENTS)));
  const setback = opts.mode === 'round' ? opts.size / Math.tan(angle / 2) : opts.size;
  const profile = buildProfile(opts.mode, d1, d2, setback, angle, segments);

  const endA = planEnd(model, A, r1.ref.xA, r2.ref.xA, f1, f2, axis, profile);
  if (!endA.ok) return endA;
  const endB = planEnd(model, B, r1.ref.xB, r2.ref.xB, f1, f2, axis, profile);
  if (!endB.ok) return endB;

  // Profiles at both ends must not cross each other along the edge
  for (let k = 0; k < profile.length; k++) {
    if (dot3(sub3(endB.end.points[k], endA.end.points[k]), axis) < 1e-5) {
      return { ok: false, reason: 'La medida es demasiado grande para la longitud de la arista.' };
    }
  }

  return {
    ok: true,
    plan: {
      edgeId,
      mode: opts.mode,
      f1,
      f2,
      ref1: r1.ref,
      ref2: r2.ref,
      endA: endA.end,
      endB: endB.end,
      setback,
      angle,
      d1,
      d2,
    },
  };
}

/**
 * Local frame of an edge between two faces: a point on the edge, the inward directions on
 * each face (perpendicular to the edge) and the inner angle between the faces.
 */
export function getEdgeBevelFrame(
  model: BRepModel,
  edgeId: string
): { origin: Vec3; axis: Vec3; d1: Vec3; d2: Vec3; n1: Vec3; n2: Vec3; angle: number } | null {
  const edge = model.edges.get(edgeId);
  if (!edge) return null;
  const faces = model.getFacesForEdge(edgeId);
  if (faces.length !== 2) return null;
  const pA = model.vertices.get(edge.v1)?.p;
  const pB = model.vertices.get(edge.v2)?.p;
  if (!pA || !pB) return null;
  const r1 = findEdgeInFace(model, faces[0], edge.v1, edge.v2);
  const r2 = findEdgeInFace(model, faces[1], edge.v1, edge.v2);
  if (!r1 || !r2) return null;
  const angle = Math.acos(Math.max(-1, Math.min(1, dot3(r1.inward, r2.inward))));
  return {
    origin: pA,
    axis: normalize3(sub3(pB, pA)),
    d1: r1.inward,
    d2: r2.inward,
    n1: normalize3(faces[0].normal),
    n2: normalize3(faces[1].normal),
    angle,
  };
}

/** Line segments describing the resulting bevel, for tool previews. */
export function chamferPreviewSegments(plan: ChamferPlan): [Vec3, Vec3][] {
  const out: [Vec3, Vec3][] = [];
  const a = plan.endA.points;
  const b = plan.endB.points;
  for (let k = 0; k < a.length; k++) {
    out.push([a[k], b[k]]);
    if (k + 1 < a.length) {
      out.push([a[k], a[k + 1]]);
      out.push([b[k], b[k + 1]]);
    }
  }
  return out;
}

function replaceInLoop(loop: string[], from: string, to: string): void {
  const i = loop.indexOf(from);
  if (i >= 0) loop[i] = to;
}

function spliceEnd(endFace: Face, end: EndInfo, ids: string[]): void {
  for (const loop of [endFace.outerLoop, ...endFace.holes]) {
    const i = loop.indexOf(end.vId);
    if (i < 0) continue;
    const prev = loop[(i - 1 + loop.length) % loop.length];
    const seq = prev === end.x1 ? ids : [...ids].reverse();
    loop.splice(i, 1, ...seq);
    return;
  }
}

/**
 * Bevels the edge shared by two faces, either with a flat chamfer or a rounded fillet.
 * Returns the ids of the new bevel faces.
 */
export function executeChamfer(
  model: BRepModel,
  edgeId: string,
  opts: ChamferOptions
): { success: boolean; reason?: string; faceIds: string[] } {
  const res = planChamfer(model, edgeId, opts);
  if (!res.ok) return { success: false, reason: res.reason, faceIds: [] };
  const plan = res.plan;
  const edge = model.edges.get(edgeId)!;
  const group = model.getGroupForEntity({ edgeId });
  const round = plan.mode === 'round';

  const idsA = plan.endA.points.map((p) => model.createVertex(p).id);
  const idsB = plan.endB.points.map((p) => model.createVertex(p).id);
  const last = idsA.length - 1;
  const { endA, endB } = plan;

  // Faces of the edge shrink back to the tangent/setback lines
  replaceInLoop(plan.ref1.loop, endA.vId, idsA[0]);
  replaceInLoop(plan.ref1.loop, endB.vId, idsB[0]);
  replaceInLoop(plan.ref2.loop, endA.vId, idsA[last]);
  replaceInLoop(plan.ref2.loop, endB.vId, idsB[last]);

  // End caps receive the profile
  if (endA.endFace) spliceEnd(endA.endFace, endA, idsA);
  if (endB.endFace) spliceEnd(endB.endFace, endB, idsB);

  // Remove the old edge and the edge pieces that touched the removed corners
  const oldEdges = [
    edge.id,
    model.findEdgeBetween(endA.vId, endA.x1)?.id,
    model.findEdgeBetween(endA.vId, endA.x2)?.id,
    model.findEdgeBetween(endB.vId, endB.x1)?.id,
    model.findEdgeBetween(endB.vId, endB.x2)?.id,
  ];
  for (const id of oldEdges) if (id) model.edges.delete(id);

  const newEdgeIds: string[] = [];
  const addEdge = (a: string, b: string, soft = false, smooth = false) => {
    newEdgeIds.push(model.ensureEdgeBetween(a, b, { soft, smooth }).id);
  };
  addEdge(idsA[0], endA.x1);
  addEdge(idsA[last], endA.x2);
  addEdge(idsB[0], endB.x1);
  addEdge(idsB[last], endB.x2);
  for (let k = 0; k <= last; k++) {
    const inner = k > 0 && k < last;
    addEdge(idsA[k], idsB[k], round, round && inner);
    if (k < last) {
      addEdge(idsA[k], idsA[k + 1]);
      addEdge(idsB[k], idsB[k + 1]);
    }
  }

  // Bevel strips
  // Orient the bevel consistently with face 1. If face 2 is flipped relative to face 1
  // (both outward ⇒ dot(n1,d2) and dot(n2,d1) share sign), use its reversed normal.
  const n1 = normalize3(plan.f1.normal);
  let n2 = normalize3(plan.f2.normal);
  if (dot3(n1, plan.d2) * dot3(n2, plan.d1) < 0) n2 = scale3(n2, -1);
  const faceIds: string[] = [];
  for (let k = 0; k < last; k++) {
    const loop = [idsA[k], idsA[k + 1], idsB[k + 1], idsB[k]];
    const pts = loop.map((id) => model.vertices.get(id)!.p);
    let n = computePolygonNormal(pts);
    const s = (k + 0.5) / last;
    const expected = s <= 0.5 ? n1 : n2;
    if (dot3(n, expected) < 0) {
      loop.reverse();
      n = scale3(n, -1);
    }
    const src = s <= 0.5 ? plan.f1 : plan.f2;
    faceIds.push(model.createFace(loop, n, src.frontMaterial, src.backMaterial).id);
  }

  if (group) {
    for (const id of newEdgeIds) if (!group.edgeIds.includes(id)) group.edgeIds.push(id);
    for (const id of faceIds) group.faceIds.push(id);
  }

  model.cleanupUnusedVertices();
  model.pruneGroups();
  return { success: true, faceIds };
}
