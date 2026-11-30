import { BRepModel } from './model';
import { Plane, SelectionState, Vec3 } from './types';
import {
  EPS,
  add3,
  cross3,
  dist3,
  dot3,
  len3,
  normalize3,
  planeBasis,
  scale3,
  signedDistToPlane,
  sub3,
} from './math';
import { executeSolidTools, isClosedSolid } from './solidTools';

/** Separación por defecto entre las dos mitades: 10 mm. */
export const DEFAULT_CUT_GAP = 0.01;

const CUTTER_NAME = 'Cortador por plano (temporal)';

export interface PlaneCutResult {
  ok: boolean;
  error?: string;
  /** Mitades resultantes (la primera en el lado negativo del plano). */
  groupIds: string[];
  message?: string;
}

export interface PlaneCutManyResult extends PlaneCutResult {
  /** Objetos que no se han podido cortar, con el motivo. */
  failures: { groupId: string; name: string; error: string }[];
}

interface BBox3 {
  min: Vec3;
  max: Vec3;
}

function emptySelection(): SelectionState {
  return {
    edges: new Set(),
    faces: new Set(),
    guides: new Set(),
    dimensions: new Set(),
    groups: new Set(),
  };
}

function groupBBox(model: BRepModel, groupId: string): BBox3 | null {
  const group = model.groups.get(groupId);
  if (!group) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  const seen = new Set<string>();
  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    for (const loop of [face.outerLoop, ...face.holes]) {
      for (const vid of loop) {
        if (seen.has(vid)) continue;
        seen.add(vid);
        const p = model.vertices.get(vid)?.p;
        if (!p) continue;
        if (p.x < min.x) min.x = p.x;
        if (p.y < min.y) min.y = p.y;
        if (p.z < min.z) min.z = p.z;
        if (p.x > max.x) max.x = p.x;
        if (p.y > max.y) max.y = p.y;
        if (p.z > max.z) max.z = p.z;
      }
    }
  }
  if (!Number.isFinite(min.x)) return null;
  return { min, max };
}

function bboxCorners(box: BBox3): Vec3[] {
  const points: Vec3[] = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) points.push({ x, y, z });
    }
  }
  return points;
}

function removeGroupEntities(model: BRepModel, groupId: string): void {
  const group = model.groups.get(groupId);
  if (!group) return;
  const faces = new Set(group.faceIds);
  const edges = new Set(group.edgeIds);
  const guides = new Set(group.guideIds);
  const dimensions = new Set(group.dimensionIds);
  model.groups.delete(groupId);
  for (const id of faces) model.faces.delete(id);
  for (const id of edges) model.edges.delete(id);
  for (const id of guides) model.guides.delete(id);
  for (const id of dimensions) model.dimensions.delete(id);
  model.cleanupUnusedVertices();
  model.pruneGroups();
}

/**
 * Caja cerrada que cubre el semiespacio positivo del plano dentro del bbox del objeto,
 * con margen por los cuatro lados. Se construye en la base (u, v, normal) del plano.
 */
function buildHalfSpaceCutter(model: BRepModel, box: BBox3, plane: Plane): string | null {
  const normal = normalize3(plane.normal);
  if (len3(normal) < 0.5) return null;
  const origin = scale3(normal, -plane.d);
  const basis = planeBasis(normal);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;
  for (const p of bboxCorners(box)) {
    const rel = sub3(p, origin);
    const u = dot3(rel, basis.u);
    const v = dot3(rel, basis.v);
    const w = dot3(rel, normal);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    if (w < minW) minW = w;
    if (w > maxW) maxW = w;
  }
  if (!Number.isFinite(minU) || maxW <= 0) return null;

  const diagonal = dist3(box.min, box.max);
  const margin = Math.max(0.01, diagonal * 0.05);
  const u0 = minU - margin;
  const u1 = maxU + margin;
  const v0 = minV - margin;
  const v1 = maxV + margin;
  const w0 = 0;
  const w1 = Math.max(maxW, 0) + margin;

  const point = (u: number, v: number, w: number) =>
    add3(origin, add3(scale3(basis.u, u), add3(scale3(basis.v, v), scale3(normal, w))));
  const p = (iu: 0 | 1, iv: 0 | 1, iw: 0 | 1) =>
    point(iu ? u1 : u0, iv ? v1 : v0, iw ? w1 : w0);

  // Polígonos con la normal hacia fuera de la caja (base u,v,normal dextrógira).
  const polygons: Vec3[][] = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)],
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
  ];

  const imported = model.importRawFaces(
    polygons.map((points) => ({ points })),
    { placeOnGround: false, softenCoplanar: false }
  );
  if (imported.faceIds.length === 0) return null;
  const selection = emptySelection();
  for (const id of imported.faceIds) selection.faces.add(id);
  for (const id of imported.edgeIds) selection.edges.add(id);
  const group = model.createGroup(selection, CUTTER_NAME);
  return group?.id ?? null;
}

