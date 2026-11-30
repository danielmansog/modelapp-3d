import { BRepModel } from './model';
import { Face, Vec3 } from './types';
import {
  EPS,
  computePolygonArea3D,
  computePolygonNormal,
  cross3,
  dist3,
  dot3,
  len3,
  normalize3,
  scale3,
  sub3,
} from './math';
import { rotatePointAroundAxis } from './transforms';

/** Perfil cerrado que se va a barrer alrededor de un eje. */
export interface RevolveProfile {
  outer: Vec3[];
  holes: Vec3[][];
  normal: Vec3;
  frontMaterial: string;
  backMaterial: string;
  /** smooth[loop][i] para la arista i→i+1 de cada bucle. */
  smooth: boolean[][];
  faceId?: string;
}

export interface RevolveMeshFace {
  outer: Vec3[];
  holes: Vec3[][];
  normal: Vec3;
  /** Flags por arista del outer y de cada hueco, en el mismo orden que los bucles. */
  smooth: boolean[][];
}

export interface RevolveMesh {
  faces: RevolveMeshFace[];
  angleRad: number;
  segments: number;
  full: boolean;
}

export interface RevolveResult {
  faceIds: string[];
  edgeIds: string[];
  sourceFaceIds: string[];
}

function cleanLoop(points: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of points) {
    if (out.length === 0 || dist3(out[out.length - 1], p) > EPS) {
      out.push({ x: p.x, y: p.y, z: p.z });
    }
  }
  if (out.length > 1 && dist3(out[0], out[out.length - 1]) <= EPS) {
    out.pop();
  }
  return out;
}

/** Vértices donde el perfil gira poco: la superficie debe sombrearse continua. */
function jointSmooth(loop: Vec3[]): boolean[] {
  const n = loop.length;
  const flags: boolean[] = new Array(n).fill(false);
  if (n < 3) return flags;
  for (let i = 0; i < n; i++) {
    const prev = normalize3(sub3(loop[i], loop[(i - 1 + n) % n]));
    const next = normalize3(sub3(loop[(i + 1) % n], loop[i]));
    flags[i] = dot3(prev, next) > 0.985;
  }
  return flags;
}

/**
 * Limpia un bucle de vértices quitando puntos repetidos y devuelve también el
 * flag `smooth` de cada arista i→i+1 del bucle resultante, de modo que ambos
 * arrays queden alineados aunque se descarte algún punto.
 */
function loopWithSmooth(
  model: BRepModel,
  ids: string[]
): { points: Vec3[]; smooth: boolean[] } {
  const keptIds: string[] = [];
  const points: Vec3[] = [];
  for (const id of ids) {
    const p = model.vertices.get(id)?.p;
    if (!p) continue;
    if (points.length === 0 || dist3(points[points.length - 1], p) > EPS) {
      keptIds.push(id);
      points.push({ x: p.x, y: p.y, z: p.z });
    }
  }
  if (points.length > 1 && dist3(points[0], points[points.length - 1]) <= EPS) {
    points.pop();
    keptIds.pop();
  }
  const smooth = keptIds.map((id, i) => {
    const e = model.findEdgeBetween(id, keptIds[(i + 1) % keptIds.length]);
    return Boolean(e?.smooth);
  });
  return { points, smooth };
}

export function profileFromFace(model: BRepModel, faceId: string): RevolveProfile | null {
  const face = model.faces.get(faceId);
  if (!face) return null;
  const outer = loopWithSmooth(model, face.outerLoop);
  if (outer.points.length < 3) return null;

  const holes: Vec3[][] = [];
  const smooth: boolean[][] = [outer.smooth];
  for (const hole of face.holes) {
    const loop = loopWithSmooth(model, hole);
    if (loop.points.length < 3) continue;
    holes.push(loop.points);
    smooth.push(loop.smooth);
  }

  return {
    outer: outer.points,
    holes,
    normal: normalize3(face.normal),
    frontMaterial: face.frontMaterial,
    backMaterial: face.backMaterial,
    smooth,
    faceId,
  };
}

