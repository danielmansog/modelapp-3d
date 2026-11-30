import { BRepModel } from './model';
import { Face, Plane, Vec2, Vec3 } from './types';
import {
  EPS,
  add3,
  computePolygonArea3D,
  computePolygonNormal,
  cross3,
  dist3,
  dot3,
  interiorPointOfPolygon2D,
  len3,
  lerp3,
  normalize3,
  planeBasis,
  planeFromPointNormal,
  pointInFace2D,
  pointOnPolygonBoundary2D,
  projectTo2D,
  scale3,
  signedDistToPlane,
  sub3,
} from './math';
import { extractPlanarFaces } from './dcel';

export type IntersectScope = 'selection' | 'context' | 'model';

export interface IntersectFacesOptions {
  scope: IntersectScope;
  /** Caras seleccionadas (obligatorio para `selection` y `context`). */
  selectedFaces?: Set<string>;
}

export interface IntersectFacesResult {
  scope: IntersectScope;
  /** Caras originales que participaron en el cálculo. */
  inputFaces: number;
  /** Pares de caras comprobados. */
  pairsTested: number;
  /** Tramos de intersección únicos encontrados. */
  segments: number;
  /** Aristas netas nuevas (incluye las creadas al dividir aristas existentes). */
  createdEdges: number;
  /** Caras netas nuevas. */
  createdFaces: number;
  /** Caras originales que se dividieron en varias caras. */
  splitFaces: number;
}

interface BBox3 {
  min: Vec3;
  max: Vec3;
}

interface Line3 {
  point: Vec3;
  dir: Vec3;
}

interface FaceSnapshot {
  id: string;
  plane: Plane;
  normal: Vec3;
  outer: Vec3[];
  holes: Vec3[][];
  outer2D: Vec2[];
  holes2D: Vec2[][];
  basis: { origin: Vec3; u: Vec3; v: Vec3 };
  bbox: BBox3;
}

interface Segment {
  a: Vec3;
  b: Vec3;
}

function cross2(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

function sub2(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

function dot2(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

function bboxOf(points: Vec3[]): BBox3 {
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of points) {
    if (p.x < min.x) min.x = p.x;
    if (p.y < min.y) min.y = p.y;
    if (p.z < min.z) min.z = p.z;
    if (p.x > max.x) max.x = p.x;
    if (p.y > max.y) max.y = p.y;
    if (p.z > max.z) max.z = p.z;
  }
  return { min, max };
}

function bboxesOverlap(a: BBox3, b: BBox3, tol = EPS * 10): boolean {
  return (
    a.min.x <= b.max.x + tol &&
    a.max.x >= b.min.x - tol &&
    a.min.y <= b.max.y + tol &&
    a.max.y >= b.min.y - tol &&
    a.min.z <= b.max.z + tol &&
    a.max.z >= b.min.z - tol
  );
}

function faceGroupMap(model: BRepModel): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const id of model.faces.keys()) map.set(id, null);
  for (const group of model.groups.values()) {
    for (const faceId of group.faceIds) {
      if (map.has(faceId)) map.set(faceId, group.id);
    }
  }
  return map;
}

function edgeGroupMap(model: BRepModel): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const id of model.edges.keys()) map.set(id, null);
  for (const group of model.groups.values()) {
    for (const edgeId of group.edgeIds) {
      if (map.has(edgeId)) map.set(edgeId, group.id);
    }
  }
  return map;
}

function snapshotFace(model: BRepModel, face: Face): FaceSnapshot | null {
  const outer = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (outer.length < 3 || outer.length !== face.outerLoop.length) return null;
  const holes = face.holes.map(
    (hole) => hole.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[]
  );
  if (holes.some((hole, i) => hole.length !== face.holes[i].length || hole.length < 3)) {
    return null;
  }

  const normal = normalize3(face.normal);
  if (len3(normal) < 0.5) return null;
  const basis = planeBasis(normal);
  const origin = outer[0];
  const outer2D = outer.map((p) => projectTo2D(p, origin, basis.u, basis.v));
  const holes2D = holes.map((hole) =>
    hole.map((p) => projectTo2D(p, origin, basis.u, basis.v))
  );
  const allPoints = [...outer, ...holes.flat()];

  return {
    id: face.id,
    plane: planeFromPointNormal(origin, normal),
    normal,
    outer,
    holes,
    outer2D,
    holes2D,
    basis: { origin, u: basis.u, v: basis.v },
    bbox: bboxOf(allPoints),
  };
}

