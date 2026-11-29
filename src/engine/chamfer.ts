import { Face, Vec2, Vec3 } from './types';
import { BRepModel } from './model';
import {
  EPS,
  add3,
  computePolygonNormal,
  cross3,
  dist3,
  dot3,
  len3,
  normalize3,
  planeBasis,
  polygonSignedArea2D,
  projectTo2D,
  scale3,
  sub3,
} from './math';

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

interface PlaneEnd {
  kind: 'plane';
  vId: string;
  x1: string; // neighbor on face 1 side
  x2: string; // neighbor on face 2 side
  endFace: Face | null;
  points: Vec3[]; // profile points, index 0 on face 1, last on face 2
}

/**
 * The edge ends on the cap of a previous chamfer/fillet (the corner was already bevelled along
 * another edge). Both bevels are joined with a miter through the original corner: the previous
 * bevel is trimmed back to the miter plane and the new profile is projected onto it.
 */
interface MiterEnd {
  kind: 'miter';
  vId: string;
  x1: string;
  x2: string;
  points: Vec3[]; // profile points, index 0 on face 1, last on face 2
  /** Profile in chain order: seq[0] pairs with chain[0] (rail face), seq[last] with chain[m] (cap). */
  seq: Vec3[];
  chainInF2: boolean;
  railFace: Face;
  capFace: Face;
  capLoop: string[];
  capDir: 1 | -1;
  /** Vertices of the previous bevel's profile lying on the cap face, starting at the edge end. */
  chain: string[];
  /** Far ends of the previous bevel's rails, one per chain vertex. */
  rails: string[];
  /** Chain vertex positions once trimmed to the miter plane (last one does not move). */
  moved: Vec3[];
  firstStrip: Face;
  beyondFace: Face; // face past the previous bevel (H)
  g: string; // next cap vertex after the chain, along the edge shared by cap and H
  tau: number; // where seq[last] falls along chain[m] → g
  mergeStart: boolean;
  mergeEnd: boolean;
  mergeAll: boolean;
}

/**
 * The edge ends at a box corner where two equal bevels already meet in a miter. The corner is
 * rounded off with a vertex blend: both existing bevels are trimmed back to the setback plane
 * and a spherical (or flat triangular) patch joins the three bevels.
 */
interface CornerEnd {
  kind: 'corner';
  vId: string;
  x1: string;
  x2: string;
  points: Vec3[]; // near profile, index 0 on face 1, last on face 2
  chain: string[]; // shared miter vertices, from the face common to both bevels to vId
  rails2: string[]; // far ends of the second bevel's rails, per chain vertex
  strips2: Face[]; // strips of the second bevel (they get their own copy of the chain)
  moved1: Vec3[]; // chain positions for the first bevel
  dup2: Vec3[]; // chain positions for the second bevel
  center: Vec3;
  radius: number;
  round: boolean;
  outward: Vec3;
  material: Face;
}

type EndInfo = PlaneEnd | MiterEnd | CornerEnd;

type EdgeFlags = { soft?: boolean; smooth?: boolean; bevel?: boolean | string };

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
  /** Set when a corner forced the bevel to match the existing ones. */
  adjusted?: { mode: ChamferMode; size: number; segments: number };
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

type EndResult = { ok: true; end: EndInfo } | { ok: false; reason: string };

const TOO_MANY_FACES =
  'El extremo de la arista toca más de tres caras (esquina con varios biseles); no se puede achaflanar.';

function facesAtVertexExcept(model: BRepModel, vId: string, f1: Face, f2: Face): Face[] {
  const out: Face[] = [];
  for (const f of model.faces.values()) {
    if (f.id === f1.id || f.id === f2.id) continue;
    if (model.faceUsesVertex(f, vId)) out.push(f);
  }
  return out;
}

const LEGACY_RAIL = 'legacy';

/**
 * Bevel id of the rail a-b: the operation id, LEGACY_RAIL for rails from older versions
 * (boolean flag or merely soft), or null if the edge is not a rail.
 */
function railId(model: BRepModel, a: string, b: string): string | null {
  const e = model.findEdgeBetween(a, b);
  if (!e) return null;
  if (typeof e.bevel === 'string') return e.bevel;
  return e.bevel || e.soft ? LEGACY_RAIL : null;
}

function isRailEdge(model: BRepModel, a: string, b: string): boolean {
  return railId(model, a, b) !== null;
}