/**
 * Comprueba que el eje sirve para barrer el perfil. Cada punto del perfil fuera
 * del eje avanza en la dirección `eje × radio`; para obtener un sólido válido
 * esa dirección debe atravesar el plano del perfil siempre por el mismo lado.
 * Devuelve el motivo (para mostrarlo al usuario) o `null` si el eje es válido.
 */
export function revolveAxisProblem(
  profile: RevolveProfile,
  axisOrigin: Vec3,
  axisDir: Vec3
): string | null {
  const axis = normalize3(axisDir);
  if (len3(axis) < 0.5) return 'El eje de giro no es válido.';
  const normal = normalize3(profile.normal);
  const tol = 1e-6;
  let positive = false;
  let negative = false;
  for (const loop of [profile.outer, ...profile.holes]) {
    for (const p of loop) {
      const rel = sub3(p, axisOrigin);
      const radial = sub3(rel, scale3(axis, dot3(rel, axis)));
      const radius = len3(radial);
      if (radius <= EPS) continue; // Punto sobre el eje.
      const side = dot3(cross3(axis, radial), normal) / radius;
      if (side > tol) positive = true;
      else if (side < -tol) negative = true;
    }
  }
  if (positive && negative) {
    return 'El perfil cruza el eje de giro: colócalo a un solo lado del eje.';
  }
  if (!positive && !negative) {
    return 'El eje es perpendicular al perfil: el perfil giraría dentro de su propio plano.';
  }
  return null;
}

export function profilesFromFaces(model: BRepModel, faceIds: Iterable<string>): RevolveProfile[] {
  const profiles: RevolveProfile[] = [];
  for (const id of faceIds) {
    const profile = profileFromFace(model, id);
    if (profile) profiles.push(profile);
  }
  return profiles;
}

function reverseLoop(loop: Vec3[]): Vec3[] {
  return [...loop].reverse();
}

function reverseFlags(flags: boolean[]): boolean[] {
  const n = flags.length;
  const out: boolean[] = new Array(n);
  for (let k = 0; k < n; k++) {
    out[k] = flags[(n - 2 - k + n) % n] ?? false;
  }
  return out;
}

function reverseMeshFace(face: RevolveMeshFace): RevolveMeshFace {
  return {
    outer: reverseLoop(face.outer),
    holes: face.holes.map(reverseLoop),
    normal: scale3(face.normal, -1),
    smooth: face.smooth.map(reverseFlags),
  };
}

function triangleArea(a: Vec3, b: Vec3, c: Vec3): number {
  return len3(cross3(sub3(b, a), sub3(c, a))) * 0.5;
}

/**
 * Construye la malla de una revolución sin tocar el modelo.
 * El perfil se barre alrededor de `axisOrigin`/`axisDir`; con 360° no hay tapas
 * y el primer y el último anillo coinciden. Cada tramo se divide en dos
 * triángulos para garantizar caras planas.
 */
