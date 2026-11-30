import { BRepModel } from './model';
import { Face, SelectionState, Vec3 } from './types';
import {
  EPS,
  add3,
  computePolygonNormal,
  dot3,
  len3,
  normalize3,
  planeBasis,
  pointInFace2D,
  projectTo2D,
  scale3,
  sub3,
} from './math';
import {
  executeSolidTools,
  groupSolidVolume,
  isClosedSolid,
  validateResultPolygons,
} from './solidTools';

/** Holgura por lado por defecto: 0,2 mm. */
export const DEFAULT_JOINT_CLEARANCE = 0.0002;
/** Chaflán de entrada por defecto: 0,5 mm. */
export const DEFAULT_JOINT_CHAMFER = 0.0005;
export const DEFAULT_JOINT_SEGMENTS = 24;

export type JointType = 'loosePin' | 'dowel' | 'rect' | 'dovetail';

export const JOINT_TYPE_LABELS: Record<JointType, string> = {
  loosePin: 'Clavija suelta',
  dowel: 'Espiga cilíndrica',
  rect: 'Espiga rectangular',
  dovetail: 'Cola de milano',
};

export interface JointContact {
  groupAId: string;
  groupBId: string;
  faceAId: string;
  faceBId: string;
  /** Punto de la cara A sobre el que se sitúa el encaje. */
  origin: Vec3;
  /** Normal de A, hacia B (de A a B). */
  normal: Vec3;
  /** Base ortonormal del plano de contacto. */
  u: Vec3;
  v: Vec3;
  /** Distancia entre las caras a lo largo de la normal (0 si están en contacto). */
  separation: number;
}

export type JointContactResult =
  | { ok: true; contact: JointContact }
  | { ok: false; error: string };

export interface JointOptions {
  type: JointType;
  /** Diámetro (espigas cilíndricas) o ancho (rectangular y cola de milano), en metros. */
  size: number;
  /** Profundidad de penetración en B, en metros. */
  depth: number;
  /** Holgura por lado, en metros. */
  clearance?: number;
  /** Chaflán de entrada, en metros. */
  chamfer?: number;
  /** Segmentos del cilindro. */
  segments?: number;
  /** Giro del encaje alrededor de la normal, en radianes. */
  angle?: number;
}

/** Parámetros editables desde el panel de la herramienta Unión. */
export interface JointSettings {
  type: JointType;
  size: number;
  depth: number;
  clearance: number;
  chamfer: number;
  segments: number;
}

export const DEFAULT_JOINT_SETTINGS: JointSettings = {
  type: 'dowel',
  size: 0.008,
  depth: 0.01,
  clearance: DEFAULT_JOINT_CLEARANCE,
  chamfer: DEFAULT_JOINT_CHAMFER,
  segments: DEFAULT_JOINT_SEGMENTS,
};

export interface JointGeometry {
  /** Sólido del macho (espiga o clavija), como polígonos de sus caras. */
  male: Vec3[][];
  /** Sólido completo de la hembra con el chaflán, para previsualización. */
  female: Vec3[][];
  /** Entrada cilíndrica/recta del chaflán, sin hombro: se resta primero. */
  femaleEntry?: Vec3[][];
  /** Agujero principal, sin chaflán: se resta después de la entrada. */
  femaleMain?: Vec3[][];
  /** Volumen que debe quitar la hembra de B (sin la parte que sobresale de la cara). */
  expectedVolume: number;
  /** Solo en la clavija suelta: agujero completo en A. */
  holeA?: Vec3[][];
  holeAEntry?: Vec3[][];
  holeAMain?: Vec3[][];
  holeAExpectedVolume?: number;
}

export interface JointResult {
  ok: boolean;
  error?: string;
  groupIds: string[];
  message?: string;
}

const CONTACT_TOLERANCE = 1e-4;
/**
 * El cortador sobresale 0,02 mm por la cara de entrada para que el agujero quede abierto.
 * Es mayor que EPS (0,01 mm), así que la cara del cortador no se confunde con la del objeto.
 */
const ENTRY_OUTSET = 2e-5;