/** Loop of `face` containing `vId`, or null. */
function loopWithVertex(face: Face, vId: string): string[] | null {
  for (const loop of [face.outerLoop, ...face.holes]) if (loop.includes(vId)) return loop;
  return null;
}

/** The single face other than `exclude` whose loops contain the edge a-b. */
function faceAcross(model: BRepModel, a: string, b: string, exclude: Face): Face | null {
  let found: Face | null = null;
  for (const f of model.faces.values()) {
    if (f.id === exclude.id) continue;
    if (!model.faceUsesEdge(f, a, b)) continue;
    if (found) return null;
    found = f;
  }
  return found;
}

function segmentsCross2D(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  const tol = 1e-12;
  return ((d1 > tol && d2 < -tol) || (d1 < -tol && d2 > tol)) && ((d3 > tol && d4 < -tol) || (d3 < -tol && d4 > tol));
}

/** True when the closed polygon has positive area and no self-intersections. */
function isSimplePolygon(pts: Vec3[], normal: Vec3): boolean {
  if (pts.length < 3) return false;
  const { origin, u, v } = planeBasis(normal);
  const p2 = pts.map((p) => projectTo2D(p, origin, u, v));
  if (Math.abs(polygonSignedArea2D(p2)) < 1e-10) return false;
  const n = p2.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (segmentsCross2D(p2[i], p2[(i + 1) % n], p2[j], p2[(j + 1) % n])) return false;
    }
  }
  return true;
}

/**
 * Tries to join with an existing bevel at this end (see MiterEnd). Returns null when the end
 * is not on a previous bevel's cap, so the caller falls back to a plane end.
 */