export function buildRevolveMesh(
  profile: RevolveProfile,
  axisOrigin: Vec3,
  axisDir: Vec3,
  angleRad: number,
  segments = 32
): RevolveMesh | null {
  let axis = normalize3(axisDir);
  if (len3(axis) < 0.5) return null;
  if (revolveAxisProblem(profile, axisOrigin, axisDir)) return null;
  let angle = Math.abs(angleRad);
  if (angle < 1e-6) return null;
  angle = Math.min(angle, Math.PI * 2);
  if (angleRad < 0) axis = scale3(axis, -1);

  const nSeg = Math.max(3, Math.min(256, Math.round(segments)));
  const full = angle >= Math.PI * 2 - 1e-6;
  if (full) angle = Math.PI * 2;
  const step = angle / nSeg;
  // Por encima de 30° entre bandas la superficie se deja facetada.
  const smoothBands = step <= Math.PI / 6 + 1e-9;
  const ringCount = full ? nSeg : nSeg + 1;

  const loops: Vec3[][] = [cleanLoop(profile.outer), ...profile.holes.map(cleanLoop)].filter(
    (l) => l.length >= 3
  );
  if (loops.length === 0) return null;

  const rings: Vec3[][][] = loops.map((loop) => {
    const out: Vec3[][] = [];
    for (let j = 0; j < ringCount; j++) {
      const ang = j * step;
      out.push(loop.map((p) => rotatePointAroundAxis(p, axisOrigin, axis, ang)));
    }
    return out;
  });

  const faces: RevolveMeshFace[] = [];
  const pushFace = (
    outer: Vec3[],
    holes: Vec3[][],
    smooth: boolean[][],
    normal?: Vec3
  ) => {
    if (outer.length < 3) return;
    const n = normal ? normalize3(normal) : computePolygonNormal(outer);
    if (len3(n) < 0.5) return;
    if (computePolygonArea3D(outer, holes) < 1e-10) return;
    faces.push({
      outer: outer.map((p) => ({ ...p })),
      holes: holes.map((h) => h.map((p) => ({ ...p }))),
      normal: n,
      smooth,
    });
  };

  // Superficie lateral: dos triángulos por tramo de perfil y por banda angular.
  for (let l = 0; l < loops.length; l++) {
    const loop = loops[l];
    const n = loop.length;
    const sourceSmooth = profile.smooth[l] || [];
    const autoJoint = jointSmooth(loop);
    const jointFlags = autoJoint.map(
      (shallow, i) =>
        shallow ||
        (Boolean(sourceSmooth[(i - 1 + n) % n]) && Boolean(sourceSmooth[i]))
    );

    // Un tramo perpendicular al eje barre una corona plana: sus uniones entre
    // bandas separan caras coplanarias y se ocultan siempre.
    const planarSweep = loop.map((p, i) => {
      const dir = normalize3(sub3(loop[(i + 1) % n], p));
      return Math.abs(dot3(dir, axis)) < 1e-6;
    });

    for (let j = 0; j < nSeg; j++) {
      const jNext = full ? (j + 1) % ringCount : j + 1;
      const ringA = rings[l][j];
      const ringB = rings[l][jNext];
      // Las aristas que recorren el perfil son las uniones entre bandas
      // angulares: suaves salvo en los bordes de las tapas y cuando hay tan
      // pocos segmentos que la superficie debe verse facetada.
      const innerRingA = full || j > 0;
      const innerRingB = full || jNext < nSeg;

      for (let i = 0; i < n; i++) {
        const iNext = (i + 1) % n;
        const a = ringA[i];
        const b = ringA[iNext];
        const c = ringB[iNext];
        const d = ringB[i];
        const smoothAtI = jointFlags[i];
        const smoothAtNext = jointFlags[iNext];
        const bandSmooth = smoothBands || planarSweep[i];
        const smoothRingA = innerRingA && bandSmooth;
        const smoothRingB = innerRingB && bandSmooth;

        // Si un extremo del tramo está sobre el eje, su anillo se reduce a un
        // punto y el tramo es un único triángulo: la diagonal coincide entonces
        // con la arista del perfil en el otro anillo y debe llevar su flag (en
        // los bordes de las tapas, visible), no el de diagonal oculta.
        const iOnAxis = dist3(a, d) <= EPS;
        const nextOnAxis = dist3(b, c) <= EPS;
        if (iOnAxis && nextOnAxis) continue;
        if (iOnAxis) {
          pushFace([a, b, c], [], [[smoothRingA, smoothAtNext, smoothRingB]]);
          continue;
        }
        if (nextOnAxis) {
          pushFace([a, c, d], [], [[smoothRingA, smoothRingB, smoothAtI]]);
          continue;
        }

        if (triangleArea(a, b, c) > 1e-12) {
          pushFace([a, b, c], [], [[smoothRingA, smoothAtNext, true]]);
        }
        if (triangleArea(a, c, d) > 1e-12) {
          pushFace([a, c, d], [], [[true, smoothRingB, smoothAtI]]);
        }
      }
    }
  }

  // Tapas de inicio y fin para revoluciones parciales.
  if (!full) {
    const startOuter = reverseLoop(rings[0][0]);
    const startHoles = rings
      .slice(1)
      .map((r) => reverseLoop(r[0]))
      .filter((h) => h.length >= 3);
    const startFlags = [
      new Array(startOuter.length).fill(false),
      ...startHoles.map((h) => new Array(h.length).fill(false)),
    ];
    pushFace(startOuter, startHoles, startFlags, scale3(profile.normal, -1));

    const endOuter = rings[0][nSeg].map((p) => ({ ...p }));
    const endHoles = rings
      .slice(1)
      .map((r) => r[nSeg].map((p) => ({ ...p })))
      .filter((h) => h.length >= 3);
    const endNormal = rotatePointAroundAxis(profile.normal, { x: 0, y: 0, z: 0 }, axis, angle);
    const endFlags = [
      new Array(endOuter.length).fill(false),
      ...endHoles.map((h) => new Array(h.length).fill(false)),
    ];
    pushFace(endOuter, endHoles, endFlags, endNormal);
  }

  if (faces.length === 0) return null;

  // Orientación global hacia fuera: si el volumen firmado sale negativo,
  // todas las caras están al revés y se invierten juntas.
  let signedVolume = 0;
  for (const f of faces) {
    signedVolume +=
      (dot3(f.outer[0], f.normal) * computePolygonArea3D(f.outer, f.holes)) / 3;
  }
  if (signedVolume < -1e-9) {
    for (let i = 0; i < faces.length; i++) faces[i] = reverseMeshFace(faces[i]);
  }

  return { faces, angleRad: angleRad < 0 ? -angle : angle, segments: nSeg, full };
}

