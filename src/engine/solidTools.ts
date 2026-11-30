import { BRepModel } from './model';
import { Face, SelectionState, Vec3 } from './types';
import {
  EPS,
  add3,
  computePolygonArea3D,
  cross3,
  dist3,
  dot3,
  interiorPointOfPolygon2D,
  len3,
  normalize3,
  planeBasis,
  projectTo2D,
  scale3,
  sub3,
  unprojectFrom2D,
} from './math';
import { triangulateFace } from './triangulate';
import { intersectFaces } from './intersect';

export type SolidOperation = 'union' | 'subtract' | 'trim' | 'intersect' | 'split';

export interface SolidToolsRequest {
  operation: SolidOperation;
  /** Objetos seleccionados. Para `union` se usan todos; en el resto, target y cutter. */
  groupIds: string[];
  /** Objeto que se conserva (restar/recortar). */
  targetGroupId?: string;
  /** Objeto cortador (restar/recortar). */
  cutterGroupId?: string;
}

export interface SolidToolsResult {
  ok: boolean;
  error?: string;
  /** Objetos nuevos que sustituyen a los originales. */
  resultGroupIds: string[];
  message?: string;
  volume?: number;
}

interface ResultPolygon {
  points: Vec3[];
  holes: Vec3[][];
  frontMaterial: string;
  backMaterial: string;
  normal: Vec3;
}

interface BBox3 {
  min: Vec3;
  max: Vec3;
}

interface SolidTester {
  groupId: string;
  triangles: [Vec3, Vec3, Vec3][];
  bbox: BBox3;
}

interface ResultPiece {
  name: string;
  polygons: ResultPolygon[];
}

const QUANT = 10000;

function quantize(value: number): number {
  return Math.round(value * QUANT);
}

function pointKey(p: Vec3): string {
  return `${quantize(p.x)},${quantize(p.y)},${quantize(p.z)}`;
}

function facePoints(model: BRepModel, face: Face): { outer: Vec3[]; holes: Vec3[][] } | null {
  const outer = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (outer.length < 3 || outer.length !== face.outerLoop.length) return null;
  const holes = face.holes.map(
    (loop) => loop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[]
  );
  if (holes.some((hole, i) => hole.length !== face.holes[i].length || hole.length < 3)) {
    return null;
  }
  return { outer, holes };
}

function polygonFromFace(model: BRepModel, face: Face): ResultPolygon | null {
  const loops = facePoints(model, face);
  if (!loops) return null;
  return {
    points: loops.outer,
    holes: loops.holes,
    frontMaterial: face.frontMaterial,
    backMaterial: face.backMaterial,
    normal: normalize3(face.normal),
  };
}

function reversePolygon(polygon: ResultPolygon): ResultPolygon {
  return {
    points: [...polygon.points].reverse(),
    holes: polygon.holes.map((hole) => [...hole].reverse()),
    frontMaterial: polygon.backMaterial,
    backMaterial: polygon.frontMaterial,
    normal: scale3(polygon.normal, -1),
  };
}

function loopKey(points: Vec3[]): string {
  const keys = points.map(pointKey);
  if (keys.length === 0) return '';
  let best = keys.join('|');
  for (let i = 1; i < keys.length; i++) {
    const rotated = [...keys.slice(i), ...keys.slice(0, i)].join('|');
    if (rotated < best) best = rotated;
  }
  return best;
}

function polygonKey(polygon: ResultPolygon): string {
  const normalKey = `${quantize(polygon.normal.x)},${quantize(polygon.normal.y)},${quantize(polygon.normal.z)}`;
  const holes = polygon.holes.map(loopKey).sort();
  return `${normalKey}|${loopKey(polygon.points)}|${holes.join(';')}`;
}

function dedupePolygons(polygons: ResultPolygon[]): ResultPolygon[] {
  const seen = new Set<string>();
  const result: ResultPolygon[] = [];
  for (const polygon of polygons) {
    const key = polygonKey(polygon);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(polygon);
  }
  return result;
}