function planMiterEnd(
  model: BRepModel,
  vId: string,
  x1: string,
  x2: string,
  f1: Face,
  f2: Face,
  towardFar: Vec3,
  profile: Vec3[]
): EndResult | null {
  let chainInF2: boolean;
  if (isRailEdge(model, vId, x1)) chainInF2 = true;
  else if (isRailEdge(model, vId, x2)) chainInF2 = false;
  else return null;

  const railFace = chainInF2 ? f1 : f2;
  const capFace = chainInF2 ? f2 : f1;
  const d0 = chainInF2 ? x1 : x2;
  const c1 = chainInF2 ? x2 : x1;
  const capLoop = loopWithVertex(capFace, vId);
  if (!capLoop) return null;
  const n = capLoop.length;
  const iV = capLoop.indexOf(vId);
  const capDir: 1 | -1 = capLoop[(iV + 1) % n] === c1 ? 1 : capLoop[(iV - 1 + n) % n] === c1 ? -1 : (0 as never);
  if (capDir !== 1 && capDir !== -1) return null;
  const at = (k: number) => capLoop[(((iV + capDir * k) % n) + n) % n];

  const pV = model.vertices.get(vId)!.p;
  const u1 = normalize3(sub3(model.vertices.get(d0)!.p, pV));
  const bevelId = railId(model, vId, d0);
  const chain = [vId];
  const rails = [d0];
  let firstStrip: Face | null = null;
  let beyondFace: Face | null = null;
  let g = '';
  for (let k = 0; k < n - 1; k++) {
    const ci = at(k);
    const cn = at(k + 1);
    const q = faceAcross(model, ci, cn, capFace);
    if (!q) return null;
    const qLoop = loopWithVertex(q, ci);
    if (!qLoop) return null;
    const nb = loopNeighbors(qLoop, ci);
    if (!nb || !nb.includes(rails[k]) || !nb.includes(cn)) return null;
    const nbN = loopNeighbors(qLoop, cn);
    const dn = nbN ? (nbN[0] === ci ? nbN[1] : nbN[0]) : null;
    if (!dn) return null;
    const pCn = model.vertices.get(cn)!.p;
    const railDir = normalize3(sub3(model.vertices.get(dn)!.p, pCn));
    // Only strips of the same bevel continue the chain: their rails share the bevel id. Older
    // rails carry no id, so they also must be shared with the strip across the next cap edge.
    let continues = qLoop.length === 4 && railId(model, cn, dn) === bevelId && dot3(railDir, u1) > 0.999;
    if (continues && bevelId === LEGACY_RAIL) {
      const nextQ = faceAcross(model, cn, at(k + 2), capFace);
      continues = !!nextQ && model.faceUsesEdge(nextQ, cn, dn);
    }
    if (k === 0) {
      if (!continues && qLoop.length !== 4) return null;
      firstStrip = q;
    }
    if (continues) {
      chain.push(cn);
      rails.push(dn);
      continue;
    }
    beyondFace = q;
    g = cn;
    break;
  }
  if (!firstStrip || !beyondFace || chain.length < 2) return null;

  // Only the two faces of the edge and the first strip may touch the end vertex
  if (facesAtVertexExcept(model, vId, f1, f2).length !== 1) return { ok: false, reason: TOO_MANY_FACES };

  // Original corner: the edge line meets the plane of the face beyond the previous bevel
  const nH = normalize3(beyondFace.normal);
  const pH = model.vertices.get(beyondFace.outerLoop[0])!.p;
  const denomC = dot3(nH, towardFar);
  if (Math.abs(denomC) < 1e-6) return null;
  const C = add3(pV, scale3(towardFar, -dot3(nH, sub3(pV, pH)) / denomC));

  // Miter plane: through the corner, containing the third edge (cap ∩ beyond), bisecting u1/u2
  const w = cross3(normalize3(capFace.normal), nH);
  if (len3(w) < 1e-6) return null;
  const wn = normalize3(w);
  const raw = sub3(u1, towardFar);
  const nmRaw = sub3(raw, scale3(wn, dot3(raw, wn)));
  if (len3(nmRaw) < 1e-6) return null;
  const nm = normalize3(nmRaw);
  const du2 = dot3(nm, towardFar);
  const du1 = dot3(nm, u1);
  if (Math.abs(du2) < 0.05 || Math.abs(du1) < 0.05) {
    return { ok: false, reason: 'El ángulo con el bisel existente es demasiado cerrado.' };
  }

  const tooBig = 'La medida es demasiado grande para el bisel existente.';
  const points = profile.map((o) => add3(C, add3(o, scale3(towardFar, -dot3(nm, o) / du2))));
  const moved: Vec3[] = [];
  for (let i = 0; i < chain.length; i++) {
    const pc = model.vertices.get(chain[i])!.p;
    const t = -dot3(nm, sub3(pc, C)) / du1;
    const railLen = dist3(pc, model.vertices.get(rails[i])!.p);
    if (t < -1e-6 || t > railLen - 1e-5) return { ok: false, reason: tooBig };
    moved.push(i === chain.length - 1 ? pc : add3(pc, scale3(u1, t)));
  }

  const seq = chainInF2 ? points : [...points].reverse();
  const last = seq.length - 1;
  const m = chain.length - 1;
  const tol = 1e-6;
  const mergeStart = dist3(seq[0], moved[0]) < tol;
  const mergeEnd = dist3(seq[last], moved[m]) < tol;
  const mergeAll = seq.length === chain.length && seq.every((p, k) => dist3(p, moved[k]) < tol);

  const pG = model.vertices.get(g)!.p;
  const gDir = sub3(pG, moved[m]);
  const tau = dot3(sub3(seq[last], moved[m]), gDir) / dot3(gDir, gDir);
  if (!mergeEnd && tau > 1 - 1e-6) return { ok: false, reason: tooBig };

  if (!mergeAll) {
    const patch = [...moved];
    if (!mergeEnd) patch.push(seq[last]);
    for (let k = last - 1; k >= 1; k--) patch.push(seq[k]);
    if (!mergeStart) patch.push(seq[0]);
    if (!isSimplePolygon(patch, nm)) {
      return {
        ok: false,
        reason:
          'Con esta medida los dos biseles se cruzarían en la esquina. Prueba con la misma medida que el bisel existente o una claramente distinta.',
      };
    }
  }

  return {
    ok: true,
    end: {
      kind: 'miter',
      vId,
      x1,
      x2,
      points,
      seq,
      chainInF2,
      railFace,
      capFace,
      capLoop,
      capDir,
      chain,
      rails,
      moved,
      firstStrip,
      beyondFace,
      g,
      tau,
      mergeStart,
      mergeEnd,
      mergeAll,
    },
  };
}

interface CornerDetect {
  ok: true;
  t: number;
  segments: number;
  round: boolean;
  K: Vec3;
  aBC: Vec3;
  build: (profile: Vec3[]) => CornerEnd | null;
}

