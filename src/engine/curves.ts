import { BRepModel } from './model';
import { Curve, Edge, Face, Vec3 } from './types';
import { add3, computePolygonNormal, cross3, dot3, len3, normalize3, scale3, sub3 } from './math';

export const MAX_CURVE_SEGMENTS = 360;

export function minCurveSegments(kind: Curve['kind']): number {
  return kind === 'circle' ? 3 : 2;
}

/** Base del plano de la curva: `u` = dirección inicial, `v` = 90° más en sentido antihorario. */
export function curveBasis(c: Pick<Curve, 'normal' | 'startDir'>): { u: Vec3; v: Vec3 } {
  const u = normalize3(c.startDir);
  return { u, v: normalize3(cross3(c.normal, u)) };
}

/** Puntos de la curva: `segments` en un círculo, `segments + 1` (con ambos extremos) en un arco. */
export function curvePoints(c: Omit<Curve, 'id'>, segments = c.segments): Vec3[] {
  const { u, v } = curveBasis(c);
  const closed = c.kind === 'circle';
  const count = closed ? segments : segments + 1;
  const pts: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const ang = (i / segments) * c.sweep;
    pts.push(add3(c.center, add3(scale3(u, Math.cos(ang) * c.radius), scale3(v, Math.sin(ang) * c.radius))));
  }
  return pts;
}

export interface CurveLayout {
  curve: Curve;
  /** Vértices en orden de ángulo creciente (en un arco, del extremo inicial al final). */
  vertexIds: string[];
  edgeIds: string[];
  closed: boolean;
}

/**
 * Comprueba que las aristas marcadas con la curva siguen formando el círculo o arco que describe
 * (mismo número de segmentos, vértices sobre la circunferencia y encadenados). Devuelve `null`
 * si la curva se ha cortado, deformado o le faltan aristas: entonces se trata como aristas sueltas.
 */
export function getCurveLayout(model: BRepModel, curveId: string): CurveLayout | null {
  const curve = model.curves.get(curveId);
  if (!curve) return null;
  const edges: Edge[] = [];
  for (const e of model.edges.values()) if (e.curveId === curveId) edges.push(e);
  if (edges.length !== curve.segments) return null;

  const closed = curve.kind === 'circle';
  const vertexSet = new Set<string>();
  const edgeKeys = new Set<string>();
  for (const e of edges) {
    vertexSet.add(e.v1);
    vertexSet.add(e.v2);
    edgeKeys.add(e.v1 < e.v2 ? `${e.v1}:${e.v2}` : `${e.v2}:${e.v1}`);
  }
  if (vertexSet.size !== (closed ? curve.segments : curve.segments + 1)) return null;

  const { u, v } = curveBasis(curve);
  const tol = 1e-5 * Math.max(1, curve.radius);
  const TWO_PI = Math.PI * 2;
  const withAngle: { id: string; a: number }[] = [];
  for (const id of vertexSet) {
    const p = model.vertices.get(id)?.p;
    if (!p) return null;
    const rel = sub3(p, curve.center);
    const h = dot3(rel, curve.normal);
    if (Math.abs(h) > tol) return null;
    const inPlane = sub3(rel, scale3(curve.normal, h));
    if (Math.abs(len3(inPlane) - curve.radius) > tol) return null;
    let a = Math.atan2(dot3(inPlane, v), dot3(inPlane, u));
    if (a < 0) a += TWO_PI;
    if (a > TWO_PI - 1e-6) a -= TWO_PI;
    withAngle.push({ id, a });
  }
  withAngle.sort((x, y) => x.a - y.a);
  if (!closed) {
    const angTol = 1e-4;
    if (Math.abs(withAngle[0].a) > angTol) return null;
    if (Math.abs(withAngle[withAngle.length - 1].a - curve.sweep) > angTol) return null;
  }
  const vertexIds = withAngle.map((w) => w.id);
  const links = closed ? vertexIds.length : vertexIds.length - 1;
  for (let i = 0; i < links; i++) {
    const a = vertexIds[i];
    const b = vertexIds[(i + 1) % vertexIds.length];
    if (!edgeKeys.has(a < b ? `${a}:${b}` : `${b}:${a}`)) return null;
  }
  return { curve, vertexIds, edgeIds: edges.map((e) => e.id), closed };
}

/** Curva válida a la que pertenece la arista, o `null`. */
export function findCurveForEdge(model: BRepModel, edgeId: string): CurveLayout | null {
  const e = model.edges.get(edgeId);
  if (!e?.curveId) return null;
  return getCurveLayout(model, e.curveId);
}