function faceLoops(model: BRepModel, face: Face): { outer: Vec3[]; holes: Vec3[][] } | null {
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

function faceCentroid(model: BRepModel, face: Face): Vec3 | null {
  const loops = faceLoops(model, face);
  if (!loops) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  let n = 0;
  for (const p of loops.outer) {
    x += p.x;
    y += p.y;
    z += p.z;
    n++;
  }
  return n > 0 ? { x: x / n, y: y / n, z: z / n } : null;
}

function groupName(model: BRepModel, groupId: string): string {
  return model.groups.get(groupId)?.name || 'objeto';
}

/**
 * Comprueba que dos caras de objetos distintos son paralelas, miran en sentidos opuestos y
 * están en contacto o separadas a lo largo de la normal. Devuelve el sistema de referencia
 * del encaje (origen en la cara A, normal de A hacia B, base u/v y separación).
 */
export function findJointContact(
  model: BRepModel,
  faceAId: string,
  faceBId: string
): JointContactResult {
  const faceA = model.faces.get(faceAId);
  const faceB = model.faces.get(faceBId);
  if (!faceA || !faceB) {
    return { ok: false, error: 'Alguna de las caras del encaje ya no existe.' };
  }
  if (faceAId === faceBId) {
    return { ok: false, error: 'Elige dos caras enfrentadas de objetos distintos.' };
  }
  const groupA = model.getGroupForEntity({ faceId: faceAId });
  const groupB = model.getGroupForEntity({ faceId: faceBId });
  if (!groupA || !groupB) {
    return {
      ok: false,
      error: 'Las dos caras deben pertenecer a objetos. Crea un objeto con la geometría de cada pieza.',
    };
  }
  if (groupA.id === groupB.id) {
    return { ok: false, error: 'Las dos caras deben ser de objetos distintos.' };
  }
  if (!isClosedSolid(model, groupA.id)) {
    return {
      ok: false,
      error: `«${groupA.name}» no es un sólido cerrado. Revisa que no tenga caras abiertas.`,
    };
  }
  if (!isClosedSolid(model, groupB.id)) {
    return {
      ok: false,
      error: `«${groupB.name}» no es un sólido cerrado. Revisa que no tenga caras abiertas.`,
    };
  }

  const nA = normalize3(faceA.normal);
  const nB = normalize3(faceB.normal);
  if (len3(nA) < 0.5 || len3(nB) < 0.5) {
    return { ok: false, error: 'Alguna de las caras no tiene una normal válida.' };
  }
  if (dot3(nA, nB) > -0.999) {
    return {
      ok: false,
      error: 'Las caras deben ser paralelas y mirarse: sus normales tienen que ser opuestas.',
    };
  }

  const loopsA = faceLoops(model, faceA);
  const loopsB = faceLoops(model, faceB);
  if (!loopsA || !loopsB) {
    return { ok: false, error: 'Alguna de las caras tiene un contorno no válido.' };
  }
  const pA = loopsA.outer[0];
  const pB = loopsB.outer[0];
  const separation = dot3(nA, sub3(pB, pA));
  if (separation < -CONTACT_TOLERANCE) {
    return {
      ok: false,
      error: 'Las piezas se solapan en esa zona. Separa un poco las caras para crear la unión.',
    };
  }

  const centroidB = faceCentroid(model, faceB) || pB;
  const origin = sub3(centroidB, scale3(nA, dot3(nA, sub3(centroidB, pA))));
  const basis = planeBasis(nA);
  return {
    ok: true,
    contact: {
      groupAId: groupA.id,
      groupBId: groupB.id,
      faceAId,
      faceBId,
      origin,
      normal: nA,
      u: basis.u,
      v: basis.v,
      separation,
    },
  };
}

interface Vec2 {
  x: number;
  y: number;
}

function rotateSection(section: Vec2[], angle: number): Vec2[] {
  if (Math.abs(angle) < 1e-12) return section;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return section.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }));
}