/**
 * Caras planas que tapan un hueco del perfil y solo comparten sus aristas con
 * la propia cara del perfil (el típico relleno interior de un anillo). Si se
 * dejaran, quedarían como una pared interna y romperían la malla cerrada.
 */
function findHoleFillFaces(model: BRepModel, faceId: string): string[] {
  const face = model.faces.get(faceId);
  if (!face) return [];
  const found = new Set<string>();

  for (const hole of face.holes) {
    if (hole.length < 3) continue;
    const holeSet = new Set(hole);
    for (const other of model.faces.values()) {
      if (other.id === faceId) continue;
      if (other.outerLoop.length !== hole.length) continue;
      if (!other.outerLoop.every((id) => holeSet.has(id))) continue;

      const edges = model.getFaceBoundingEdgeIds(other);
      const onlySharesWithProfile = edges.every((edgeId) => {
        const faces = model.getFacesForEdge(edgeId);
        return (
          faces.length === 2 &&
          faces.some((f) => f.id === faceId) &&
          faces.some((f) => f.id === other.id)
        );
      });
      if (onlySharesWithProfile) found.add(other.id);
    }
  }

  return Array.from(found);
}

/**
 * Barre los perfiles indicados y sustituye las caras de origen por la superficie
 * de revolución. Las caras nuevas heredan el material y, si el perfil pertenecía
 * a un objeto, se añaden a ese objeto.
 */