/**
 * Registra una curva para las aristas recién dibujadas. Solo se crea si son exactamente los
 * `segments` tramos esperados (si el trazo cortó otra geometría, se queda en aristas sueltas).
 */
export function attachCurve(model: BRepModel, data: Omit<Curve, 'id'>, edges: Edge[]): Curve | null {
  if (edges.length !== data.segments) return null;
  if (edges.some((e) => model.edges.get(e.id) !== e)) return null;
  const curve = model.addCurve(data);
  for (const e of edges) e.curveId = curve.id;
  if (!getCurveLayout(model, curve.id)) {
    removeCurve(model, curve.id);
    return null;
  }
  return curve;
}

/** Elimina la curva y deja sus aristas como aristas normales. */
export function removeCurve(model: BRepModel, curveId: string): void {
  for (const e of model.edges.values()) if (e.curveId === curveId) delete e.curveId;
  model.curves.delete(curveId);
}

export type CurveSegmentsResult = { ok: true; edgeIds: string[] } | { ok: false; error: string };

const fail = (error: string): CurveSegmentsResult => ({ ok: false, error });
const MSG_NOT_SIMPLE =
  'La curva tiene otras líneas unidas o forma parte de una pieza que no es una extrusión simple: no se puede regenerar.';
const MSG_SHARED = 'La curva comparte vértices con otra geometría y no se puede regenerar.';

const edgeKey = (a: string, b: string): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * Sustituye la secuencia `oldIds` de una curva dentro de un bucle de cara por `newIds`,
 * conservando el sentido del bucle. En un arco, los extremos son los mismos en ambas listas.
 */
function rewriteCurveLoop(loop: string[], oldIds: string[], newIds: string[], closed: boolean): string[] | null {
  if (closed) {
    const oldSet = new Set(oldIds);
    if (loop.length !== oldIds.length || !loop.every((id) => oldSet.has(id))) return null;
    const i0 = loop.indexOf(oldIds[0]);
    const forward = loop[(i0 + 1) % loop.length] === oldIds[1];
    return forward ? [...newIds] : [newIds[0], ...newIds.slice(1).reverse()];
  }
  const i0 = loop.indexOf(oldIds[0]);
  if (i0 < 0) return null;
  let rot = [...loop.slice(i0), ...loop.slice(0, i0)];
  let forward: boolean;
  if (rot[1] === oldIds[1]) forward = true;
  else if (rot[rot.length - 1] === oldIds[1]) forward = false;
  else return null;
  if (!forward) rot = [rot[0], ...rot.slice(1).reverse()];
  for (let k = 0; k < oldIds.length; k++) if (rot[k] !== oldIds[k]) return null;
  const out = [...newIds, ...rot.slice(oldIds.length)];
  return forward ? out : [out[0], ...out.slice(1).reverse()];
}

/** Extrusión simple de una curva (Empujar/Tirar de un círculo, polígono o arco). */
interface CurveExtrusion {
  offset: Vec3;
  /** Vértices de la copia desplazada de la curva, en el mismo orden que los de la curva. */
  twinIds: string[];
  /** Cara lateral (cuadrilátero) de cada segmento i, entre los vértices i e i+1. */
  sideFaces: Face[];
  /** Las caras laterales recorren la curva en su mismo sentido (vértice i → i+1). */
  forward: boolean;
}

/**
 * Reconoce si la curva se ha extruido una vez: cada vértice unido por una arista a su copia
 * desplazada un mismo vector, la copia encadenada y una cara lateral de 4 vértices por segmento.
 * Devuelve `null` si no hay ninguna línea más unida a los vértices de la curva, o 'invalid' si las
 * hay pero no forman esa estructura.
 */