function directedLoopKey(a: Vec3, b: Vec3): string {
  return `${pointKey(a)}>${pointKey(b)}`;
}

function polygonVolume(polygon: ResultPolygon): number {
  const normal = normalize3(polygon.normal);
  if (len3(normal) < 0.5) return 0;
  const area = computePolygonArea3D(polygon.points, polygon.holes);
  return (dot3(polygon.points[0], normal) * area) / 3;
}

function polygonsVolume(polygons: ResultPolygon[]): number {
  return polygons.reduce((sum, polygon) => sum + polygonVolume(polygon), 0);
}

/** Comprueba que los polígonos, soldados por coordenadas, forman una superficie cerrada. */
export function validateResultPolygons(polygons: ResultPolygon[]): {
  closed: boolean;
  volume: number;
  error?: string;
} {
  if (polygons.length === 0) return { closed: false, volume: 0, error: 'El resultado está vacío.' };
  const directed = new Set<string>();
  for (const polygon of polygons) {
    for (const loop of [polygon.points, ...polygon.holes]) {
      if (loop.length < 3) return { closed: false, volume: 0, error: 'Hay una cara degenerada.' };
      for (let i = 0; i < loop.length; i++) {
        const key = directedLoopKey(loop[i], loop[(i + 1) % loop.length]);
        if (directed.has(key)) {
          return { closed: false, volume: 0, error: 'Hay aristas duplicadas en el resultado.' };
        }
        directed.add(key);
      }
    }
  }
  for (const key of directed) {
    const [a, b] = key.split('>');
    if (!directed.has(`${b}>${a}`)) {
      return { closed: false, volume: 0, error: 'La superficie del resultado está abierta.' };
    }
  }
  const volume = polygonsVolume(polygons);
  if (volume <= EPS) {
    return { closed: false, volume, error: 'El resultado no encierra volumen.' };
  }
  return { closed: true, volume };
}

/** Volumen con signo de un objeto cerrado (positivo si las normales apuntan hacia fuera). */
export function groupSolidVolume(model: BRepModel, groupId: string): number {
  const group = model.groups.get(groupId);
  if (!group) return 0;
  let volume = 0;
  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    const p = model.vertices.get(face.outerLoop[0])?.p;
    if (!p) continue;
    volume += (dot3(p, face.normal) * model.computeFaceArea(faceId)) / 3;
  }
  return volume;
}

/** Un objeto es un sólido cerrado si cada arista dirigida tiene exactamente su opuesta. */
export function isClosedSolid(model: BRepModel, groupId: string): boolean {
  const group = model.groups.get(groupId);
  if (!group || group.faceIds.length === 0) return false;
  const directed = new Set<string>();
  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    for (const loop of [face.outerLoop, ...face.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const key = `${loop[i]}>${loop[(i + 1) % loop.length]}`;
        if (directed.has(key)) return false;
        directed.add(key);
      }
    }
  }
  for (const key of directed) {
    const [a, b] = key.split('>');
    if (!directed.has(`${b}>${a}`)) return false;
  }
  return groupSolidVolume(model, groupId) > EPS;
}

function bboxOfPoints(points: Vec3[]): BBox3 {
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

function pointInBox(p: Vec3, box: BBox3, margin: number): boolean {
  return (
    p.x >= box.min.x - margin &&
    p.x <= box.max.x + margin &&
    p.y >= box.min.y - margin &&
    p.y <= box.max.y + margin &&
    p.z >= box.min.z - margin &&
    p.z <= box.max.z + margin
  );
}

function signedSolidAngle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const va = normalize3(sub3(a, p));
  const vb = normalize3(sub3(b, p));
  const vc = normalize3(sub3(c, p));
  const numerator = dot3(va, cross3(vb, vc));
  const denominator = 1 + dot3(va, vb) + dot3(vb, vc) + dot3(vc, va);
  return 2 * Math.atan2(numerator, denominator);
}