/** Copia el objeto desplazado y sustituye el original; conserva caras, huecos y materiales. */
function translateGroup(model: BRepModel, groupId: string, delta: Vec3): string | null {
  const group = model.groups.get(groupId);
  if (!group || len3(delta) <= EPS) return groupId;
  const polygons: { points: Vec3[]; holes: Vec3[][]; frontMaterial: string; backMaterial: string }[] = [];
  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    const points = face.outerLoop
      .map((vid) => model.vertices.get(vid)?.p)
      .filter((p): p is Vec3 => Boolean(p))
      .map((p) => add3(p, delta));
    if (points.length < 3) continue;
    const holes = face.holes
      .map((loop) =>
        loop
          .map((vid) => model.vertices.get(vid)?.p)
          .filter((p): p is Vec3 => Boolean(p))
          .map((p) => add3(p, delta))
      )
      .filter((hole) => hole.length >= 3);
    polygons.push({
      points,
      holes,
      frontMaterial: face.frontMaterial,
      backMaterial: face.backMaterial,
    });
  }
  if (polygons.length === 0) return null;

  const name = group.name;
  removeGroupEntities(model, groupId);
  const imported = model.importRawFaces(polygons, { placeOnGround: false, softenCoplanar: false });
  if (imported.faceIds.length === 0) return null;
  const selection = emptySelection();
  for (const id of imported.faceIds) selection.faces.add(id);
  for (const id of imported.edgeIds) selection.edges.add(id);
  const moved = model.createGroup(selection, name);
  return moved?.id ?? null;
}

function renameGroup(model: BRepModel, groupId: string, name: string): void {
  const group = model.groups.get(groupId);
  if (group) group.name = name;
}

function findGroupByName(
  model: BRepModel,
  groupIds: string[],
  name: string
): string | undefined {
  return groupIds.find((id) => model.groups.get(id)?.name === name);
}

/**
 * Corta un objeto cerrado por un plano y separa las dos mitades a lo largo de la normal.
 *
 * Se construye una caja temporal que ocupa el semiespacio positivo del plano (con margen
 * sobre el bbox), se ejecuta `split`, se descarta el resto del cortador y se traslada la
 * mitad positiva `gap` metros. Con `gap = 0` las dos mitades quedan en su sitio.
 */