function circleSection(
  radius: number,
  segments: number,
  antiRotation: boolean,
  flatY: number
): Vec2[] {
  const circle: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    circle.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius });
  }
  if (!antiRotation) return circle;

  // Recorta el polígono por el semiplano y <= flatY (Sutherland–Hodgman) para que el plano
  // antigiro sea una cuerda real del polígono y no un aplastamiento de los vértices.
  const clipped: { p: Vec2; cut: boolean }[] = [];
  for (let i = 0; i < circle.length; i++) {
    const p = circle[i];
    const q = circle[(i + 1) % circle.length];
    const pIn = p.y <= flatY;
    const qIn = q.y <= flatY;
    if (pIn) clipped.push({ p, cut: false });
    if (pIn !== qIn) {
      const t = (flatY - p.y) / (q.y - p.y);
      clipped.push({ p: { x: p.x + (q.x - p.x) * t, y: flatY }, cut: true });
    }
  }
  // Un vértice del círculo muy cerca del punto de corte dejaría un lado diminuto que las
  // booleanas (claves cuantizadas a 0,1 mm) funden y dejan la superficie abierta: se quita
  // el vértice del círculo y el lado del plano llega hasta el siguiente. Quitar un vértice
  // de un polígono convexo lo mantiene convexo.
  const chord = 2 * radius * Math.sin(Math.PI / segments);
  const minEdge = chord * 0.35;
  const near = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y) < minEdge;
  return clipped
    .filter((entry, i) => {
      if (entry.cut) return true;
      const prev = clipped[(i - 1 + clipped.length) % clipped.length];
      const next = clipped[(i + 1) % clipped.length];
      return !((prev.cut && near(prev.p, entry.p)) || (next.cut && near(next.p, entry.p)));
    })
    .map((entry) => entry.p);
}

function sectionFor(
  type: JointType,
  size: number,
  expand: number,
  segments: number,
  antiRotation: boolean
): Vec2[] {
  if (type === 'dowel' || type === 'loosePin') {
    // Sección base (con el plano antigiro recortado) y desfase paralelo: la holgura o el
    // chaflán quedan iguales en todos los lados, también junto al plano.
    return offsetConvexSection(
      circleSection(size / 2, segments, antiRotation, size * 0.15),
      expand
    );
  }
  if (type === 'rect') {
    const half = size / 2;
    return offsetConvexSection(
      [
        { x: -half, y: -half },
        { x: half, y: -half },
        { x: half, y: half },
        { x: -half, y: half },
      ],
      expand
    );
  }
  // Cola de milano: trapecio con la base más estrecha que la punta. Se inserta a lo largo de
  // la normal, así que actúa como espiga antigiro con sección trapezoidal.
  const baseHalf = size * 0.3;
  const topHalf = size * 0.5;
  const halfHeight = size * 0.35;
  return offsetConvexSection(
    [
      { x: -baseHalf, y: -halfHeight },
      { x: baseHalf, y: -halfHeight },
      { x: topHalf, y: halfHeight },
      { x: -topHalf, y: halfHeight },
    ],
    expand
  );
}

/**
 * Desfase paralelo de un polígono convexo CCW: cada lado se aleja `offset` por su normal
 * exterior, de modo que la holgura (o el chaflán) es la misma en los lados inclinados.
 */
function offsetConvexSection(section: Vec2[], offset: number): Vec2[] {
  if (Math.abs(offset) < 1e-15) return section;
  const n = section.length;
  const normals = section.map((p, i) => {
    const q = section[(i + 1) % n];
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: dy / len, y: -dx / len };
  });
  return section.map((p, i) => {
    const n1 = normals[(i - 1 + n) % n];
    const n2 = normals[i];
    const k = offset / (1 + n1.x * n2.x + n1.y * n2.y);
    return { x: p.x + (n1.x + n2.x) * k, y: p.y + (n1.y + n2.y) * k };
  });
}

interface PrismRing {
  w: number;
  section: Vec2[];
}

function worldFromSection(contact: JointContact, p: Vec2, w: number): Vec3 {
  return add3(
    contact.origin,
    add3(
      scale3(contact.u, p.x),
      add3(scale3(contact.v, p.y), scale3(contact.normal, w))
    )
  );
}