export function revolveProfiles(
  model: BRepModel,
  profiles: RevolveProfile[],
  axisOrigin: Vec3,
  axisDir: Vec3,
  angleRad: number,
  segments = 32
): RevolveResult | null {
  if (profiles.length === 0) return null;
  if (len3(normalize3(axisDir)) < 0.5) return null;
  if (Math.abs(angleRad) < 1e-6) return null;

  const prepared: {
    profile: RevolveProfile;
    mesh: RevolveMesh;
    groupId: string | null;
    sourceFaceIds: string[];
  }[] = [];

  for (const profile of profiles) {
    const mesh = buildRevolveMesh(profile, axisOrigin, axisDir, angleRad, segments);
    if (!mesh) continue;
    const sourceFaceIds = profile.faceId
      ? [profile.faceId, ...findHoleFillFaces(model, profile.faceId)]
      : [];
    const group = profile.faceId
      ? model.getGroupForEntity({ faceId: profile.faceId })?.id ?? null
      : null;
    prepared.push({ profile, mesh, groupId: group, sourceFaceIds });
  }
  if (prepared.length === 0) return null;

  const createdFaceIds: string[] = [];
  const createdEdgeIds: string[] = [];
  const createdEdgeSet = new Set<string>();
  const touchedGroups = new Map<string, { faceIds: string[]; edgeIds: string[] }>();
  const sourceFaceIds: string[] = [];

  for (const { profile, mesh, groupId, sourceFaceIds: profileSourceFaceIds } of prepared) {
    const localFaceIds: string[] = [];
    const localEdgeIds: string[] = [];
    const localEdgeSet = new Set<string>();

    for (const meshFace of mesh.faces) {
      const outerIds = meshFace.outer.map((p) => model.getOrCreateVertex(p).id);
      const holeIds = meshFace.holes.map((hole) =>
        hole.map((p) => model.getOrCreateVertex(p).id)
      );
      const face: Face = model.createFace(
        outerIds,
        meshFace.normal,
        profile.frontMaterial,
        profile.backMaterial
      );
      face.holes = holeIds;
      localFaceIds.push(face.id);
      createdFaceIds.push(face.id);

      const loops = [outerIds, ...holeIds];
      for (let l = 0; l < loops.length; l++) {
        const loop = loops[l];
        const smooth = meshFace.smooth[l] || [];
        for (let i = 0; i < loop.length; i++) {
          const edge = model.ensureEdgeBetween(loop[i], loop[(i + 1) % loop.length]);
          if (!createdEdgeSet.has(edge.id)) {
            createdEdgeSet.add(edge.id);
            createdEdgeIds.push(edge.id);
          }
          if (!localEdgeSet.has(edge.id)) {
            localEdgeSet.add(edge.id);
            localEdgeIds.push(edge.id);
          }
          if (smooth[i]) {
            edge.smooth = true;
            edge.soft = true;
          }
        }
      }
    }

    const sourceEdgeIds = new Set<string>();
    for (const sourceId of profileSourceFaceIds) {
      const sourceFace = model.faces.get(sourceId);
      if (!sourceFace) continue;
      for (const edgeId of model.getFaceBoundingEdgeIds(sourceFace)) sourceEdgeIds.add(edgeId);
      sourceFaceIds.push(sourceId);
      model.deleteFace(sourceId);
    }
    // Las aristas del perfil que quedan sin caras (las que estaban sobre el
    // eje en una vuelta completa) serían líneas sueltas dentro del sólido.
    for (const edgeId of sourceEdgeIds) {
      if (model.edges.has(edgeId) && model.getFacesForEdge(edgeId).length === 0) {
        model.edges.delete(edgeId);
      }
    }

    if (groupId && model.groups.has(groupId)) {
      let touched = touchedGroups.get(groupId);
      if (!touched) {
        touched = { faceIds: [], edgeIds: [] };
        touchedGroups.set(groupId, touched);
      }
      touched.faceIds.push(...localFaceIds);
      touched.edgeIds.push(...localEdgeIds);
    }
  }

  for (const [groupId, ids] of touchedGroups) {
    const group = model.groups.get(groupId);
    if (!group) continue;
    for (const id of ids.faceIds) {
      if (!group.faceIds.includes(id)) group.faceIds.push(id);
    }
    for (const id of ids.edgeIds) {
      if (!group.edgeIds.includes(id)) group.edgeIds.push(id);
    }
  }

  model.weldAndCleanup();

  return {
    faceIds: createdFaceIds.filter((id) => model.faces.has(id)),
    edgeIds: createdEdgeIds.filter((id) => model.edges.has(id)),
    sourceFaceIds,
  };
}