function detectExtrusion(
  model: BRepModel,
  layout: CurveLayout,
  replaced: Set<string>,
  incident: Map<string, Edge[]>,
  edgeByKey: Map<string, Edge>
): CurveExtrusion | null | 'invalid' {
  const { vertexIds: A, edgeIds, closed, curve } = layout;
  const curveEdges = new Set(edgeIds);
  const pos = (id: string) => model.vertices.get(id)!.p;
  const other = (e: Edge, id: string) => (e.v1 === id ? e.v2 : e.v1);
  const foreign = (id: string) => (incident.get(id) ?? []).filter((e) => !curveEdges.has(e.id));

  const replacedList = A.filter((id) => replaced.has(id));
  if (replacedList.every((id) => foreign(id).length === 0)) return null;

  const tol = 1e-5 * Math.max(1, curve.radius);
  const first = foreign(replacedList[0]);
  if (first.length !== 1) return 'invalid';
  const offset = sub3(pos(other(first[0], replacedList[0])), pos(replacedList[0]));
  if (len3(offset) < tol) return 'invalid';

  const twinIds: string[] = [];
  for (const a of A) {
    const candidates = foreign(a);
    if (replaced.has(a) && candidates.length !== 1) return 'invalid';
    const target = add3(pos(a), offset);
    const match = candidates.find((e) => len3(sub3(pos(other(e, a)), target)) < tol);
    if (!match) return 'invalid';
    twinIds.push(other(match, a));
  }

  const links = closed ? A.length : A.length - 1;
  for (let i = 0; i < links; i++) {
    if (!edgeByKey.has(edgeKey(twinIds[i], twinIds[(i + 1) % A.length]))) return 'invalid';
  }

  const quadByKey = new Map<string, Face>();
  for (const f of model.faces.values()) {
    if (f.outerLoop.length === 4 && f.holes.length === 0) quadByKey.set([...f.outerLoop].sort().join('|'), f);
  }
  const sideFaces: Face[] = [];
  let forward: boolean | null = null;
  for (let i = 0; i < links; i++) {
    const j = (i + 1) % A.length;
    const face = quadByKey.get([A[i], A[j], twinIds[j], twinIds[i]].sort().join('|'));
    if (!face) return 'invalid';
    const k = face.outerLoop.indexOf(A[i]);
    const fwd = face.outerLoop[(k + 1) % 4] === A[j];
    if (forward === null) forward = fwd;
    else if (forward !== fwd) return 'invalid';
    sideFaces.push(face);
  }
  return { offset, twinIds, sideFaces, forward: forward ?? true };
}

/**
 * Regenera la curva con otro número de segmentos. Sustituye sus vértices (en un arco, solo los
 * intermedios; los extremos se conservan) en las aristas y en los bucles de las caras coplanarias.
 * Si la curva se extruyó una vez (cilindro, prisma, pieza en D…), regenera también su copia
 * desplazada, las aristas que las unen y las caras laterales. Si la geometría no encaja en esos
 * casos, no cambia nada y devuelve el motivo.
 */