function buildPrism(contact: JointContact, rings: PrismRing[]): Vec3[][] {
  const sorted = [...rings].sort((a, b) => a.w - b.w);
  const count = sorted[0]?.section.length ?? 0;
  if (sorted.length < 2 || count < 3) return [];
  if (sorted.some((ring) => ring.section.length !== count)) return [];

  const loops = sorted.map((ring) =>
    ring.section.map((p) => worldFromSection(contact, p, ring.w))
  );
  const polygons: Vec3[][] = [];
  polygons.push([...loops[0]].reverse());
  polygons.push([...loops[loops.length - 1]]);
  const sectionsEqual = (a: Vec2[], b: Vec2[]) =>
    a.length === b.length && a.every((p, i) => Math.abs(p.x - b[i].x) < 1e-12 && Math.abs(p.y - b[i].y) < 1e-12);

  for (let i = 0; i + 1 < loops.length; i++) {
    const lower = loops[i];
    const upper = loops[i + 1];
    const quads = sectionsEqual(sorted[i].section, sorted[i + 1].section);
    for (let j = 0; j < count; j++) {
      const j2 = (j + 1) % count;
      if (quads) {
        polygons.push([lower[j], lower[j2], upper[j2], upper[j]]);
      } else {
        // La transición del chaflán puede tener los cuatro vértices no coplanares.
        polygons.push([lower[j], lower[j2], upper[j2]]);
        polygons.push([lower[j], upper[j2], upper[j]]);
      }
    }
  }
  return polygons;
}

interface ResolvedJointOptions {
  type: JointType;
  size: number;
  depth: number;
  clearance: number;
  chamfer: number;
  segments: number;
  angle: number;
}

export function resolveJointOptions(options: JointOptions): ResolvedJointOptions | null {
  const size = options.size;
  const depth = options.depth;
  if (!Number.isFinite(size) || size <= 0) return null;
  if (!Number.isFinite(depth) || depth <= 0) return null;
  const clearance = Math.max(0, options.clearance ?? DEFAULT_JOINT_CLEARANCE);
  const chamfer = Math.max(0, options.chamfer ?? DEFAULT_JOINT_CHAMFER);
  const segments = Math.max(3, Math.min(256, Math.round(options.segments ?? DEFAULT_JOINT_SEGMENTS)));
  const angle = Number.isFinite(options.angle) ? options.angle! : 0;
  return { type: options.type, size, depth, clearance, chamfer, segments, angle };
}

/**
 * Genera el macho y la hembra de un encaje. La hembra es el macho agrandado con la holgura
 * por lado y un chaflán de entrada; en la clavija suelta se añade además el agujero de A.
 * Todos los sólidos se devuelven como polígonos de caras en coordenadas del modelo.
 */