function buildSolidTester(model: BRepModel, groupId: string): SolidTester | null {
  const group = model.groups.get(groupId);
  if (!group) return null;
  const triangles: [Vec3, Vec3, Vec3][] = [];
  const points: Vec3[] = [];

  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    const tri = triangulateFace(model, face);
    if (!tri) return null;
    for (let i = 0; i + 2 < tri.indices.length; i += 3) {
      let a = tri.positions[tri.indices[i]];
      let b = tri.positions[tri.indices[i + 1]];
      let c = tri.positions[tri.indices[i + 2]];
      if (!a || !b || !c) continue;
      const normal = cross3(sub3(b, a), sub3(c, a));
      if (len3(normal) <= 1e-12) continue;
      if (dot3(normal, face.normal) < 0) {
        const tmp = b;
        b = c;
        c = tmp;
      }
      triangles.push([a, b, c]);
      points.push(a, b, c);
    }
  }

  if (triangles.length === 0) return null;
  return { groupId, triangles, bbox: bboxOfPoints(points) };
}

function pointInSolid(p: Vec3, tester: SolidTester, offset: number): boolean {
  if (!pointInBox(p, tester.bbox, offset * 2)) return false;
  let angle = 0;
  for (const [a, b, c] of tester.triangles) {
    angle += signedSolidAngle(p, a, b, c);
  }
  return Math.abs(angle) > 2 * Math.PI;
}

function classificationOffset(model: BRepModel): number {
  const bbox = model.getBoundingBox();
  if (!bbox) return 1e-5;
  const diagonal = dist3(bbox.max, bbox.min);
  return Math.max(1e-5, Math.min(1e-3, diagonal * 1e-5));
}

/**
 * Punto interior de la cara desplazado a un lado de su plano.
 * `side = 1` mira hacia el exterior del sólido; `side = -1`, hacia su interior.
 */
function faceOffsetPoint(
  model: BRepModel,
  face: Face,
  side: 1 | -1,
  offset: number
): Vec3 | null {
  const loops = facePoints(model, face);
  if (!loops) return null;
  const normal = normalize3(face.normal);
  if (len3(normal) < 0.5) return null;
  const basis = planeBasis(normal);
  const origin = loops.outer[0];
  const outer2D = loops.outer.map((p) => projectTo2D(p, origin, basis.u, basis.v));
  const holes2D = loops.holes.map((hole) =>
    hole.map((p) => projectTo2D(p, origin, basis.u, basis.v))
  );
  const sample2D = interiorPointOfPolygon2D(outer2D, holes2D);
  const sample = unprojectFrom2D(sample2D, origin, basis.u, basis.v);
  return add3(sample, scale3(normal, offset * side));
}

function unionName(groups: { name: string }[], fallback: string): string {
  if (groups.length === 0) return fallback;
  if (groups.length === 1) return groups[0].name;
  if (groups.length === 2) return `${groups[0].name} + ${groups[1].name}`;
  return `${fallback} (${groups.length} objetos)`;
}

/**
 * Operaciones de sólidos sobre objetos cerrados.
 *
 * Reproduce Unión/Envolvente exterior, Restar, Recortar, Intersecar y Dividir de SketchUp.
 * El cálculo se hace sobre una copia del modelo; sólo si el resultado es una superficie
 * cerrada y con volumen se aplica al modelo real (con vuelta atrás si algo falla).
 */