export function setCurveSegments(model: BRepModel, curveId: string, segments: number): CurveSegmentsResult {
  const layout = getCurveLayout(model, curveId);
  if (!layout) return fail('Esta curva ya no es un círculo ni un arco (se ha cortado o deformado).');
  const { curve, vertexIds: A, edgeIds: oldEdgeIds, closed } = layout;
  const min = minCurveSegments(curve.kind);
  const n = Math.round(segments);
  if (!Number.isFinite(n) || n < min || n > MAX_CURVE_SEGMENTS) {
    return fail(`El número de segmentos debe estar entre ${min} y ${MAX_CURVE_SEGMENTS}.`);
  }
  if (n === curve.segments) return { ok: true, edgeIds: oldEdgeIds };

  const interior = <T>(ids: T[]): T[] => (closed ? ids : ids.slice(1, -1));
  const replacedA = new Set(interior(A));

  const incident = new Map<string, Edge[]>();
  const edgeByKey = new Map<string, Edge>();
  for (const e of model.edges.values()) {
    edgeByKey.set(edgeKey(e.v1, e.v2), e);
    for (const v of [e.v1, e.v2]) {
      const list = incident.get(v);
      if (list) list.push(e);
      else incident.set(v, [e]);
    }
  }

  const ext = detectExtrusion(model, layout, replacedA, incident, edgeByKey);
  if (ext === 'invalid') return fail(MSG_NOT_SIMPLE);
  const B = ext ? ext.twinIds : [];
  const replacedB = new Set(ext ? interior(B) : []);
  const links = closed ? A.length : A.length - 1;
  const sideIds = new Set(ext ? ext.sideFaces.map((f) => f.id) : []);

  // Aristas antiguas de la extrusión: anillo de la copia y uniones de los vértices sustituidos.
  const ringEdges: Edge[] = [];
  const verticalEdges: Edge[] = [];
  if (ext) {
    for (let i = 0; i < links; i++) ringEdges.push(edgeByKey.get(edgeKey(B[i], B[(i + 1) % B.length]))!);
    A.forEach((a, i) => {
      if (replacedA.has(a)) verticalEdges.push(edgeByKey.get(edgeKey(a, B[i]))!);
    });
    // La copia no puede tener más líneas unidas (p. ej. una segunda extrusión encima).
    const allowed = new Set([...ringEdges, ...verticalEdges].map((e) => e.id));
    for (const b of replacedB) {
      if ((incident.get(b) ?? []).some((e) => !allowed.has(e.id))) return fail(MSG_NOT_SIMPLE);
    }
  }

  // Validación previa (sin modificar nada): caras coplanarias con la curva o con su copia.
  const tol = 1e-5 * Math.max(1, curve.radius);
  const coplanarWith = (face: Face, origin: Vec3): boolean => {
    if (Math.abs(dot3(normalize3(face.normal), curve.normal)) < 1 - 1e-6) return false;
    const p0 = model.vertices.get(face.outerLoop[0])?.p;
    return !!p0 && Math.abs(dot3(sub3(p0, origin), curve.normal)) < tol;
  };
  const placeholder = (ids: string[], tag: string): string[] => {
    const fresh = (count: number) => Array.from({ length: count }, (_, i) => `__${tag}${i}`);
    return closed ? fresh(n) : [ids[0], ...fresh(n - 1), ids[ids.length - 1]];
  };
  const phA = placeholder(A, 'a');
  const phB = ext ? placeholder(B, 'b') : [];
  const twinOrigin = ext ? add3(curve.center, ext.offset) : curve.center;
  const loopsA: { face: Face; hole: number }[] = [];
  const loopsB: { face: Face; hole: number }[] = [];
  for (const face of model.faces.values()) {
    if (sideIds.has(face.id)) continue;
    const loops = [face.outerLoop, ...face.holes];
    for (let idx = 0; idx < loops.length; idx++) {
      const touchesA = loops[idx].some((id) => replacedA.has(id));
      const touchesB = loops[idx].some((id) => replacedB.has(id));
      if (!touchesA && !touchesB) continue;
      if (touchesA && touchesB) return fail(MSG_NOT_SIMPLE);
      const [origin, oldIds, ph, target] = touchesA
        ? [curve.center, A, phA, loopsA]
        : [twinOrigin, B, phB, loopsB];
      if (!coplanarWith(face, origin)) return fail(MSG_NOT_SIMPLE);
      if (!rewriteCurveLoop(loops[idx], oldIds, ph, closed)) return fail(MSG_SHARED);
      target.push({ face, hole: idx - 1 });
    }
  }

  // Regeneración.
  const newPts = curvePoints(curve, n);
  const fresh = (pts: Vec3[]) => pts.map((p) => model.createVertex(p).id);
  const newA = closed ? fresh(newPts) : [A[0], ...fresh(newPts.slice(1, -1)), A[A.length - 1]];
  let newB: string[] = [];
  if (ext) {
    const shifted = newPts.map((p) => add3(p, ext.offset));
    newB = closed ? fresh(shifted) : [B[0], ...fresh(shifted.slice(1, -1)), B[B.length - 1]];
  }
  const applyLoops = (list: { face: Face; hole: number }[], oldIds: string[], newIds: string[]) => {
    for (const { face, hole } of list) {
      if (hole < 0) face.outerLoop = rewriteCurveLoop(face.outerLoop, oldIds, newIds, closed)!;
      else face.holes[hole] = rewriteCurveLoop(face.holes[hole], oldIds, newIds, closed)!;
    }
  };
  applyLoops(loopsA, A, newA);
  if (ext) applyLoops(loopsB, B, newB);

  const flagsOf = (e: Edge | undefined) => ({ soft: e?.soft, smooth: e?.smooth });
  const curveFlags = flagsOf(model.edges.get(oldEdgeIds[0]));
  const ringFlags = flagsOf(ringEdges[0]);
  const vertFlags = flagsOf(verticalEdges[0]);
  const ringCurveId =
    ringEdges[0]?.curveId && ringEdges[0].curveId !== curve.id && model.curves.has(ringEdges[0].curveId)
      ? ringEdges[0].curveId
      : null;
  const group = model.getGroupForEntity({ edgeId: oldEdgeIds[0] });
  const sideGroup = ext ? model.getGroupForEntity({ faceId: ext.sideFaces[0].id }) : null;

  const removedEdgeIds = new Set([...oldEdgeIds, ...ringEdges.map((e) => e.id), ...verticalEdges.map((e) => e.id)]);
  for (const id of removedEdgeIds) model.edges.delete(id);
  for (const id of sideIds) model.faces.delete(id);

  const len = newA.length;
  const newCurveEdgeIds: string[] = [];
  const createdEdgeIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const e = model.ensureEdgeBetween(newA[i], newA[(i + 1) % len], curveFlags);
    e.curveId = curve.id;
    newCurveEdgeIds.push(e.id);
  }
  createdEdgeIds.push(...newCurveEdgeIds);

  const newSideIds: string[] = [];
  if (ext) {
    const side = ext.sideFaces[0];
    for (let i = 0; i < n; i++) {
      const e = model.ensureEdgeBetween(newB[i], newB[(i + 1) % len], ringFlags);
      if (ringCurveId) e.curveId = ringCurveId;
      createdEdgeIds.push(e.id);
    }
    for (let i = 0; i < len; i++) {
      if (!closed && (i === 0 || i === len - 1)) continue;
      createdEdgeIds.push(model.ensureEdgeBetween(newA[i], newB[i], vertFlags).id);
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % len;
      const loop = ext.forward ? [newA[i], newA[j], newB[j], newB[i]] : [newA[i], newB[i], newB[j], newA[j]];
      const pts = loop.map((id) => model.vertices.get(id)!.p);
      const face = model.createFace(loop, computePolygonNormal(pts), side.frontMaterial, side.backMaterial);
      newSideIds.push(face.id);
    }
    if (ringCurveId) model.curves.get(ringCurveId)!.segments = n;
  }
  curve.segments = n;

  if (group) group.edgeIds = group.edgeIds.filter((id) => !removedEdgeIds.has(id)).concat(createdEdgeIds);
  if (sideGroup) sideGroup.faceIds = sideGroup.faceIds.filter((id) => !sideIds.has(id)).concat(newSideIds);

  model.cleanupUnusedVertices();
  model.pruneGroups();
  return { ok: true, edgeIds: newCurveEdgeIds };
}