/** Recta de intersección de dos planos no paralelos. */
function planeIntersectionLine(a: Plane, b: Plane): Line3 | null {
  const dirCross = cross3(a.normal, b.normal);
  const length = len3(dirCross);
  if (length < 1e-7) return null;
  const dir = scale3(dirCross, 1 / length);

  const c = dot3(a.normal, b.normal);
  const denom = 1 - c * c;
  if (denom < 1e-12) return null;
  const beta = (a.d * c - b.d) / denom;
  const alpha = -a.d - c * beta;
  const point = add3(scale3(a.normal, alpha), scale3(b.normal, beta));
  return { point, dir };
}

function pointAt(line: Line3, t: number): Vec3 {
  return add3(line.point, scale3(line.dir, t));
}

function sortedUnique(values: number[]): number[] {
  values.sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of values) {
    if (result.length === 0 || value - result[result.length - 1] > 1e-7) {
      result.push(value);
    }
  }
  return result;
}

/**
 * Tramos de la recta `line` que quedan dentro del contorno de la cara (incluidos sus huecos).
 * Devuelve intervalos [t0, t1] sobre la recta.
 */
function crossSectionIntervals(face: FaceSnapshot, line: Line3): [number, number][] {
  const { origin, u, v } = face.basis;
  const p2 = projectTo2D(line.point, origin, u, v);
  const d2 = { x: dot3(line.dir, u), y: dot3(line.dir, v) };
  const dLenSq = dot2(d2, d2);
  if (dLenSq < 1e-14) return [];

  const ts: number[] = [];

  const collectRing = (ring: Vec2[]) => {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const e = sub2(b, a);
      const den = cross2(d2, e);

      // Si la recta pasa por un vértice, ese punto también parte los intervalos.
      if (Math.abs(cross2(sub2(a, p2), d2)) <= 1e-7 * Math.sqrt(dLenSq)) {
        ts.push(dot2(sub2(a, p2), d2) / dLenSq);
      }

      if (Math.abs(den) <= 1e-10) {
        // Arista paralela a la recta: si es colineal, sus extremos delimitan un tramo.
        if (Math.abs(cross2(sub2(a, p2), e)) <= 1e-7 * Math.sqrt(dLenSq * dot2(e, e))) {
          ts.push(dot2(sub2(a, p2), d2) / dLenSq);
          ts.push(dot2(sub2(b, p2), d2) / dLenSq);
        }
        continue;
      }

      const t = cross2(sub2(a, p2), e) / den;
      const s = cross2(sub2(a, p2), d2) / den;
      if (s >= -1e-7 && s <= 1 + 1e-7) {
        ts.push(t);
      }
    }
  };

  collectRing(face.outer2D);
  for (const hole of face.holes2D) collectRing(hole);

  const sortedTs = sortedUnique(ts);
  if (sortedTs.length < 2) return [];

  const result: [number, number][] = [];
  for (let i = 0; i + 1 < sortedTs.length; i++) {
    const t0 = sortedTs[i];
    const t1 = sortedTs[i + 1];
    if (t1 - t0 <= EPS) continue;
    const mid = { x: p2.x + ((t0 + t1) * 0.5) * d2.x, y: p2.y + ((t0 + t1) * 0.5) * d2.y };
    if (pointInFace2D(mid, face.outer2D, face.holes2D)) {
      result.push([t0, t1]);
    }
  }
  return mergeIntervals(result);
}