/** Point shared by three planes (null if they do not meet in a single point). */
function threePlanePoint(faces: Face[], model: BRepModel): Vec3 | null {
  const n = faces.map((f) => normalize3(f.normal));
  const d = faces.map((f, i) => dot3(n[i], model.vertices.get(f.outerLoop[0])!.p));
  const c23 = cross3(n[1], n[2]);
  const det = dot3(n[0], c23);
  if (Math.abs(det) < 1e-9) return null;
  const sum = add3(add3(scale3(c23, d[0]), scale3(cross3(n[2], n[0]), d[1])), scale3(cross3(n[0], n[1]), d[2]));
  return scale3(sum, 1 / det);
}

/**
 * Recognises an end vertex where two bevels already meet in a merged miter (see CornerEnd).
 * Returns null when the vertex does not have that structure.
 */
function detectCorner(
  model: BRepModel,
  vId: string,
  x1: string,
  x2: string,
  f1: Face,
  f2: Face,
  towardFar: Vec3
): CornerDetect | { ok: false; reason: string } | null {
  const extras = facesAtVertexExcept(model, vId, f1, f2);
  if (extras.length !== 2) return null;
  const s1 = extras.find((f) => model.faceUsesEdge(f, vId, x1));
  const s2 = extras.find((f) => model.faceUsesEdge(f, vId, x2));
  if (!s1 || !s2 || s1.id === s2.id) return null;
  const id1 = railId(model, vId, x1);
  const id2 = railId(model, vId, x2);
  if (!id1 || !id2) return null;

  // Walk up the shared miter, from the end vertex to the face common to both bevels
  const chain = [vId];
  const rails1 = [x1];
  const rails2 = [x2];
  const strips2 = [s2];
  let q1 = s1;
  let q2 = s2;
  let faceA: Face | null = null;
  for (let guard = 0; guard < 130 && !faceA; guard++) {
    const cur = chain[chain.length - 1];
    const l1 = loopWithVertex(q1, cur);
    const l2 = loopWithVertex(q2, cur);
    if (!l1 || !l2 || l1.length !== 4 || l2.length !== 4) return null;
    const nb1 = loopNeighbors(l1, cur)!;
    const nb2 = loopNeighbors(l2, cur)!;
    const next = nb1.find((v) => nb2.includes(v) && v !== rails1[rails1.length - 1] && v !== rails2[rails2.length - 1]);
    if (!next) return null;
    const nn1 = loopNeighbors(l1, next)!;
    const nn2 = loopNeighbors(l2, next)!;
    const d1 = nn1[0] === cur ? nn1[1] : nn1[0];
    const d2 = nn2[0] === cur ? nn2[1] : nn2[0];
    if (railId(model, next, d1) !== id1 || railId(model, next, d2) !== id2) return null;
    chain.push(next);
    rails1.push(d1);
    rails2.push(d2);
    const a1 = faceAcross(model, next, d1, q1);
    const a2 = faceAcross(model, next, d2, q2);
    if (!a1 || !a2) return null;
    if (a1.id === a2.id) {
      faceA = a1;
      break;
    }
    strips2.push(a2);
    q1 = a1;
    q2 = a2;
  }
  if (!faceA) return null;
  chain.reverse();
  rails1.reverse();
  rails2.reverse();
  strips2.reverse();
  const m = chain.length - 1;

  const unsupported = {
    ok: false as const,
    reason: 'Solo se puede rematar una esquina con tres biseles en ángulo recto y con biseles iguales.',
  };
  const K = threePlanePoint([faceA, f1, f2], model);
  if (!K) return unsupported;
  const P = (id: string) => model.vertices.get(id)!.p;
  const pV = P(vId);
  const aAB = normalize3(sub3(P(x1), pV));
  const aAC = normalize3(sub3(P(x2), pV));
  const aBC = towardFar;
  if (Math.abs(dot3(aAB, aAC)) > 1e-3 || Math.abs(dot3(aAB, aBC)) > 1e-3 || Math.abs(dot3(aAC, aBC)) > 1e-3) {
    return unsupported;
  }
  const t = dist3(pV, K);
  const tol = 1e-5 * Math.max(1, t);
  if (dist3(pV, add3(K, scale3(aBC, t))) > tol) return unsupported;
  if (dist3(P(chain[0]), add3(K, add3(scale3(aAB, t), scale3(aAC, t)))) > tol) return unsupported;

  const moved1: Vec3[] = [];
  const dup2: Vec3[] = [];
  for (let k = 0; k <= m; k++) {
    const c = P(chain[k]);
    const mu = t - dot3(sub3(c, K), aAB);
    const nu = t - dot3(sub3(c, K), aAC);
    if (mu < -1e-6 || mu > dist3(c, P(rails1[k])) - 1e-5) return { ok: false, reason: 'La medida es demasiado grande para los biseles existentes.' };
    if (nu < -1e-6 || nu > dist3(c, P(rails2[k])) - 1e-5) return { ok: false, reason: 'La medida es demasiado grande para los biseles existentes.' };
    moved1.push(add3(c, scale3(aAB, mu)));
    dup2.push(add3(c, scale3(aAC, nu)));
  }

  const nSum = add3(add3(normalize3(faceA.normal), normalize3(f1.normal)), normalize3(f2.normal));
  if (len3(nSum) < 0.5) return unsupported;
  const outward = normalize3(nSum);
  const round = m > 1;
  const center = add3(K, scale3(add3(add3(aAB, aAC), aBC), t));

  return {
    ok: true,
    t,
    segments: m,
    round,
    K,
    aBC,
    build: (profile) => {
      const points = profile.map((o) => add3(K, add3(scale3(aBC, t), o)));
      if (dist3(points[0], moved1[m]) > tol || dist3(points[points.length - 1], dup2[m]) > tol) return null;
      if (points.length !== m + 1) return null;
      return {
        kind: 'corner',
        vId,
        x1,
        x2,
        points,
        chain,
        rails2,
        strips2,
        moved1,
        dup2,
        center,
        radius: t,
        round,
        outward,
        material: faceA!,
      };
    },
  };
}