/**
 * Aplica una transformación afín a la definición de una curva. Devuelve `null` si deja de ser
 * circular (p. ej. un escalado no uniforme en su plano la convierte en óvalo).
 */
export function transformCurveData(
  c: Curve,
  transformPoint: (p: Vec3) => Vec3
): Pick<Curve, 'center' | 'normal' | 'startDir' | 'radius'> | null {
  const { u, v } = curveBasis(c);
  const center = transformPoint(c.center);
  const a = sub3(transformPoint(add3(c.center, scale3(u, c.radius))), center);
  const b = sub3(transformPoint(add3(c.center, scale3(v, c.radius))), center);
  const la = len3(a);
  const lb = len3(b);
  if (la < 1e-9 || lb < 1e-9) return null;
  const tol = 1e-6 * Math.max(1, la, lb);
  if (Math.abs(la - lb) > tol || Math.abs(dot3(a, b)) > tol * Math.max(la, lb)) return null;
  return { center, normal: normalize3(cross3(a, b)), startDir: normalize3(a), radius: la };
}

/**
 * Antes de mover los vértices `vertIds` con `transformPoint`, actualiza las curvas que se mueven
 * enteras para que sigan siendo válidas. Las que dejan de ser circulares pasan a aristas sueltas.
 */
export function transformCurves(
  model: BRepModel,
  vertIds: Set<string>,
  transformPoint: (p: Vec3) => Vec3
): void {
  for (const curve of Array.from(model.curves.values())) {
    const layout = getCurveLayout(model, curve.id);
    if (!layout || !layout.vertexIds.every((id) => vertIds.has(id))) continue;
    const data = transformCurveData(curve, transformPoint);
    if (data) Object.assign(curve, data);
    else removeCurve(model, curve.id);
  }
}

/** Curvas válidas cuyas aristas están todas seleccionadas. */
export function getSelectedCurves(model: BRepModel, selection: { edges: Set<string> }): CurveLayout[] {
  if (model.curves.size === 0 || selection.edges.size === 0) return [];
  const ids = new Set<string>();
  for (const eid of selection.edges) {
    const cid = model.edges.get(eid)?.curveId;
    if (cid) ids.add(cid);
  }
  const out: CurveLayout[] = [];
  for (const cid of ids) {
    const layout = getCurveLayout(model, cid);
    if (layout && layout.edgeIds.every((eid) => selection.edges.has(eid))) out.push(layout);
  }
  return out;
}