function mergeIntervals(intervals: [number, number][]): [number, number][] {
  if (intervals.length < 2) return intervals;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const last = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur[0] <= last[1] + EPS) {
      last[1] = Math.max(last[1], cur[1]);
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

function intersectIntervalSets(
  a: [number, number][],
  b: [number, number][]
): [number, number][] {
  const result: [number, number][] = [];
  for (const [a0, a1] of a) {
    for (const [b0, b1] of b) {
      const lo = Math.max(a0, b0);
      const hi = Math.min(a1, b1);
      if (hi - lo > EPS) result.push([lo, hi]);
    }
  }
  return mergeIntervals(result);
}

/**
 * Recorta un segmento (que ya está en el plano de la cara) a la región interior de la cara.
 * Devuelve los tramos interiores como segmentos 3D.
 */
function clipSegmentToFace(a: Vec3, b: Vec3, face: FaceSnapshot): Segment[] {
  const { origin, u, v } = face.basis;
  const a2 = projectTo2D(a, origin, u, v);
  const b2 = projectTo2D(b, origin, u, v);
  const d = sub2(b2, a2);
  const dLenSq = dot2(d, d);
  if (dLenSq < 1e-14) return [];

  const ts: number[] = [0, 1];

  const collectRing = (ring: Vec2[]) => {
    for (let i = 0; i < ring.length; i++) {
      const e0 = ring[i];
      const e1 = ring[(i + 1) % ring.length];
      const e = sub2(e1, e0);
      const den = cross2(d, e);
      if (Math.abs(den) > 1e-10) {
        const t = cross2(sub2(e0, a2), e) / den;
        const s = cross2(sub2(e0, a2), d) / den;
        if (t >= -1e-7 && t <= 1 + 1e-7 && s >= -1e-7 && s <= 1 + 1e-7) {
          ts.push(Math.max(0, Math.min(1, t)));
        }
      } else if (Math.abs(cross2(sub2(e0, a2), d)) <= 1e-7 * Math.sqrt(dLenSq)) {
        // Arista colineal con el segmento: sus extremos delimitan el solape.
        for (const q of [e0, e1]) {
          const t = dot2(sub2(q, a2), d) / dLenSq;
          if (t >= -1e-7 && t <= 1 + 1e-7) {
            ts.push(Math.max(0, Math.min(1, t)));
          }
        }
      }
    }
  };

  collectRing(face.outer2D);
  for (const hole of face.holes2D) collectRing(hole);

  const sortedTs = sortedUnique(ts);
  const result: Segment[] = [];
  for (let i = 0; i + 1 < sortedTs.length; i++) {
    const t0 = sortedTs[i];
    const t1 = sortedTs[i + 1];
    if (t1 - t0 <= 1e-7) continue;
    const mid = { x: a2.x + ((t0 + t1) * 0.5) * d.x, y: a2.y + ((t0 + t1) * 0.5) * d.y };
    if (pointInFace2D(mid, face.outer2D, face.holes2D)) {
      result.push({ a: lerp3(a, b, t0), b: lerp3(a, b, t1) });
    }
  }
  return result;
}

/**
 * El tramo ya es un borde de la cara: sus dos extremos son vértices de la cara y su punto medio
 * cae sobre el contorno. En mallas (caras vecinas que comparten aristas) casi todos los tramos son
 * así; añadirlos no cambia nada y obligaría a recalcular la división de cada cara.
 */
function segmentIsFaceBoundary(face: FaceSnapshot, segment: Segment): boolean {
  const tol = EPS * 10;
  const rings = [face.outer, ...face.holes];
  const isVertex = (p: Vec3) => rings.some((ring) => ring.some((q) => dist3(p, q) <= tol));
  if (!isVertex(segment.a) || !isVertex(segment.b)) return false;
  const { origin, u, v } = face.basis;
  const mid2D = projectTo2D(scale3(add3(segment.a, segment.b), 0.5), origin, u, v);
  return (
    pointOnPolygonBoundary2D(mid2D, face.outer2D, tol) ||
    face.holes2D.some((hole) => pointOnPolygonBoundary2D(mid2D, hole, tol))
  );
}

function quantizedPointKey(p: Vec3): string {
  const q = (value: number) => Math.round(value * 10000);
  return `${q(p.x)},${q(p.y)},${q(p.z)}`;
}

function segmentKey(a: Vec3, b: Vec3): string {
  const ka = quantizedPointKey(a);
  const kb = quantizedPointKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function loopsEqual(a: Face, extracted: { outerLoop: string[]; holes: string[][] }): boolean {
  const loopKey = (loop: string[]) => [...loop].sort().join(',');
  if (loopKey(a.outerLoop) !== loopKey(extracted.outerLoop)) return false;
  if (a.holes.length !== extracted.holes.length) return false;
  const aHoles = a.holes.map(loopKey).sort();
  const bHoles = extracted.holes.map(loopKey).sort();
  return aHoles.every((key, i) => key === bHoles[i]);
}

/**
 * Divide una cara usando las aristas del mismo contexto (objeto) que caen dentro de ella.
 * No toca caras coplanares vecinas: extrae los ciclos mínimos sólo de la región de `faceId`.
 */
/**
 * Aristas y vértices del contexto `groupId` que pueden tocar los tramos de una cara: las de su
 * contorno y las que caen en su volumen envolvente. Una sola pasada por el modelo; después
 * `addEdge` y la división de la cara trabajan sólo con este conjunto local.
 */
function collectNearbyEntities(
  model: BRepModel,
  face: Face,
  groupId: string | null,
  edgeContext: (edgeId: string) => string | null
): { edgeIds: Set<string>; vertexIds: Set<string> } {
  const loopVerts = new Set<string>([face.outerLoop, ...face.holes].flat());
  const points = Array.from(loopVerts, (id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  const box = bboxOf(points);
  const tol = EPS * 10;
  const inBox = (p: Vec3) =>
    p.x >= box.min.x - tol && p.x <= box.max.x + tol &&
    p.y >= box.min.y - tol && p.y <= box.max.y + tol &&
    p.z >= box.min.z - tol && p.z <= box.max.z + tol;
  const edgeIds = new Set<string>();
  const vertexIds = new Set<string>(loopVerts);
  for (const edge of model.edges.values()) {
    const boundary = loopVerts.has(edge.v1) && loopVerts.has(edge.v2);
    if (!boundary) {
      const p1 = model.vertices.get(edge.v1)?.p;
      const p2 = model.vertices.get(edge.v2)?.p;
      if (!p1 || !p2 || !inBox(p1) || !inBox(p2)) continue;
      if (edgeContext(edge.id) !== groupId) continue;
    }
    edgeIds.add(edge.id);
    vertexIds.add(edge.v1);
    vertexIds.add(edge.v2);
  }
  return { edgeIds, vertexIds };
}

function splitFaceWithContextEdges(
  model: BRepModel,
  faceId: string,
  groupId: string | null,
  candidateEdgeIds: Set<string>
): boolean {
  const face = model.faces.get(faceId);
  if (!face) return false;

  const normal = normalize3(face.normal);
  const outerPts = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (outerPts.length < 3 || outerPts.length !== face.outerLoop.length) return false;
  const holesPts = face.holes.map(
    (hole) => hole.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[]
  );
  if (holesPts.some((hole, i) => hole.length !== face.holes[i].length)) return false;

  const plane = planeFromPointNormal(outerPts[0], normal);
  const planeBase = planeBasis(normal);
  const basis = { origin: outerPts[0], u: planeBase.u, v: planeBase.v };
  const outer2D = outerPts.map((p) => projectTo2D(p, basis.origin, basis.u, basis.v));
  const holes2D = holesPts.map((hole) =>
    hole.map((p) => projectTo2D(p, basis.origin, basis.u, basis.v))
  );

  const vertices2D = new Map<string, Vec2>();
  const edgeInputs: { id: string; v1: string; v2: string }[] = [];
  const usedEdgeIds = new Set<string>();

  // Aristas del contorno (por par de vértices) y candidatas interiores, del conjunto local.
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const boundaryEdgeByKey = new Map<string, string>();
  const interiorCandidates: { id: string; v1: string; v2: string; p1: Vec3; p2: Vec3 }[] = [];
  for (const id of candidateEdgeIds) {
    const edge = model.edges.get(id);
    if (!edge) continue;
    const p1 = model.vertices.get(edge.v1)?.p;
    const p2 = model.vertices.get(edge.v2)?.p;
    if (!p1 || !p2) continue;
    boundaryEdgeByKey.set(pairKey(edge.v1, edge.v2), edge.id);
    interiorCandidates.push({ id: edge.id, v1: edge.v1, v2: edge.v2, p1, p2 });
  }

  const registerEdge = (v1: string, v2: string, edgeId?: string) => {
    if (v1 === v2) return;
    const p1 = model.vertices.get(v1)?.p;
    const p2 = model.vertices.get(v2)?.p;
    if (!p1 || !p2) return;
    vertices2D.set(v1, projectTo2D(p1, basis.origin, basis.u, basis.v));
    vertices2D.set(v2, projectTo2D(p2, basis.origin, basis.u, basis.v));
    let id = edgeId ?? boundaryEdgeByKey.get(pairKey(v1, v2));
    if (!id) {
      let edge = model.findEdgeBetween(v1, v2);
      if (!edge) {
        edge = model.ensureEdgeBetween(v1, v2);
        if (groupId) {
          const group = model.groups.get(groupId);
          if (group && !group.edgeIds.includes(edge.id)) group.edgeIds.push(edge.id);
        }
      }
      id = edge.id;
    }
    usedEdgeIds.add(id);
    edgeInputs.push({ id, v1, v2 });
  };

  const registerLoop = (loop: string[]) => {
    for (let i = 0; i < loop.length; i++) {
      registerEdge(loop[i], loop[(i + 1) % loop.length]);
    }
  };

  registerLoop(face.outerLoop);
  for (const hole of face.holes) registerLoop(hole);

  // Aristas del mismo contexto que caen estrictamente dentro de la región de la cara.
  const boundaryOnHole = (p: Vec2) =>
    pointOnPolygonBoundary2D(p, outer2D) || holes2D.some((hole) => pointOnPolygonBoundary2D(p, hole));

  for (const edge of interiorCandidates) {
    if (usedEdgeIds.has(edge.id)) continue;
    const { p1, p2 } = edge;
    if (
      Math.abs(signedDistToPlane(p1, plane)) > EPS * 10 ||
      Math.abs(signedDistToPlane(p2, plane)) > EPS * 10
    ) {
      continue;
    }
    const mid = scale3(add3(p1, p2), 0.5);
    const mid2D = projectTo2D(mid, basis.origin, basis.u, basis.v);
    if (!pointInFace2D(mid2D, outer2D, holes2D)) continue;
    if (boundaryOnHole(mid2D)) continue;
    registerEdge(edge.v1, edge.v2, edge.id);
  }

  const extracted = extractPlanarFaces(vertices2D, edgeInputs);
  if (extracted.length === 0) return false;

  const pieces = extracted.filter((piece) => {
    if (piece.area <= 1e-12) return false;
    const pieceOuter = piece.outerLoop.map((id) => vertices2D.get(id)!).filter(Boolean);
    const pieceHoles = piece.holes
      .map((hole) => hole.map((id) => vertices2D.get(id)!).filter(Boolean))
      .filter((hole) => hole.length >= 3);
    if (pieceOuter.length < 3) return false;
    const sample = interiorPointOfPolygon2D(pieceOuter, pieceHoles);
    return pointInFace2D(sample, outer2D, holes2D);
  });

  if (pieces.length === 0) return false;
  if (pieces.length === 1 && loopsEqual(face, pieces[0])) return false;

  const originalArea = computePolygonArea3D(outerPts, holesPts);
  const piecesArea = pieces.reduce((sum, piece) => sum + piece.area, 0);
  if (Math.abs(piecesArea - originalArea) > Math.max(1e-12, originalArea * 1e-3)) {
    return false;
  }

  const frontMaterial = face.frontMaterial;
  const backMaterial = face.backMaterial;
  const group = groupId ? model.groups.get(groupId) : null;
  if (group) group.faceIds = group.faceIds.filter((id) => id !== faceId);
  model.faces.delete(faceId);

  for (const piece of pieces) {
    let outerLoop = [...piece.outerLoop];
    let holes = piece.holes.map((hole) => [...hole]);
    const piecePts = outerLoop.map((id) => model.vertices.get(id)!.p);
    if (dot3(computePolygonNormal(piecePts), normal) < 0) {
      outerLoop = outerLoop.reverse();
      holes = holes.map((hole) => hole.reverse());
    }
    const newFace = model.createFace(outerLoop, normal, frontMaterial, backMaterial);
    newFace.holes = holes;
    if (group) group.faceIds.push(newFace.id);
  }

  return true;
}

/**
 * Intersección de caras (Intersect Faces de SketchUp).
 *
 * Calcula las intersecciones entre caras y añade las aristas resultantes, dividiendo las caras
 * afectadas. También imprime los contornos de caras coplanares solapadas. Respeta los objetos:
 * cada grupo recibe sus propias aristas y vértices, de modo que se pueden seguir moviendo por
 * separado. No recorta ni elimina geometría: sólo crea aristas y caras, como la herramienta
 * original; después se pueden borrar los trozos sobrantes.
 */
export function intersectFaces(
  model: BRepModel,
  options: IntersectFacesOptions
): IntersectFacesResult {
  const groups = faceGroupMap(model);
  const selected = new Set(
    Array.from(options.selectedFaces || []).filter((id) => model.faces.has(id))
  );

  const snapshots: FaceSnapshot[] = [];
  for (const face of model.faces.values()) {
    const snapshot = snapshotFace(model, face);
    if (snapshot) snapshots.push(snapshot);
  }
  const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));

  let inputFaces = 0;
  const pairs: [FaceSnapshot, FaceSnapshot][] = [];

  const candidates =
    options.scope === 'selection'
      ? snapshots.filter((snapshot) => selected.has(snapshot.id))
      : snapshots;
  if (options.scope === 'model') inputFaces = snapshots.length;
  else if (options.scope === 'selection') inputFaces = candidates.length;
  else inputFaces = selected.size;

  // Barrido por X: sólo se comparan caras cuyos volúmenes envolventes se solapan.
  const sorted = [...candidates].sort((a, b) => a.bbox.min.x - b.bbox.min.x);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.bbox.min.x > a.bbox.max.x + EPS * 10) break;
      if (options.scope === 'context' && selected.has(a.id) === selected.has(b.id)) continue;
      if (!bboxesOverlap(a.bbox, b.bbox)) continue;
      pairs.push([a, b]);
    }
  }

  const segmentsByFace = new Map<string, Segment[]>();
  const segmentKeys = new Map<string, Set<string>>();
  const addSegment = (faceId: string, segment: Segment) => {
    if (dist3(segment.a, segment.b) <= EPS * 2) return;
    const snapshot = byId.get(faceId);
    if (!snapshot || segmentIsFaceBoundary(snapshot, segment)) return;
    const key = segmentKey(segment.a, segment.b);
    let keys = segmentKeys.get(faceId);
    if (!keys) {
      keys = new Set();
      segmentKeys.set(faceId, keys);
    }
    if (keys.has(key)) return;
    keys.add(key);
    let list = segmentsByFace.get(faceId);
    if (!list) {
      list = [];
      segmentsByFace.set(faceId, list);
    }
    list.push(segment);
  };

  for (const [a, b] of pairs) {
    if (!bboxesOverlap(a.bbox, b.bbox)) continue;

    const parallel = len3(cross3(a.normal, b.normal)) < 1e-7;
    if (parallel) {
      // Caras coplanares: imprimir los contornos de una sobre la otra.
      if (Math.abs(signedDistToPlane(b.outer[0], a.plane)) > EPS * 10) continue;
      const imprint = (source: FaceSnapshot, target: FaceSnapshot) => {
        const sourceLoops = [source.outer, ...source.holes];
        for (const loop of sourceLoops) {
          for (let i = 0; i < loop.length; i++) {
            const p1 = loop[i];
            const p2 = loop[(i + 1) % loop.length];
            for (const piece of clipSegmentToFace(p1, p2, target)) {
              addSegment(target.id, piece);
            }
          }
        }
      };
      imprint(a, b);
      imprint(b, a);
      continue;
    }

    const line = planeIntersectionLine(a.plane, b.plane);
    if (!line) continue;
    const aIntervals = crossSectionIntervals(a, line);
    if (aIntervals.length === 0) continue;
    const bIntervals = crossSectionIntervals(b, line);
    if (bIntervals.length === 0) continue;

    for (const [t0, t1] of intersectIntervalSets(aIntervals, bIntervals)) {
      const segment = { a: pointAt(line, t0), b: pointAt(line, t1) };
      addSegment(a.id, segment);
      addSegment(b.id, segment);
    }
  }

  const initialEdgeCount = model.edges.size;
  const initialFaceCount = model.faces.size;
  let splitFaces = 0;

  // Contexto de cada arista: el mapa se calcula una vez y las aristas nuevas se anotan al
  // crearlas; sólo las que aparezcan por otra vía (divisiones) se buscan en los grupos.
  const edgeContexts = edgeGroupMap(model);
  const edgeContext = (edgeId: string): string | null => {
    let context = edgeContexts.get(edgeId);
    if (context === undefined) {
      context = model.getEdgeGroupId(edgeId);
      edgeContexts.set(edgeId, context);
    }
    return context;
  };

  for (const [faceId, segments] of segmentsByFace.entries()) {
    if (!model.faces.has(faceId)) continue;
    const groupId = groups.get(faceId) ?? null;
    const nearby = collectNearbyEntities(model, model.faces.get(faceId)!, groupId, edgeContext);
    for (const segment of segments) {
      model.addEdge(segment.a, segment.b, { autoFace: false, contextGroupId: groupId, nearby });
    }
    for (const id of nearby.edgeIds) {
      if (!edgeContexts.has(id)) edgeContexts.set(id, groupId);
    }
    if (splitFaceWithContextEdges(model, faceId, groupId, nearby.edgeIds)) splitFaces++;
  }

  model.pruneGroups();
  model.pruneCurves();

  return {
    scope: options.scope,
    inputFaces,
    pairsTested: pairs.length,
    segments: Array.from(segmentsByFace.values()).reduce((sum, list) => sum + list.length, 0),
    createdEdges: Math.max(0, model.edges.size - initialEdgeCount),
    createdFaces: Math.max(0, model.faces.size - initialFaceCount),
    splitFaces,
  };
}