function planEnd(
  model: BRepModel,
  vId: string,
  x1: string,
  x2: string,
  f1: Face,
  f2: Face,
  axis: Vec3,
  towardFar: Vec3,
  profile: Vec3[]
): EndResult {
  return planMiterEnd(model, vId, x1, x2, f1, f2, towardFar, profile) ?? planPlaneEnd(model, vId, x1, x2, f1, f2, axis, profile);
}

function planPlaneEnd(
  model: BRepModel,
  vId: string,
  x1: string,
  x2: string,
  f1: Face,
  f2: Face,
  axis: Vec3,
  profile: Vec3[]
): EndResult {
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
      return { ok: false, reason: TOO_MANY_FACES };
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

  return { ok: true, end: { kind: 'plane', vId, x1, x2, endFace, points } };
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
  const towardA = axis;
  const towardB = scale3(axis, -1);

  // A corner where two bevels already meet forces this bevel to match them
  const cornerA = detectCorner(model, A, r1.ref.xA, r2.ref.xA, f1, f2, towardA);
  const cornerB = detectCorner(model, B, r1.ref.xB, r2.ref.xB, f1, f2, towardB);
  for (const c of [cornerA, cornerB]) if (c && !c.ok) return c;
  const corners = [cornerA, cornerB].filter((c): c is CornerDetect => !!c && c.ok);
  let mode = opts.mode;
  let size = opts.size;
  let segments = Math.max(2, Math.min(64, Math.round(opts.segments ?? DEFAULT_FILLET_SEGMENTS)));
  let adjusted: ChamferPlan['adjusted'];
  if (corners.length > 0) {
    const c = corners[0];
    if (corners.length === 2 && (Math.abs(corners[1].t - c.t) > 1e-6 || corners[1].segments !== c.segments)) {
      return { ok: false, reason: 'Los biseles de las dos esquinas de esta arista son distintos.' };
    }
    const forcedMode: ChamferMode = c.round ? 'round' : 'flat';
    const forcedSize = c.round ? c.t * Math.tan(angle / 2) : c.t;
    const forcedSegments = c.round ? c.segments : segments;
    if (forcedMode !== mode || Math.abs(forcedSize - size) > 1e-9 || (c.round && forcedSegments !== segments)) {
      adjusted = { mode: forcedMode, size: forcedSize, segments: forcedSegments };
    }
    mode = forcedMode;
    size = forcedSize;
    segments = forcedSegments;
  }

  const setback = mode === 'round' ? size / Math.tan(angle / 2) : size;
  const profile = buildProfile(mode, d1, d2, setback, angle, segments);

  const planEndAt = (
    corner: CornerDetect | { ok: false; reason: string } | null,
    v: string,
    x1: string,
    x2: string,
    toward: Vec3
  ): EndResult => {
    if (corner && corner.ok) {
      const end = corner.build(profile);
      return end ? { ok: true, end } : { ok: false, reason: TOO_MANY_FACES };
    }
    return planEnd(model, v, x1, x2, f1, f2, axis, toward, profile);
  };
  const endA = planEndAt(cornerA, A, r1.ref.xA, r2.ref.xA, towardA);
  if (!endA.ok) return endA;
  const endB = planEndAt(cornerB, B, r1.ref.xB, r2.ref.xB, towardB);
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
      mode,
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
      adjusted,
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

function spliceEnd(endFace: Face, end: PlaneEnd, ids: string[]): void {
  for (const loop of [endFace.outerLoop, ...endFace.holes]) {
    const i = loop.indexOf(end.vId);
    if (i < 0) continue;
    const prev = loop[(i - 1 + loop.length) % loop.length];
    const seq = prev === end.x1 ? ids : [...ids].reverse();
    loop.splice(i, 1, ...seq);
    return;
  }
}

/** Replaces, in place, `count` loop entries starting at `start` and walking in `dir`. */
function replaceRun(loop: string[], start: number, dir: 1 | -1, count: number, replacement: string[]): void {
  const n = loop.length;
  const walked: string[] = [];
  for (let k = 0; k < n; k++) walked.push(loop[(((start + dir * k) % n) + n) % n]);
  let next = [...replacement, ...walked.slice(count)];
  if (dir === -1) next = next.reverse();
  loop.length = 0;
  loop.push(...next);
}

interface AppliedEnd {
  /** Profile vertex ids, index 0 on face 1, last on face 2. */
  ids: string[];
  /** Edges that must disappear once the bevel is built. */
  removeEdges: (string | undefined)[];
  /** Extra edges [a, b, flags] to create. */
  addEdges: [string, string, EdgeFlags?][];
  /** Miter patch to create, if any. */
  patch: { loop: string[]; orientBy: Face; c0: string; c1: string; material: Face } | null;
  /** Corner blend faces, oriented along `outward`. */
  blend?: { loops: string[][]; outward: Vec3; material: Face };
}

function applyCornerEnd(model: BRepModel, plan: ChamferPlan, end: CornerEnd): AppliedEnd {
  const { chain, moved1, dup2, points } = end;
  const m = chain.length - 1;
  const seam: EdgeFlags = end.round ? { soft: true, smooth: true } : {};
  const removeEdges: (string | undefined)[] = [];
  const addEdges: [string, string, EdgeFlags?][] = [];

  // The second bevel gets its own copy of the miter vertices
  const dupIds = chain.map((c, k) => (k === 0 ? c : model.createVertex(dup2[k]).id));
  for (let k = 1; k <= m; k++) {
    const old = model.findEdgeBetween(chain[k], end.rails2[k]);
    removeEdges.push(old?.id);
    addEdges.push([dupIds[k], end.rails2[k], { soft: old?.soft, smooth: old?.smooth, bevel: old?.bevel ?? true }]);
  }
  const remap = new Map<string, string>();
  for (let k = 1; k <= m; k++) remap.set(chain[k], dupIds[k]);
  for (const strip of end.strips2) {
    for (const loop of [strip.outerLoop, ...strip.holes]) {
      for (let i = 0; i < loop.length; i++) loop[i] = remap.get(loop[i]) ?? loop[i];
    }
  }
  replaceInLoop(plan.ref2.loop, end.vId, dupIds[m]);

  // The first bevel keeps the original vertices, trimmed back to the setback plane
  for (let k = 1; k <= m; k++) model.vertices.get(chain[k])!.p = { ...moved1[k] };
  for (let k = 0; k < m; k++) {
    const e = model.findEdgeBetween(chain[k], chain[k + 1]);
    if (e) {
      e.soft = seam.soft;
      e.smooth = seam.smooth;
    }
    addEdges.push([dupIds[k], dupIds[k + 1], seam]);
  }

  // Near profile of the new bevel: its ends are the trimmed ends of the two existing bevels
  const last = points.length - 1;
  const ids = points.map((p, j) => (j === 0 ? chain[m] : j === last ? dupIds[m] : model.createVertex(p).id));

  // Rows of the blend from the common corner point down to the new profile
  const rows: string[][] = [[chain[0]]];
  for (let k = 1; k < m; k++) {
    const row = [chain[k]];
    const u = normalize3(sub3(moved1[k], end.center));
    const v = normalize3(sub3(dup2[k], end.center));
    const phi = Math.acos(Math.max(-1, Math.min(1, dot3(u, v))));
    const sinPhi = Math.sin(phi);
    for (let j = 1; j < k; j++) {
      const sj = j / k;
      const dir =
        sinPhi > 1e-9
          ? add3(scale3(u, Math.sin((1 - sj) * phi) / sinPhi), scale3(v, Math.sin(sj * phi) / sinPhi))
          : u;
      row.push(model.createVertex(add3(end.center, scale3(normalize3(dir), end.radius))).id);
    }
    row.push(dupIds[k]);
    rows.push(row);
  }
  rows.push(ids);

  const loops: string[][] = [];
  for (let k = 1; k <= m; k++) {
    const up = rows[k - 1];
    const down = rows[k];
    for (let j = 0; j < k; j++) loops.push([up[j], down[j], down[j + 1]]);
    for (let j = 0; j < k - 1; j++) loops.push([up[j], down[j + 1], up[j + 1]]);
  }
  for (const loop of loops) {
    for (let i = 0; i < 3; i++) addEdges.push([loop[i], loop[(i + 1) % 3], seam]);
  }

  return { ids, removeEdges, addEdges, patch: null, blend: { loops, outward: end.outward, material: end.material } };
}

function applyPlaneEnd(model: BRepModel, plan: ChamferPlan, end: PlaneEnd): AppliedEnd {
  const ids = end.points.map((p) => model.createVertex(p).id);
  const last = ids.length - 1;
  replaceInLoop(plan.ref1.loop, end.vId, ids[0]);
  replaceInLoop(plan.ref2.loop, end.vId, ids[last]);
  if (end.endFace) spliceEnd(end.endFace, end, ids);
  return {
    ids,
    removeEdges: [model.findEdgeBetween(end.vId, end.x1)?.id, model.findEdgeBetween(end.vId, end.x2)?.id],
    addEdges: [
      [ids[0], end.x1],
      [ids[last], end.x2],
    ],
    patch: null,
  };
}

function applyMiterEnd(model: BRepModel, end: MiterEnd): AppliedEnd {
  const { chain, seq, moved } = end;
  const last = seq.length - 1;
  const m = chain.length - 1;

  // Profile vertices in chain order, reusing the trimmed chain where they coincide
  const seqIds = seq.map((p, k) => {
    if (end.mergeAll) return chain[k];
    if (k === 0 && end.mergeStart) return chain[0];
    if (k === last && end.mergeEnd) return chain[m];
    return model.createVertex(p).id;
  });

  // Trim the previous bevel back to the miter plane
  for (let i = 0; i < m; i++) model.vertices.get(chain[i])!.p = { ...moved[i] };

  const removeEdges: (string | undefined)[] = [];
  const addEdges: [string, string][] = [];

  // Rail face: the end vertex stays (moved); the new profile starts next to it
  if (!end.mergeStart) {
    const loop = loopWithVertex(end.railFace, end.vId)!;
    const i = loop.indexOf(end.vId);
    const prev = loop[(i - 1 + loop.length) % loop.length];
    const d0 = end.rails[0];
    loop.splice(i, 1, ...(prev === d0 ? [end.vId, seqIds[0]] : [seqIds[0], end.vId]));
    addEdges.push([end.vId, seqIds[0]]);
  }

  // Cap face: the previous profile leaves the cap, replaced by the new tangent point
  const cm = chain[m];
  const sLast = seqIds[last];
  let capReplacement: string[];
  if (end.mergeEnd) capReplacement = [cm];
  else if (end.tau > 0) capReplacement = [sLast];
  else capReplacement = [sLast, cm];
  replaceRun(end.capLoop, end.capLoop.indexOf(end.vId), end.capDir, m + 1, capReplacement);

  if (!end.mergeEnd) {
    addEdges.push([sLast, cm]);
    if (end.tau > 0) {
      // The new tangent point splits the edge shared by the cap and the face beyond
      const hLoop = loopWithVertex(end.beyondFace, cm)!;
      const i = hLoop.indexOf(cm);
      const n = hLoop.length;
      if (hLoop[(i + 1) % n] === end.g) hLoop.splice(i + 1, 0, sLast);
      else hLoop.splice(i, 0, sLast);
      removeEdges.push(model.findEdgeBetween(cm, end.g)?.id);
      addEdges.push([end.g, sLast]);
    }
  }

  let patch: AppliedEnd['patch'] = null;
  if (!end.mergeAll) {
    const loop = [...chain];
    if (!end.mergeEnd) loop.push(sLast);
    for (let k = last - 1; k >= 1; k--) loop.push(seqIds[k]);
    if (!end.mergeStart) loop.push(seqIds[0]);
    patch = { loop, orientBy: end.firstStrip, c0: chain[0], c1: chain[1], material: end.railFace };
  }

  return { ids: end.chainInF2 ? seqIds : [...seqIds].reverse(), removeEdges, addEdges, patch };
}

/**
 * Bevels the edge shared by two faces, either with a flat chamfer or a rounded fillet.
 * Ends that meet a previous bevel are joined to it with a miter.
 * Returns the ids of the new bevel faces.
 */
export function executeChamfer(
  model: BRepModel,
  edgeId: string,
  opts: ChamferOptions
): { success: boolean; reason?: string; faceIds: string[]; adjusted?: ChamferPlan['adjusted'] } {
  const res = planChamfer(model, edgeId, opts);
  if (!res.ok) return { success: false, reason: res.reason, faceIds: [] };
  const plan = res.plan;
  const group = model.getGroupForEntity({ edgeId });
  const round = plan.mode === 'round';
  const bevelId = `bv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const ends = [plan.endA, plan.endB].map((end) =>
    end.kind === 'plane'
      ? applyPlaneEnd(model, plan, end)
      : end.kind === 'miter'
        ? applyMiterEnd(model, end)
        : applyCornerEnd(model, plan, end)
  );
  const idsA = ends[0].ids;
  const idsB = ends[1].ids;
  const last = idsA.length - 1;

  model.edges.delete(edgeId);
  for (const end of ends) for (const id of end.removeEdges) if (id) model.edges.delete(id);

  const newEdgeIds: string[] = [];
  const addEdge = (a: string, b: string, flags: EdgeFlags = {}) => {
    if (a === b) return;
    newEdgeIds.push(model.ensureEdgeBetween(a, b, flags).id);
  };
  for (const end of ends) for (const [a, b, flags] of end.addEdges) addEdge(a, b, flags);
  for (let k = 0; k <= last; k++) {
    const inner = k > 0 && k < last;
    addEdge(idsA[k], idsB[k], { soft: round, smooth: round && inner, bevel: bevelId });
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

  // Miter patches close the gap between two bevels of different size
  for (const end of ends) {
    if (!end.patch) continue;
    const { loop, orientBy, c0, c1, material } = end.patch;
    const ref = loopWithVertex(orientBy, c0);
    const i = ref ? ref.indexOf(c0) : -1;
    const sameWay = !!ref && ref[(i + 1) % ref.length] === c1;
    // Neighbouring faces must traverse their shared edge in opposite directions
    if (sameWay) loop.reverse();
    for (let k = 0; k < loop.length; k++) addEdge(loop[k], loop[(k + 1) % loop.length]);
    const n = computePolygonNormal(loop.map((id) => model.vertices.get(id)!.p));
    faceIds.push(model.createFace(loop, n, material.frontMaterial, material.backMaterial).id);
  }

  // Corner blends
  for (const end of ends) {
    if (!end.blend) continue;
    const { loops, outward, material } = end.blend;
    for (const loop of loops) {
      let n = computePolygonNormal(loop.map((id) => model.vertices.get(id)!.p));
      if (dot3(n, outward) < 0) {
        loop.reverse();
        n = scale3(n, -1);
      }
      faceIds.push(model.createFace(loop, n, material.frontMaterial, material.backMaterial).id);
    }
  }

  if (group) {
    for (const id of newEdgeIds) if (!group.edgeIds.includes(id)) group.edgeIds.push(id);
    for (const id of faceIds) group.faceIds.push(id);
  }

  model.cleanupUnusedVertices();
  model.pruneGroups();
  return { success: true, faceIds, adjusted: plan.adjusted };
}