export function cutGroupByPlane(
  model: BRepModel,
  groupId: string,
  plane: Plane,
  gap = DEFAULT_CUT_GAP
): PlaneCutResult {
  const group = model.groups.get(groupId);
  if (!group) {
    return { ok: false, error: 'El objeto que se quiere cortar ya no existe.', groupIds: [] };
  }
  const groupName = group.name;
  if (!isClosedSolid(model, groupId)) {
    return {
      ok: false,
      error: `«${groupName}» no es un sólido cerrado. Revisa que no tenga caras abiertas ni aristas sueltas.`,
      groupIds: [],
    };
  }

  const normalLength = len3(plane.normal);
  if (normalLength < 1e-9) {
    return { ok: false, error: 'El plano de corte no es válido.', groupIds: [] };
  }
  const normal = normalize3(plane.normal);
  const normalized: Plane = { normal, d: plane.d / normalLength };

  const box = groupBBox(model, groupId);
  if (!box) {
    return { ok: false, error: `«${groupName}» no tiene geometría que cortar.`, groupIds: [] };
  }

  let hasNegative = false;
  let hasPositive = false;
  for (const p of bboxCorners(box)) {
    const d = signedDistToPlane(p, normalized);
    if (d < -EPS) hasNegative = true;
    if (d > EPS) hasPositive = true;
  }
  if (!hasNegative || !hasPositive) {
    return {
      ok: false,
      error: 'El plano no atraviesa la pieza: colócalo de modo que quede material a ambos lados.',
      groupIds: [],
    };
  }

  const backup = model.serialize();
  const safeGap = Math.max(0, gap);

  try {
    const cutterId = buildHalfSpaceCutter(model, box, normalized);
    if (!cutterId) {
      model.deserialize(backup);
      return { ok: false, error: 'No se pudo preparar el cortador del plano.', groupIds: [] };
    }

    const cutterName = model.groups.get(cutterId)?.name || CUTTER_NAME;
    const split = executeSolidTools(model, {
      operation: 'split',
      groupIds: [groupId, cutterId],
      targetGroupId: groupId,
      cutterGroupId: cutterId,
    });
    if (!split.ok) {
      model.deserialize(backup);
      return {
        ok: false,
        error: split.error || 'No se pudo dividir la pieza por el plano.',
        groupIds: [],
      };
    }

    const resultIds = split.resultGroupIds.filter((id) => model.groups.has(id));
    const cutterRestId =
      findGroupByName(model, resultIds, `${cutterName} (resto)`) ||
      findGroupByName(model, resultIds, cutterName);
    if (cutterRestId) removeGroupEntities(model, cutterRestId);

    const remaining = resultIds.filter((id) => id !== cutterRestId && model.groups.has(id));
    if (remaining.length !== 2) {
      model.deserialize(backup);
      return {
        ok: false,
        error: 'El plano no ha dividido la pieza en dos partes. Prueba con otro plano.',
        groupIds: [],
      };
    }

    const negativeId =
      findGroupByName(model, remaining, `${groupName} (resto)`) ||
      remaining.find((id) => {
        const g = model.groups.get(id);
        if (!g) return false;
        for (const faceId of g.faceIds) {
          const face = model.faces.get(faceId);
          const p = face ? model.vertices.get(face.outerLoop[0])?.p : null;
          if (p && signedDistToPlane(p, normalized) < 0) return true;
        }
        return false;
      });
    const positiveId = remaining.find((id) => id !== negativeId);
    if (!negativeId || !positiveId) {
      model.deserialize(backup);
      return { ok: false, error: 'No se han podido identificar las dos mitades del corte.', groupIds: [] };
    }

    renameGroup(model, negativeId, 'Pieza (1)');
    renameGroup(model, positiveId, 'Pieza (2)');

    let movedId = positiveId;
    if (safeGap > EPS) {
      const moved = translateGroup(model, positiveId, scale3(normal, safeGap));
      if (!moved) {
        model.deserialize(backup);
        return { ok: false, error: 'No se pudo separar la segunda mitad.', groupIds: [] };
      }
      movedId = moved;
    }

    model.pruneGroups();
    return {
      ok: true,
      groupIds: [negativeId, movedId],
      message:
        safeGap > EPS
          ? `«${groupName}» cortado en dos piezas separadas ${Math.round(safeGap * 1000)} mm.`
          : `«${groupName}» cortado en dos piezas en su sitio.`,
    };
  } catch (error) {
    model.deserialize(backup);
    return {
      ok: false,
      error: `No se pudo cortar «${groupName}»: ${(error as Error).message}.`,
      groupIds: [],
    };
  }
}

/** Aplica el mismo corte a varios objetos; si alguno falla, los demás se conservan. */
export function cutGroupsByPlane(
  model: BRepModel,
  groupIds: string[],
  plane: Plane,
  gap = DEFAULT_CUT_GAP
): PlaneCutManyResult {
  const ids = Array.from(new Set(groupIds)).filter((id) => model.groups.has(id));
  if (ids.length === 0) {
    return {
      ok: false,
      error: 'Selecciona al menos un objeto cerrado para cortarlo por un plano.',
      groupIds: [],
      failures: [],
    };
  }

  const resultIds: string[] = [];
  const failures: { groupId: string; name: string; error: string }[] = [];
  for (const groupId of ids) {
    const name = model.groups.get(groupId)?.name || 'Objeto';
    const result = cutGroupByPlane(model, groupId, plane, gap);
    if (result.ok) resultIds.push(...result.groupIds);
    else failures.push({ groupId, name, error: result.error || 'No se pudo cortar.' });
  }

  if (resultIds.length === 0) {
    return {
      ok: false,
      error: failures[0]?.error || 'No se pudo cortar ningún objeto.',
      groupIds: [],
      failures,
    };
  }

  const suffix =
    failures.length > 0
      ? ` ${failures.length} objeto(s) sin cortar: ${failures.map((f) => f.name).join(', ')}.`
      : '';
  return {
    ok: true,
    groupIds: resultIds,
    failures,
    message:
      (ids.length === 1
        ? 'Objeto cortado en dos piezas.'
        : `${ids.length - failures.length} objeto(s) cortados en dos piezas.`) + suffix,
  };
}