export function executeSolidTools(model: BRepModel, request: SolidToolsRequest): SolidToolsResult {
  const operation = request.operation;
  const requestedIds = Array.from(new Set(request.groupIds || []));
  const groupIds = requestedIds.filter((id) => model.groups.has(id));

  const targetId =
    operation === 'subtract' || operation === 'trim'
      ? request.targetGroupId || groupIds[0]
      : groupIds[0];
  const cutterId =
    operation === 'subtract' || operation === 'trim'
      ? request.cutterGroupId || groupIds[1]
      : groupIds[1];

  if (operation === 'union') {
    if (groupIds.length < 2) {
      return { ok: false, error: 'Selecciona al menos dos objetos para unirlos.', resultGroupIds: [] };
    }
  } else {
    if (!targetId || !cutterId || targetId === cutterId || !model.groups.has(targetId) || !model.groups.has(cutterId)) {
      return {
        ok: false,
        error: 'Selecciona dos objetos distintos para esta operación.',
        resultGroupIds: [],
      };
    }
  }

  const involvedIds = operation === 'union' ? groupIds : [targetId, cutterId];
  for (const groupId of involvedIds) {
    if (!isClosedSolid(model, groupId)) {
      const name = model.groups.get(groupId)?.name || 'objeto';
      return {
        ok: false,
        error: `«${name}» no es un sólido cerrado. Revisa que no tenga caras abiertas ni aristas sueltas.`,
        resultGroupIds: [],
      };
    }
  }

  // 1. Trabajar sobre una copia: intersecar las caras de los objetos implicados.
  const work = model.clone();
  const selectedFaces = new Set<string>();
  for (const groupId of involvedIds) {
    const group = work.groups.get(groupId);
    if (!group) continue;
    for (const faceId of group.faceIds) {
      if (work.faces.has(faceId)) selectedFaces.add(faceId);
    }
  }
  intersectFaces(work, { scope: 'selection', selectedFaces });

  const offset = classificationOffset(work);
  const testers = new Map<string, SolidTester>();
  for (const groupId of involvedIds) {
    const tester = buildSolidTester(work, groupId);
    if (!tester) {
      return {
        ok: false,
        error: `No se ha podido preparar «${work.groups.get(groupId)?.name || 'objeto'}» para la operación.`,
        resultGroupIds: [],
      };
    }
    testers.set(groupId, tester);
  }

  const targetTester = targetId ? testers.get(targetId) : undefined;
  const cutterTester = cutterId ? testers.get(cutterId) : undefined;

  const collectTargetOutsideCutter = (): ResultPolygon[] => {
    if (!targetTester || !cutterTester) return [];
    const group = work.groups.get(targetId);
    if (!group) return [];
    const result: ResultPolygon[] = [];
    for (const faceId of group.faceIds) {
      const face = work.faces.get(faceId);
      if (!face) continue;
      const p = faceOffsetPoint(work, face, -1, offset);
      if (!p || pointInSolid(p, cutterTester, offset)) continue;
      const polygon = polygonFromFace(work, face);
      if (polygon) result.push(polygon);
    }
    return dedupePolygons(result);
  };

  /**
   * La cara queda dentro del otro sólido por sus dos lados. Una cara enrasada con la superficie
   * del otro sólido (p. ej. la tapa de un cortador a ras de la tapa del objeto) sólo tiene dentro
   * su lado interior: no forma parte de la superficie de una resta y se descarta.
   */
  const faceInsideBothSides = (face: Face, tester: SolidTester): boolean => {
    const inner = faceOffsetPoint(work, face, -1, offset);
    const outer = faceOffsetPoint(work, face, 1, offset);
    return Boolean(
      inner && outer && pointInSolid(inner, tester, offset) && pointInSolid(outer, tester, offset)
    );
  };

  const collectCutterInsideTarget = (): ResultPolygon[] => {
    if (!targetTester || !cutterTester) return [];
    const group = work.groups.get(cutterId);
    if (!group) return [];
    const result: ResultPolygon[] = [];
    for (const faceId of group.faceIds) {
      const face = work.faces.get(faceId);
      if (!face || !faceInsideBothSides(face, targetTester)) continue;
      const polygon = polygonFromFace(work, face);
      if (polygon) result.push(reversePolygon(polygon));
    }
    return dedupePolygons(result);
  };

  /** Caras del objeto principal que cierran el resto del cortador (dentro por sus dos lados). */
  const collectTargetStrictlyInsideCutter = (): ResultPolygon[] => {
    if (!targetTester || !cutterTester) return [];
    const group = work.groups.get(targetId);
    if (!group) return [];
    const result: ResultPolygon[] = [];
    for (const faceId of group.faceIds) {
      const face = work.faces.get(faceId);
      if (!face || !faceInsideBothSides(face, cutterTester)) continue;
      const polygon = polygonFromFace(work, face);
      if (polygon) result.push(polygon);
    }
    return dedupePolygons(result);
  };

  const collectTargetInsideCutter = (): ResultPolygon[] => {
    if (!targetTester || !cutterTester) return [];
    const group = work.groups.get(targetId);
    if (!group) return [];
    const result: ResultPolygon[] = [];
    for (const faceId of group.faceIds) {
      const face = work.faces.get(faceId);
      if (!face) continue;
      const p = faceOffsetPoint(work, face, -1, offset);
      if (!p || !pointInSolid(p, cutterTester, offset)) continue;
      const polygon = polygonFromFace(work, face);
      if (polygon) result.push(polygon);
    }
    return dedupePolygons(result);
  };

  const collectCutterInsideTargetForIntersect = (): ResultPolygon[] => {
    if (!targetTester || !cutterTester) return [];
    const group = work.groups.get(cutterId);
    if (!group) return [];
    const result: ResultPolygon[] = [];
    for (const faceId of group.faceIds) {
      const face = work.faces.get(faceId);
      if (!face) continue;
      const p = faceOffsetPoint(work, face, -1, offset);
      if (!p || !pointInSolid(p, targetTester, offset)) continue;
      const polygon = polygonFromFace(work, face);
      if (polygon) result.push(polygon);
    }
    return dedupePolygons(result);
  };

  const intersectionPolygons = (): ResultPolygon[] =>
    dedupePolygons([
      ...collectTargetInsideCutter(),
      ...collectCutterInsideTargetForIntersect(),
    ]);

  if (operation === 'union') {
    const polygons: ResultPolygon[] = [];
    for (const groupId of involvedIds) {
      const group = work.groups.get(groupId);
      if (!group) continue;
      for (const faceId of group.faceIds) {
        const face = work.faces.get(faceId);
        if (!face) continue;
        const p = faceOffsetPoint(work, face, 1, offset);
        if (!p) continue;
        let covered = false;
        for (const [otherId, tester] of testers) {
          if (otherId === groupId) continue;
          if (pointInSolid(p, tester, offset)) {
            covered = true;
            break;
          }
        }
        if (covered) continue;
        const polygon = polygonFromFace(work, face);
        if (polygon) polygons.push(polygon);
      }
    }
    const resultPolys = dedupePolygons(polygons);
    const check = validateResultPolygons(resultPolys);
    if (!check.closed) {
      return { ok: false, error: `Unión fallida: ${check.error || 'resultado no válido.'}`, resultGroupIds: [] };
    }
    const sourceNames = involvedIds.map((id) => ({ name: work.groups.get(id)?.name || 'Objeto' }));
    const name = unionName(sourceNames, 'Unión');
    const applied = applyResultPieces(model, involvedIds, [{ name, polygons: resultPolys }]);
    return applied.ok
      ? {
          ok: true,
          resultGroupIds: applied.groupIds,
          volume: check.volume,
          message: `Objetos unidos en «${name}».`,
        }
      : { ok: false, error: applied.error, resultGroupIds: [] };
  }

  const intersectionPolys = intersectionPolygons();
  const intersectionCheck = validateResultPolygons(intersectionPolys);
  if (!intersectionCheck.closed || Math.abs(intersectionCheck.volume) <= EPS) {
    return {
      ok: false,
      error: 'Los objetos no se solapan en volumen; no se ha cambiado nada.',
      resultGroupIds: [],
    };
  }

  if (operation === 'intersect') {
    const name = 'Intersección';
    const applied = applyResultPieces(model, [targetId, cutterId], [{ name, polygons: intersectionPolys }]);
    return applied.ok
      ? {
          ok: true,
          resultGroupIds: applied.groupIds,
          volume: intersectionCheck.volume,
          message: 'Intersección creada.',
        }
      : { ok: false, error: applied.error, resultGroupIds: [] };
  }

  if (operation === 'split') {
    const targetOutside = collectTargetOutsideCutter();
    const cutterInside = collectCutterInsideTarget();
    const targetInside = collectTargetStrictlyInsideCutter();
    const cutterOutside = (() => {
      if (!targetTester || !cutterTester) return [];
      const group = work.groups.get(cutterId);
      if (!group) return [];
      const result: ResultPolygon[] = [];
      for (const faceId of group.faceIds) {
        const face = work.faces.get(faceId);
        if (!face) continue;
        const p = faceOffsetPoint(work, face, -1, offset);
        if (!p || pointInSolid(p, targetTester, offset)) continue;
        const polygon = polygonFromFace(work, face);
        if (polygon) result.push(polygon);
      }
      return dedupePolygons(result);
    })();

    const pieces: ResultPiece[] = [];
    const targetRest = dedupePolygons([...targetOutside, ...cutterInside]);
    const cutterRest = dedupePolygons([
      ...cutterOutside,
      ...targetInside.map(reversePolygon),
    ]);

    if (targetRest.length > 0) {
      const check = validateResultPolygons(targetRest);
      if (!check.closed) {
        return { ok: false, error: `División fallida: ${check.error}`, resultGroupIds: [] };
      }
      pieces.push({
        name: `${work.groups.get(targetId)?.name || 'Objeto'} (resto)`,
        polygons: targetRest,
      });
    }
    if (cutterRest.length > 0) {
      const check = validateResultPolygons(cutterRest);
      if (!check.closed) {
        return { ok: false, error: `División fallida: ${check.error}`, resultGroupIds: [] };
      }
      pieces.push({
        name: `${work.groups.get(cutterId)?.name || 'Objeto'} (resto)`,
        polygons: cutterRest,
      });
    }
    pieces.push({ name: 'Intersección', polygons: intersectionPolys });

    const applied = applyResultPieces(model, [targetId, cutterId], pieces);
    return applied.ok
      ? {
          ok: true,
          resultGroupIds: applied.groupIds,
          volume: intersectionCheck.volume,
          message: `Objetos divididos en ${applied.groupIds.length} piezas.`,
        }
      : { ok: false, error: applied.error, resultGroupIds: [] };
  }

  if (operation === 'trim') {
    const targetResult = dedupePolygons([
      ...collectTargetOutsideCutter(),
      ...collectCutterInsideTarget(),
    ]);
    const removeIds = [targetId];
    if (targetResult.length === 0) {
      const applied = applyResultPieces(model, removeIds, []);
      return applied.ok
        ? {
            ok: true,
            resultGroupIds: [],
            volume: 0,
            message: 'El objeto recortado ha quedado vacío; el cortador se mantiene.',
          }
        : { ok: false, error: applied.error, resultGroupIds: [] };
    }
    const check = validateResultPolygons(targetResult);
    if (!check.closed) {
      return { ok: false, error: `Recorte fallido: ${check.error}`, resultGroupIds: [] };
    }
    const name = work.groups.get(targetId)?.name || 'Objeto recortado';
    const applied = applyResultPieces(model, removeIds, [{ name, polygons: targetResult }]);
    return applied.ok
      ? {
          ok: true,
          resultGroupIds: applied.groupIds,
          volume: check.volume,
          message: `Objeto recortado con «${work.groups.get(cutterId)?.name || 'el cortador'}»; el cortador se mantiene.`,
        }
      : { ok: false, error: applied.error, resultGroupIds: [] };
  }

  // subtract
  const targetOutside = collectTargetOutsideCutter();
  const cutterInside = collectCutterInsideTarget();
  const resultPolys = dedupePolygons([...targetOutside, ...cutterInside]);
  if (resultPolys.length === 0) {
    const applied = applyResultPieces(model, [targetId, cutterId], []);
    return applied.ok
      ? {
          ok: true,
          resultGroupIds: [],
          volume: 0,
          message: 'La resta ha dejado el modelo vacío en esa zona.',
        }
      : { ok: false, error: applied.error, resultGroupIds: [] };
  }
  const check = validateResultPolygons(resultPolys);
  if (!check.closed) {
    return { ok: false, error: `Resta fallida: ${check.error}`, resultGroupIds: [] };
  }
  const name = work.groups.get(targetId)?.name || 'Objeto';
  const applied = applyResultPieces(model, [targetId, cutterId], [{ name, polygons: resultPolys }]);
  return applied.ok
    ? {
        ok: true,
        resultGroupIds: applied.groupIds,
        volume: check.volume,
        message: `Objeto restado con «${work.groups.get(cutterId)?.name || 'el cortador'}».`,
      }
    : { ok: false, error: applied.error, resultGroupIds: [] };
}