export function generateJointGeometry(
  contact: JointContact,
  options: JointOptions
): JointGeometry | null {
  const resolved = resolveJointOptions(options);
  if (!resolved) return null;
  const { type, size, depth, clearance, chamfer, segments, angle } = resolved;
  const antiRotation = type === 'dowel';
  const sep = Math.max(0, contact.separation);
  const embed = Math.min(depth, Math.max(0.001, Math.min(size, depth) * 0.6));
  const chamferDepth = Math.min(chamfer, depth * 0.4);
  /** Solape entre la entrada y el agujero principal para que la resta sea continua. */
  const stepOverlap = Math.min(0.0002, chamferDepth * 0.25);

  const section = (expand: number) =>
    rotateSection(sectionFor(type, size, expand, segments, antiRotation), angle);

  /**
   * Agujero escalonado: una entrada más ancha (chaflán) y el agujero principal. Para la
   * operación booleana se resta como dos cilindros/prismas rectos, sin hombros inclinados:
   * el hombro plano lo crea la propia pieza. `direction` es +1 hacia B y -1 hacia A.
   */
  const buildHole = (entryW: number, direction: 1 | -1, endW: number) => {
    const entryEnd = entryW + direction * chamferDepth;
    const hasChamfer = chamferDepth > EPS;
    const entry = hasChamfer
      ? buildPrism(contact, [
          { w: entryW, section: section(clearance + chamfer) },
          { w: entryEnd, section: section(clearance + chamfer) },
        ])
      : undefined;
    const mainStart = hasChamfer ? entryEnd - direction * stepOverlap : entryW;
    const main = buildPrism(contact, [
      { w: mainStart, section: section(clearance) },
      { w: endW, section: section(clearance) },
    ]);
    const full = hasChamfer
      ? buildPrism(contact, [
          { w: entryW, section: section(clearance + chamfer) },
          { w: entryEnd, section: section(clearance + chamfer) },
          { w: entryEnd, section: section(clearance) },
          { w: endW, section: section(clearance) },
        ])
      : main;
    const entryVolume = entry ? validateJointSolid(entry)?.volume ?? 0 : 0;
    const mainVolume = validateJointSolid(main)?.volume ?? 0;
    const mainLength = Math.abs(endW - mainStart);
    const overlapVolume =
      hasChamfer && mainLength > EPS ? (mainVolume * stepOverlap) / mainLength : 0;
    return { full, entry, main, expectedVolume: entryVolume + mainVolume - overlapVolume };
  };

  // Holgura de fondo: los agujeros son `clearance` más profundos que el macho, para que una
  // rebaba o sobreextrusión en el fondo no impida que las caras de contacto asienten.
  const femaleHole = buildHole(sep - ENTRY_OUTSET, 1, sep + depth + clearance);
  const female = femaleHole.full;

  if (type === 'loosePin') {
    const male = buildPrism(contact, [
      { w: -depth, section: section(0) },
      { w: sep + depth, section: section(0) },
    ]);
    const holeA = buildHole(ENTRY_OUTSET, -1, -depth - clearance);
    return {
      male,
      female,
      femaleEntry: femaleHole.entry,
      femaleMain: femaleHole.main,
      expectedVolume: femaleHole.expectedVolume,
      holeA: holeA.full,
      holeAEntry: holeA.entry,
      holeAMain: holeA.main,
      holeAExpectedVolume: holeA.expectedVolume,
    };
  }

  const male = buildPrism(contact, [
    { w: -embed, section: section(0) },
    { w: sep + depth, section: section(0) },
  ]);
  return {
    male,
    female,
    femaleEntry: femaleHole.entry,
    femaleMain: femaleHole.main,
    expectedVolume: femaleHole.expectedVolume,
  };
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

function addPolygonsAsGroup(
  model: BRepModel,
  polygons: Vec3[][],
  name: string
): string | null {
  if (polygons.length === 0) return null;
  const imported = model.importRawFaces(
    polygons.map((points) => ({ points })),
    { placeOnGround: false, softenCoplanar: false }
  );
  if (imported.faceIds.length === 0) return null;
  const selection = emptySelection();
  for (const id of imported.faceIds) selection.faces.add(id);
  for (const id of imported.edgeIds) selection.edges.add(id);
  const group = model.createGroup(selection, name);
  return group?.id ?? null;
}

function pointInFace(model: BRepModel, face: Face, p: Vec3): boolean {
  const loops = faceLoops(model, face);
  if (!loops) return false;
  const basis = planeBasis(face.normal);
  const origin = loops.outer[0];
  const outer = loops.outer.map((q) => projectTo2D(q, origin, basis.u, basis.v));
  const holes = loops.holes.map((hole) =>
    hole.map((q) => projectTo2D(q, origin, basis.u, basis.v))
  );
  const p2 = projectTo2D(p, origin, basis.u, basis.v);
  return pointInFace2D(p2, outer, holes);
}

interface BBoxAlongNormal {
  min: number;
  max: number;
}

function groupBBoxAlongNormal(
  model: BRepModel,
  groupId: string,
  normal: Vec3
): BBoxAlongNormal | null {
  const group = model.groups.get(groupId);
  if (!group) return null;
  let min = Infinity;
  let max = -Infinity;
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
        const w = dot3(normal, p);
        if (w < min) min = w;
        if (w > max) max = w;
      }
    }
  }
  return Number.isFinite(min) ? { min, max } : null;
}

function renameGroup(model: BRepModel, groupId: string, name: string): void {
  const group = model.groups.get(groupId);
  if (group) group.name = name;
}

const THROUGH_ERROR = 'La unión atraviesa la pieza: reduce la profundidad';

/**
 * Aplica un encaje entre dos objetos cerrados:
 *  - espigas: une el macho a A y resta la hembra (desplazada la separación) de B;
 *  - clavija suelta: resta los agujeros en A y B y crea la clavija como objeto aparte.
 * Cada operación booleana valida el volumen quitado; si el agujero atraviesa la pieza o algo
 * falla, se restaura el snapshot de seguridad.
 */
