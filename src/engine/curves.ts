import { BRepModel } from './model';
import { Curve, Edge, Face, Vec3 } from './types';
import { add3, cross3, dot3, len3, normalize3, scale3, sub3 } from './math';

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

/**
 * Regenera la curva con otro número de segmentos. Sustituye sus vértices (en un arco, solo los
 * intermedios; los extremos se conservan) en las aristas y en los bucles de las caras que la usan.
 * Solo funciona con curvas planas: si alguna cara que la toca no es coplanaria (curva extruida) o
 * hay otras líneas unidas a sus vértices, no cambia nada y devuelve el motivo.
 */
export function setCurveSegments(model: BRepModel, curveId: string, segments: number): CurveSegmentsResult {
  const layout = getCurveLayout(model, curveId);
  if (!layout) {
    return { ok: false, error: 'Esta curva ya no es un círculo ni un arco (se ha cortado o deformado).' };
  }
  const { curve, vertexIds: oldIds, edgeIds: oldEdgeIds, closed } = layout;
  const min = minCurveSegments(curve.kind);
  const n = Math.round(segments);
  if (!Number.isFinite(n) || n < min || n > MAX_CURVE_SEGMENTS) {
    return { ok: false, error: `El número de segmentos debe estar entre ${min} y ${MAX_CURVE_SEGMENTS}.` };
  }
  if (n === curve.segments) return { ok: true, edgeIds: oldEdgeIds };

  const oldSet = new Set(oldIds);
  const oldEdgeSet = new Set(oldEdgeIds);
  const replacedSet = new Set(closed ? oldIds : oldIds.slice(1, -1));

  /** Sustituye la secuencia de la curva en un bucle, conservando su sentido. */
  const rewriteLoop = (loop: string[], newIds: string[]): string[] | null => {
    if (closed) {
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
  };

  // Validación previa (sin modificar nada): caras coplanarias y bucles reconocibles.
  const loopsToRewrite: { face: Face; hole: number }[] = [];
  const placeholder = closed
    ? Array.from({ length: n }, (_, i) => `__new${i}`)
    : [oldIds[0], ...Array.from({ length: n - 1 }, (_, i) => `__new${i}`), oldIds[oldIds.length - 1]];
  for (const face of model.faces.values()) {
    const loops = [face.outerLoop, ...face.holes];
    for (let idx = 0; idx < loops.length; idx++) {
      if (!loops[idx].some((id) => replacedSet.has(id))) continue;
      const aligned = Math.abs(dot3(normalize3(face.normal), curve.normal)) > 1 - 1e-6;
      const p0 = model.vertices.get(face.outerLoop[0])?.p;
      const coplanar = aligned && p0 && Math.abs(dot3(sub3(p0, curve.center), curve.normal)) < 1e-5 * Math.max(1, curve.radius);
      if (!coplanar) {
        return {
          ok: false,
          error: 'La curva ya forma parte de una superficie extruida: cambia los segmentos antes de extruirla.',
        };
      }
      if (!rewriteLoop(loops[idx], placeholder)) {
        return { ok: false, error: 'La curva comparte vértices con otra geometría y no se puede regenerar.' };
      }
      loopsToRewrite.push({ face, hole: idx - 1 });
    }
  }

  for (const e of model.edges.values()) {
    if (oldEdgeSet.has(e.id)) continue;
    if (replacedSet.has(e.v1) || replacedSet.has(e.v2)) {
      return {
        ok: false,
        error: 'Hay líneas unidas a los vértices de la curva: bórralas antes de cambiar los segmentos.',
      };
    }
  }

  // Regeneración.
  const newPts = curvePoints(curve, n);
  const newIds = closed
    ? newPts.map((p) => model.createVertex(p).id)
    : [oldIds[0], ...newPts.slice(1, -1).map((p) => model.createVertex(p).id), oldIds[oldIds.length - 1]];

  for (const { face, hole } of loopsToRewrite) {
    if (hole < 0) face.outerLoop = rewriteLoop(face.outerLoop, newIds)!;
    else face.holes[hole] = rewriteLoop(face.holes[hole], newIds)!;
  }

  const sample = model.edges.get(oldEdgeIds[0])!;
  const flags = { soft: sample.soft, smooth: sample.smooth };
  const group = model.getGroupForEntity({ edgeId: oldEdgeIds[0] });
  for (const id of oldEdgeIds) model.edges.delete(id);

  const newEdgeIds: string[] = [];
  for (let i = 0; i < n; i++) {
    const e = model.ensureEdgeBetween(newIds[i], newIds[(i + 1) % newIds.length], flags);
    e.curveId = curve.id;
    newEdgeIds.push(e.id);
  }
  curve.segments = n;
  if (group) group.edgeIds = group.edgeIds.filter((id) => !oldEdgeSet.has(id)).concat(newEdgeIds);

  model.cleanupUnusedVertices();
  model.pruneGroups();
  return { ok: true, edgeIds: newEdgeIds };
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