function removeGroups(model: BRepModel, groupIds: string[]): void {
  const faces = new Set<string>();
  const edges = new Set<string>();
  const guides = new Set<string>();
  const dimensions = new Set<string>();
  for (const groupId of groupIds) {
    const group = model.groups.get(groupId);
    if (!group) continue;
    for (const id of group.faceIds) faces.add(id);
    for (const id of group.edgeIds) edges.add(id);
    for (const id of group.guideIds) guides.add(id);
    for (const id of group.dimensionIds) dimensions.add(id);
    model.groups.delete(groupId);
  }
  for (const id of faces) model.faces.delete(id);
  for (const id of edges) model.edges.delete(id);
  for (const id of guides) model.guides.delete(id);
  for (const id of dimensions) model.dimensions.delete(id);
  model.cleanupUnusedVertices();
  model.pruneGroups();
}

function applyResultPieces(
  model: BRepModel,
  removeGroupIds: string[],
  pieces: ResultPiece[]
): { ok: boolean; groupIds: string[]; error?: string } {
  const backup = model.serialize();
  try {
    removeGroups(model, removeGroupIds);
    const groupIds: string[] = [];

    for (const piece of pieces) {
      if (piece.polygons.length === 0) continue;
      const imported = model.importRawFaces(
        piece.polygons.map((polygon) => ({
          points: polygon.points,
          holes: polygon.holes,
          frontMaterial: polygon.frontMaterial,
          backMaterial: polygon.backMaterial,
        })),
        { placeOnGround: false, softenCoplanar: false }
      );
      if (imported.faceIds.length === 0) {
        throw new Error('No se pudo crear la geometría del resultado.');
      }
      const selection: SelectionState = {
        edges: new Set(imported.edgeIds),
        faces: new Set(imported.faceIds),
        guides: new Set(),
        dimensions: new Set(),
      };
      const group = model.createGroup(selection, piece.name);
      if (!group) throw new Error('No se pudo crear el objeto del resultado.');
      groupIds.push(group.id);
    }

    model.weldAndCleanup();
    for (const groupId of groupIds) {
      const group = model.groups.get(groupId);
      if (!group) continue;
      model.mergeCoplanarFaces([...group.edgeIds]);
    }
    model.pruneGroups();

    for (const groupId of groupIds) {
      if (!model.groups.has(groupId)) continue;
      if (!isClosedSolid(model, groupId)) {
        throw new Error('el resultado no es un sólido cerrado');
      }
    }

    return { ok: true, groupIds: groupIds.filter((id) => model.groups.has(id)) };
  } catch (error) {
    model.deserialize(backup);
    return {
      ok: false,
      groupIds: [],
      error: `No se pudo aplicar la operación: ${(error as Error).message}.`,
    };
  }
}