export function applyJoint(
  model: BRepModel,
  contact: JointContact,
  options: JointOptions
): JointResult {
  const groupA = model.groups.get(contact.groupAId);
  const groupB = model.groups.get(contact.groupBId);
  if (!groupA || !groupB) {
    return { ok: false, error: 'Alguno de los objetos de la unión ya no existe.', groupIds: [] };
  }
  const faceA = model.faces.get(contact.faceAId);
  const faceB = model.faces.get(contact.faceBId);
  if (!faceA || !faceB) {
    return { ok: false, error: 'Alguna de las caras de la unión ya no existe.', groupIds: [] };
  }
  if (groupA.id === groupB.id) {
    return { ok: false, error: 'La unión necesita dos objetos distintos.', groupIds: [] };
  }
  if (!isClosedSolid(model, groupA.id) || !isClosedSolid(model, groupB.id)) {
    return {
      ok: false,
      error: 'Las dos piezas deben ser sólidos cerrados para crear la unión.',
      groupIds: [],
    };
  }

  const resolved = resolveJointOptions(options);
  if (!resolved) {
    return {
      ok: false,
      error: 'Las medidas de la unión deben ser mayores que cero.',
      groupIds: [],
    };
  }

  // El encaje debe caer dentro de las dos caras enfrentadas.
  const contactNormal = normalize3(contact.normal);
  const originOnB = sub3(
    contact.origin,
    scale3(contactNormal, contact.separation)
  );
  if (!pointInFace(model, faceA, contact.origin) || !pointInFace(model, faceB, originOnB)) {
    return {
      ok: false,
      error: 'El punto del encaje debe estar dentro de las dos caras enfrentadas.',
      groupIds: [],
    };
  }

  const geometry = generateJointGeometry(contact, options);
  if (!geometry) {
    return { ok: false, error: 'No se pudo generar la geometría de la unión.', groupIds: [] };
  }
  // Valida la superficie generada antes de tocar el modelo.
  const female = validateJointSolid(geometry.female);
  const male = validateJointSolid(geometry.male);
  if (!female || !male) {
    return { ok: false, error: 'La geometría de la unión no es un sólido válido.', groupIds: [] };
  }

  const nameA = groupA.name;
  const nameB = groupB.name;
  const originW = dot3(contactNormal, contact.origin);
  const bboxB = groupBBoxAlongNormal(model, groupB.id, contactNormal);
  if (
    bboxB &&
    originW + contact.separation + resolved.depth + resolved.clearance >= bboxB.max - EPS
  ) {
    return { ok: false, error: THROUGH_ERROR, groupIds: [] };
  }
  if (resolved.type === 'loosePin' && geometry.holeA) {
    const bboxA = groupBBoxAlongNormal(model, groupA.id, contactNormal);
    const holeA = validateJointSolid(geometry.holeA);
    if (!holeA) {
      return { ok: false, error: 'No se pudo generar el agujero de la clavija.', groupIds: [] };
    }
    if (bboxA && originW - resolved.depth - resolved.clearance <= bboxA.min + EPS) {
      return { ok: false, error: THROUGH_ERROR, groupIds: [] };
    }
  }

  const backup = model.serialize();
  try {
    let currentA: string = groupA.id;
    let currentB: string = groupB.id;

    const subtractCutter = (
      targetId: string,
      polygons: Vec3[][],
      targetName: string
    ): { ok: boolean; error?: string; groupId?: string } => {
      if (!polygons || polygons.length === 0) return { ok: true, groupId: targetId };
      const cutterId = addPolygonsAsGroup(model, polygons, 'Encaje (hembra)');
      if (!cutterId) return { ok: false, error: 'No se pudo preparar el agujero.' };
      const res = executeSolidTools(model, {
        operation: 'subtract',
        groupIds: [targetId, cutterId],
        targetGroupId: targetId,
        cutterGroupId: cutterId,
      });
      if (!res.ok || res.resultGroupIds.length === 0) {
        return { ok: false, error: res.error || 'No se pudo restar el agujero.' };
      }
      const resultId = res.resultGroupIds[0];
      renameGroup(model, resultId, targetName);
      return { ok: true, groupId: resultId };
    };

    const subtractHole = (
      targetId: string,
      hole: { full: Vec3[][]; entry?: Vec3[][]; main: Vec3[][] },
      expectedVolume: number,
      targetName: string
    ): { ok: boolean; error?: string; groupId?: string } => {
      const before = groupSolidVolume(model, targetId);
      let current = targetId;
      if (hole.entry && hole.entry.length > 0) {
        const entry = subtractCutter(current, hole.entry, targetName);
        if (!entry.ok || !entry.groupId) return entry;
        current = entry.groupId;
      }
      const main = subtractCutter(current, hole.main, targetName);
      if (!main.ok || !main.groupId) return main;
      current = main.groupId;

      const after = groupSolidVolume(model, current);
      const removed = before - after;
      const tolerance = Math.max(expectedVolume * 0.08, 1e-13);
      if (Math.abs(removed - expectedVolume) > tolerance) {
        return { ok: false, error: THROUGH_ERROR };
      }
      return { ok: true, groupId: current };
    };

    if (resolved.type === 'loosePin') {
      if (!geometry.holeA || !geometry.holeAMain || !geometry.femaleMain) {
        throw new Error('Falta el agujero de la clavija.');
      }
      const holeA = subtractHole(
        currentA,
        { full: geometry.holeA, entry: geometry.holeAEntry, main: geometry.holeAMain },
        geometry.holeAExpectedVolume ?? jointSolidVolume(geometry.holeA),
        nameA
      );
      if (!holeA.ok || !holeA.groupId) {
        model.deserialize(backup);
        return { ok: false, error: holeA.error || THROUGH_ERROR, groupIds: [] };
      }
      currentA = holeA.groupId;

      const holeB = subtractHole(
        currentB,
        { full: geometry.female, entry: geometry.femaleEntry, main: geometry.femaleMain },
        geometry.expectedVolume,
        nameB
      );
      if (!holeB.ok || !holeB.groupId) {
        model.deserialize(backup);
        return { ok: false, error: holeB.error || THROUGH_ERROR, groupIds: [] };
      }
      currentB = holeB.groupId;

      const pinId = addPolygonsAsGroup(model, geometry.male, 'Clavija');
      if (!pinId) throw new Error('No se pudo crear la clavija.');
      model.weldAndCleanup();
      model.pruneGroups();
      return {
        ok: true,
        groupIds: [currentA, currentB, pinId],
        message: `Clavija suelta creada: dos agujeros y una clavija aparte (${JOINT_TYPE_LABELS[resolved.type]}).`,
      };
    }

    const maleId = addPolygonsAsGroup(model, geometry.male, 'Encaje (macho)');
    if (!maleId) throw new Error('No se pudo preparar el macho.');
    const union = executeSolidTools(model, {
      operation: 'union',
      groupIds: [currentA, maleId],
    });
    if (!union.ok || union.resultGroupIds.length === 0) {
      model.deserialize(backup);
      return { ok: false, error: union.error || 'No se pudo unir el macho a la pieza A.', groupIds: [] };
    }
    currentA = union.resultGroupIds[0];
    renameGroup(model, currentA, nameA);

    if (!geometry.femaleMain) throw new Error('Falta el agujero de la pieza B.');
    const holeB = subtractHole(
      currentB,
      { full: geometry.female, entry: geometry.femaleEntry, main: geometry.femaleMain },
      geometry.expectedVolume,
      nameB
    );
    if (!holeB.ok || !holeB.groupId) {
      model.deserialize(backup);
      return { ok: false, error: holeB.error || THROUGH_ERROR, groupIds: [] };
    }
    currentB = holeB.groupId;

    model.weldAndCleanup();
    model.pruneGroups();
    return {
      ok: true,
      groupIds: [currentA, currentB],
      message: `${JOINT_TYPE_LABELS[resolved.type]} creada entre «${nameA}» y «${nameB}».`,
    };
  } catch (error) {
    model.deserialize(backup);
    return {
      ok: false,
      error: `No se pudo crear la unión: ${(error as Error).message}.`,
      groupIds: [],
    };
  }
}

function validateJointSolid(polygons: Vec3[][]): { volume: number } | null {
  if (polygons.length === 0) return null;
  const result = validateResultPolygons(
    polygons.map((points) => ({
      points,
      holes: [],
      frontMaterial: 'col_cream',
      backMaterial: 'col_cream',
      normal: computePolygonNormal(points),
    }))
  );
  return result.closed ? { volume: result.volume } : null;
}

export function jointSolidVolume(polygons: Vec3[][]): number {
  return validateJointSolid(polygons)?.volume ?? 0;
}











