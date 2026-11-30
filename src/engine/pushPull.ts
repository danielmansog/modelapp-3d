import { Edge, EntityGroup, Face, Vec3 } from './types';
import { BRepModel } from './model';
import {
  EPS,
  add3,
  canonicalPlaneKey,
  cloneV3,
  computePolygonNormal,
  cross3,
  dot3,
  interiorPointOfPolygon2D,
  len3,
  normalize3,
  planeBasis,
  planeFromPointNormal,
  pointInFace2D,
  pointOnSegmentStrict,
  projectTo2D,
  scale3,
  signedDistToPlane,
  sub3,
} from './math';

export interface PushPullPreview {
  capLoops: Vec3[][];
  sideQuads: [Vec3, Vec3, Vec3, Vec3][];
  throughCut: boolean;
  valid: boolean;
}

function getFaceLoops3D(model: BRepModel, face: Face): { outer: Vec3[]; holes: Vec3[][] } | null {
  const outer = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (outer.length < 3 || outer.length !== face.outerLoop.length) return null;
  const holes = face.holes
    .map((h) => h.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[])
    .filter((h) => h.length >= 3);
  return { outer, holes };
}

/**
 * Parte de la previsualización de Empujar/Tirar que no depende de la distancia: qué bordes llevan
 * pared y si la cara se desliza o se empuja en parte. Recorre el modelo (vecinos de cada borde),
 * así que la herramienta la calcula una vez al elegir la cara y la reutiliza al arrastrar.
 */
export interface PushPullAnalysis {
  faceId: string;
  /** Deslizamiento puro posible (sin paredes nuevas) si no se copia. */
  canPureSlide: boolean;
  /** Empuje parcial posible: sólo llevan pared los bordes marcados en `wallEdges`. */
  canMixed: boolean;
  /** Por bucle (exterior y huecos), qué bordes llevan pared en el empuje parcial. */
  wallEdges: boolean[][];
}

export function analyzePushPullFace(model: BRepModel, faceId: string): PushPullAnalysis | null {
  const face = model.faces.get(faceId);
  if (!face) return null;
  const boundary = classifyBoundary(model, face);
  const isFreeStanding = boundary
    ? boundary.some((info) => info.neighbors.length === 0)
    : model.getFaceBoundingEdgeIds(face).some((eId) => model.getFacesForEdge(eId).length <= 1);
  const hasStay = Boolean(boundary?.some((info) => info.stay));
  const hasMove = Boolean(boundary?.some((info) => !info.stay && info.neighbors.length > 0));
  const canPureSlide = !isFreeStanding && Boolean(boundary) && !hasStay && canPureSlideFace(model, face);

  const wallBoundary = boundary ? promoteNonFollowingEdges(face, boundary) : null;
  const canMixed =
    !isFreeStanding &&
    !canPureSlide &&
    hasStay &&
    hasMove &&
    Boolean(wallBoundary) &&
    sideShellFollowsPush(model, face, wallBoundary!);

  const wallEdges = [face.outerLoop, ...face.holes].map((loop) => loop.map(() => false));
  for (const info of wallBoundary ?? []) {
    if (info.stay) wallEdges[info.loopIndex][info.index] = true;
  }
  return { faceId, canPureSlide, canMixed, wallEdges };
}

export function computePushPullPreview(
  model: BRepModel,
  faceId: string,
  distance: number,
  createCopy = false,
  analysis?: PushPullAnalysis | null
): PushPullPreview | null {
  const face = model.faces.get(faceId);
  if (!face) return null;
  const loops = getFaceLoops3D(model, face);
  if (!loops) return null;
  const info = analysis && analysis.faceId === faceId ? analysis : analyzePushPullFace(model, faceId);
  if (!info) return null;

  const delta = scale3(face.normal, distance);
  const capOuter = loops.outer.map((p) => add3(p, delta));
  const capHoles = loops.holes.map((h) => h.map((p) => add3(p, delta)));

  const pureSlide = !createCopy && info.canPureSlide;
  const mixed = !createCopy && info.canMixed;

  // Preview only the walls that will actually be created: none for a pure slide, only the
  // wall edges for a partial push (mixed), and all edges for a normal extrusion.
  const sideQuads: [Vec3, Vec3, Vec3, Vec3][] = [];
  const collectQuads = (ring: Vec3[], capRing: Vec3[], loopIndex: number) => {
    for (let i = 0; i < ring.length; i++) {
      if (mixed && !info.wallEdges[loopIndex]?.[i]) continue;
      const next = (i + 1) % ring.length;
      sideQuads.push([ring[i], ring[next], capRing[next], capRing[i]]);
    }
  };
  if (!pureSlide) {
    collectQuads(loops.outer, capOuter, 0);
    for (let i = 0; i < loops.holes.length; i++) {
      collectQuads(loops.holes[i], capHoles[i], i + 1);
    }
  }

  const throughCut = !createCopy && distance < -EPS && Boolean(findThroughCutTarget(model, face, capOuter));

  return {
    capLoops: [capOuter, ...capHoles],
    sideQuads,
    throughCut,
    valid: Math.abs(distance) > EPS,
  };
}

/** Flips a freshly built side wall whose normal points into the solid. */
function orientWallOutward(
  model: BRepModel,
  face: Face,
  expectations: { point: Vec3; outward: Vec3 }[]
): void {
  const plane = model.getFacePlane(face);
  if (!plane) return;
  const n = normalize3(face.normal);
  for (const exp of expectations) {
    if (Math.abs(dot3(exp.outward, n)) < 0.99) continue;
    if (Math.abs(signedDistToPlane(exp.point, plane)) > 1e-6) continue;
    if (dot3(exp.outward, n) < 0) model.reverseFace(face.id);
    return;
  }
}

function findThroughCutTarget(model: BRepModel, sourceFace: Face, capOuter: Vec3[]): Face | null {
  if (capOuter.length < 3) return null;
  const capPlane = planeFromPointNormal(capOuter[0], sourceFace.normal);
  const capKey = canonicalPlaneKey(capPlane);

  const { origin, u, v } = planeBasis(sourceFace.normal);
  const cap2D = capOuter.map((p) => projectTo2D(p, origin, u, v));
  const samplePt = interiorPointOfPolygon2D(cap2D);

  for (const candidate of model.faces.values()) {
    if (candidate.id === sourceFace.id) continue;
    const cPlane = model.getFacePlane(candidate);
    if (!cPlane) continue;
    if (canonicalPlaneKey(cPlane) !== capKey) continue;

    const cOuter2D = candidate.outerLoop
      .map((id) => model.vertices.get(id)?.p)
      .filter(Boolean)
      .map((p) => projectTo2D(p!, origin, u, v));
    const cHoles2D = candidate.holes.map((h) =>
      h
        .map((id) => model.vertices.get(id)?.p)
        .filter(Boolean)
        .map((p) => projectTo2D(p!, origin, u, v))
    );

    if (cOuter2D.length >= 3 && pointInFace2D(samplePt, cOuter2D, cHoles2D)) {
      return candidate;
    }
  }
  return null;
}

interface BoundaryEdgeInfo {
  edge: Edge;
  a: string;
  b: string;
  loopIndex: number;
  index: number;
  /** The adjacent face lies in the same plane and stays in place while this face is pushed. */
  stay: boolean;
  neighbors: Face[];
}

function facesAreCoplanar(model: BRepModel, a: Face, b: Face): boolean {
  if (Math.abs(dot3(a.normal, b.normal)) < 0.995) return false;
  const pa = model.getFacePlane(a);
  const pb = model.getFacePlane(b);
  return Boolean(pa && pb && canonicalPlaneKey(pa) === canonicalPlaneKey(pb));
}

/** Classifies every boundary edge of `face` and its neighbours (stay = coplanar, move = solid side). */
function classifyBoundary(model: BRepModel, face: Face): BoundaryEdgeInfo[] | null {
  const loops = [face.outerLoop, ...face.holes];
  const out: BoundaryEdgeInfo[] = [];
  for (let loopIndex = 0; loopIndex < loops.length; loopIndex++) {
    const loop = loops[loopIndex];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const edge = model.findEdgeBetween(a, b);
      if (!edge) return null;
      const neighbors = model.getFacesForEdge(edge.id).filter((f) => f.id !== face.id);
      const stay = neighbors.some((other) => facesAreCoplanar(model, face, other));
      out.push({ edge, a, b, loopIndex, index: i, stay, neighbors });
    }
  }
  return out;
}

/** Removes consecutive duplicated vertex ids left behind after re-pointing a loop. */
function dedupeLoop(loop: string[]): string[] {
  const out: string[] = [];
  for (const id of loop) {
    if (out.length === 0 || out[out.length - 1] !== id) out.push(id);
  }
  if (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
  return out;
}

function replaceVertexInFace(face: Face, oldId: string, newId: string): void {
  const replace = (loop: string[]) => loop.map((id) => (id === oldId ? newId : id));
  face.outerLoop = dedupeLoop(replace(face.outerLoop));
  face.holes = face.holes.map((h) => dedupeLoop(replace(h))).filter((h) => h.length >= 3);
}

/** Inserts `insertId` in a loop, next to `anchorId` on the side of the edge `anchorId-orientId`. */
function insertVertexInFace(
  face: Face,
  anchorId: string,
  orientId: string,
  insertId: string
): void {
  const insert = (loop: string[]): string[] => {
    const out: string[] = [];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      out.push(a);
      if (a === anchorId && b === orientId) out.push(insertId);
      else if (a === orientId && b === anchorId) out.push(insertId);
    }
    return out;
  };
  face.outerLoop = insert(face.outerLoop);
  face.holes = face.holes.map(insert);
}

function addEntitiesToGroup(
  group: EntityGroup | null,
  edgeIds: string[],
  faceIds: string[]
): void {
  if (!group) return;
  for (const id of edgeIds) if (!group.edgeIds.includes(id)) group.edgeIds.push(id);
  for (const id of faceIds) if (!group.faceIds.includes(id)) group.faceIds.push(id);
}

/**
 * In a partial push the boundary vertices that are not on a coplanar (stay) edge slide along the
 * face normal and drag their side faces with them. That only keeps the solid's shape when every
 * other face touching those vertices contains the push direction and every other edge there is
 * parallel to it (vertical walls for a horizontal cap). A sloped side face, or a coplanar face
 * touching only at a vertex, would be tilted or bent: in that case the classic extrusion is used.
 */
function sideShellFollowsPush(model: BRepModel, face: Face, boundary: BoundaryEdgeInfo[]): boolean {
  const n = normalize3(face.normal);
  const stayVerts = new Set<string>();
  for (const info of boundary) {
    if (!info.stay) continue;
    stayVerts.add(info.a);
    stayVerts.add(info.b);
  }
  const movedVerts = new Set<string>();
  for (const loop of [face.outerLoop, ...face.holes]) {
    for (const vid of loop) if (!stayVerts.has(vid)) movedVerts.add(vid);
  }
  if (movedVerts.size === 0) return true;

  for (const other of model.faces.values()) {
    if (other.id === face.id) continue;
    const touches =
      other.outerLoop.some((vid) => movedVerts.has(vid)) ||
      other.holes.some((hole) => hole.some((vid) => movedVerts.has(vid)));
    if (touches && Math.abs(dot3(normalize3(other.normal), n)) > 0.005) return false;
  }

  const faceEdgeIds = new Set(boundary.map((info) => info.edge.id));
  for (const vid of movedVerts) {
    for (const e of model.getEdgesForVertex(vid)) {
      if (faceEdgeIds.has(e.id)) continue;
      const p1 = model.vertices.get(e.v1)?.p;
      const p2 = model.vertices.get(e.v2)?.p;
      if (!p1 || !p2) continue;
      const dir = normalize3(sub3(p2, p1));
      if (len3(dir) < 0.5) continue;
      if (Math.abs(dot3(dir, n)) < 0.995) return false;
    }
  }
  return true;
}

/**
 * For a partial push, a boundary edge whose side face does not contain the push direction (a
 * sloped side, a chamfer…) cannot follow the cap without tilting that face: it is treated like a
 * coplanar edge and gets its own wall, so the sloped face keeps its plane.
 */
function promoteNonFollowingEdges(face: Face, boundary: BoundaryEdgeInfo[]): BoundaryEdgeInfo[] {
  const n = normalize3(face.normal);
  return boundary.map((info) => {
    if (info.stay || info.neighbors.length !== 1) return info;
    const follows = Math.abs(dot3(normalize3(info.neighbors[0].normal), n)) <= 0.005;
    return follows ? info : { ...info, stay: true };
  });
}

/** Replaces the loop step a→b (or b→a) of a face with a→aCap→bCap→b: the notch of the step. */
function notchFaceEdge(face: Face, a: string, b: string, aCap: string, bCap: string): boolean {
  let done = false;
  const notch = (loop: string[]): string[] => {
    const out: string[] = [];
    for (let i = 0; i < loop.length; i++) {
      const cur = loop[i];
      const next = loop[(i + 1) % loop.length];
      out.push(cur);
      if (done) continue;
      if (cur === a && next === b) {
        out.push(aCap, bCap);
        done = true;
      } else if (cur === b && next === a) {
        out.push(bCap, aCap);
        done = true;
      }
    }
    return out;
  };
  face.outerLoop = notch(face.outerLoop);
  face.holes = face.holes.map(notch);
  return done;
}

/**
 * Partial push/pull on a face that has both coplanar neighbours (which stay put) and side faces
 * (which follow the moved boundary). This is the usual "push one half of a split top face":
 * only the edges shared with coplanar faces get a new vertical wall; the outer side faces are
 * stretched down instead of being duplicated, so no extra side walls are left behind.
 *
 * Returns null when the junction geometry cannot be represented (the caller falls back to the
 * classic extrusion path).
 */
function executeMixedPushPull(
  model: BRepModel,
  face: Face,
  boundary: BoundaryEdgeInfo[],
  distance: number
): { newFaceId: string | null } | null {
  boundary = promoteNonFollowingEdges(face, boundary);
  if (!sideShellFollowsPush(model, face, boundary)) return null;
  const n = cloneV3(face.normal);
  const delta = scale3(n, distance);
  const loops = [face.outerLoop, ...face.holes];
  const faceEdgeIds = new Set(boundary.map((b) => b.edge.id));
  const materialInsidePrism = distance > 0;
  const frontMat = face.frontMaterial;
  const backMat = face.backMaterial;
  const group = model.getGroupForEntity({ faceId: face.id });

  // Vertices on a stay edge keep their old position (the coplanar neighbour stays) and the cap
  // gets a translated duplicate. The rest of the boundary vertices simply move with the cap.
  const stayVerts = new Set<string>();
  for (const info of boundary) {
    if (!info.stay) continue;
    stayVerts.add(info.a);
    stayVerts.add(info.b);
  }
  const movedBoundaryVerts = new Set<string>();
  for (const loop of loops) {
    for (const vid of loop) {
      if (!stayVerts.has(vid)) movedBoundaryVerts.add(vid);
    }
  }

  // For every stay vertex, collect the side faces that follow a moved edge of this face.
  const notchEdges: { faceId: string; a: string; b: string }[] = [];
  const moveEntriesAtVertex = new Map<
    string,
    { faceId: string; edge: Edge; other: string }[]
  >();
  for (const info of boundary) {
    if (info.stay) continue;
    if (info.neighbors.length !== 1) return null; // non-manifold edge: keep the classic path
    const neighbor = info.neighbors[0];
    if (stayVerts.has(info.a) && stayVerts.has(info.b)) {
      // Both ends keep a wall: the side face gets a notch down to the cap edge.
      notchEdges.push({ faceId: neighbor.id, a: info.a, b: info.b });
      continue;
    }
    const add = (vid: string, other: string) => {
      const list = moveEntriesAtVertex.get(vid) ?? [];
      list.push({ faceId: neighbor.id, edge: info.edge, other });
      moveEntriesAtVertex.set(vid, list);
    };
    if (stayVerts.has(info.a)) add(info.a, info.b);
    if (stayVerts.has(info.b)) add(info.b, info.a);
  }

  const capPosition = (vid: string): Vec3 | null => {
    const v = model.vertices.get(vid);
    return v ? add3(v.p, delta) : null;
  };

  interface StayPlan {
    mode: 'none' | 'split' | 'insert';
    /** Existing edges (not belonging to the pushed face) split at the translated vertex. */
    edges: Edge[];
    insert?: { faceId: string; other: string };
  }

  // Preflight: classify how each stay vertex joins the moving side shell.
  const stayPlans = new Map<string, StayPlan>();
  for (const vid of stayVerts) {
    const capP = capPosition(vid);
    if (!capP) return null;
    const entries = moveEntriesAtVertex.get(vid) ?? [];
    if (entries.length === 0) {
      stayPlans.set(vid, { mode: 'none', edges: [] });
      continue;
    }

    const edges: Edge[] = [];
    for (const e of model.getEdgesForVertex(vid)) {
      if (faceEdgeIds.has(e.id)) continue;
      const otherId = e.v1 === vid ? e.v2 : e.v1;
      const otherP = model.vertices.get(otherId)?.p;
      if (!otherP) continue;
      if (movedBoundaryVerts.has(otherId)) return null;
      if (pointOnSegmentStrict(capP, model.vertices.get(vid)!.p, otherP, EPS).on) {
        edges.push(e);
      }
    }

    if (edges.length > 0) {
      stayPlans.set(vid, { mode: 'split', edges });
      continue;
    }

    // No edge along the push direction: the cap vertex is inserted inside the side face,
    // creating the riser edge of the step (e.g. a strip touching the outer border).
    const faces = new Set(entries.map((e) => e.faceId));
    const edgesAtVertex = new Set(entries.map((e) => e.edge.id));
    if (faces.size !== 1 || edgesAtVertex.size !== 1) return null;
    stayPlans.set(vid, { mode: 'insert', edges: [], insert: entries[0] });
  }

  // Notches: the side face must exist, must not also follow the cap at those vertices, and the
  // pushed cap must not land on an existing edge there (that case needs a split, not a notch).
  for (const notch of notchEdges) {
    if (!model.faces.has(notch.faceId)) return null;
    for (const vid of [notch.a, notch.b]) {
      if ((moveEntriesAtVertex.get(vid) ?? []).some((e) => e.faceId === notch.faceId)) return null;
      const p = model.vertices.get(vid)?.p;
      const capP = capPosition(vid);
      if (!p || !capP) return null;
      for (const e of model.getEdgesForVertex(vid)) {
        if (faceEdgeIds.has(e.id)) continue;
        const otherP = model.vertices.get(e.v1 === vid ? e.v2 : e.v1)?.p;
        if (otherP && pointOnSegmentStrict(capP, p, otherP, EPS).on) return null;
      }
    }
  }

  // Everything from here on mutates the model: verify the remaining prerequisites first.
  for (const loop of loops) {
    for (const vid of loop) {
      if (!model.vertices.has(vid)) return null;
    }
  }
  for (const plan of stayPlans.values()) {
    if (plan.mode === 'insert' && plan.insert && !model.faces.has(plan.insert.faceId)) {
      return null;
    }
  }

  // Interior side of each loop, needed to orient the new walls.
  const interiorOnLeft: boolean[] = [];
  for (let li = 0; li < loops.length; li++) {
    const ring = loops[li]
      .map((id) => model.vertices.get(id)?.p)
      .filter(Boolean) as Vec3[];
    let areaVec = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < ring.length; i++) {
      areaVec = add3(areaVec, cross3(ring[i], ring[(i + 1) % ring.length]));
    }
    const area = dot3(areaVec, n);
    interiorOnLeft.push(li === 0 ? area > 0 : area < 0);
  }

  // 1. Duplicate stay vertices at the cap position.
  const capVid = new Map<string, string>();
  for (const loop of loops) {
    for (const vid of loop) {
      if (capVid.has(vid)) continue;
      const vtx = model.vertices.get(vid)!;
      if (stayVerts.has(vid)) {
        capVid.set(vid, model.createVertex(add3(vtx.p, delta)).id);
      } else {
        capVid.set(vid, vid);
      }
    }
  }

  // 2. Split existing junction edges at the duplicated cap vertices.
  for (const [vid, plan] of stayPlans) {
    if (plan.mode !== 'split') continue;
    const cap = capVid.get(vid);
    if (!cap) continue;
    for (const edge of plan.edges) {
      if (model.edges.has(edge.id)) model.splitEdgeAtVertex(edge.id, cap);
    }
  }

  // 3. Move the free boundary vertices; their neighbour faces follow automatically.
  for (const vid of movedBoundaryVerts) {
    const vtx = model.vertices.get(vid);
    if (vtx) vtx.p = add3(vtx.p, delta);
  }

  const newEdgeIds: string[] = [];

  // 4. Join the side shell at every stay vertex: trim the side face along a split edge, or
  // insert the riser vertex inside the side face when there is no edge along the push.
  for (const [vid, plan] of stayPlans) {
    const cap = capVid.get(vid);
    if (!cap) continue;
    if (plan.mode === 'split') {
      const targets = new Set((moveEntriesAtVertex.get(vid) ?? []).map((e) => e.faceId));
      for (const fid of targets) {
        const neighbor = model.faces.get(fid);
        if (neighbor) replaceVertexInFace(neighbor, vid, cap);
      }
    } else if (plan.mode === 'insert' && plan.insert) {
      const neighbor = model.faces.get(plan.insert.faceId);
      if (neighbor) insertVertexInFace(neighbor, vid, plan.insert.other, cap);
      if (!model.findEdgeBetween(vid, cap)) {
        newEdgeIds.push(model.ensureEdgeBetween(vid, cap).id);
      }
    }
  }

  // Side faces whose edge has a wall at both ends are notched down to the cap edge.
  for (const notch of notchEdges) {
    const neighbor = model.faces.get(notch.faceId);
    const aCap = capVid.get(notch.a);
    const bCap = capVid.get(notch.b);
    if (neighbor && aCap && bCap) notchFaceEdge(neighbor, notch.a, notch.b, aCap, bCap);
  }

  // 5. The original face is replaced by the new cap.
  model.faces.delete(face.id);

  // Original move edges that no longer have faces (their stay endpoint was duplicated).
  for (const info of boundary) {
    if (info.stay) continue;
    if (!model.edges.has(info.edge.id)) continue;
    if (model.getFacesForEdge(info.edge.id).length === 0) model.edges.delete(info.edge.id);
  }

  // 6. Walls only along edges shared with coplanar faces.
  const edgesBeforeWalls = new Set(model.edges.keys());
  const newFaceIds: string[] = [];
  const ensure = (a: string, b: string): Edge => model.ensureEdgeBetween(a, b);
  for (const info of boundary) {
    if (!info.stay) continue;
    const a = info.a;
    const b = info.b;
    const aCap = capVid.get(a)!;
    const bCap = capVid.get(b)!;
    const pa = model.vertices.get(a)!.p;
    const pb = model.vertices.get(b)!.p;
    const left = normalize3(cross3(n, sub3(pb, pa)));
    const awayFromInterior = interiorOnLeft[info.loopIndex] ? scale3(left, -1) : left;
    const outward = materialInsidePrism ? awayFromInterior : scale3(awayFromInterior, -1);

    ensure(a, b);
    ensure(b, bCap);
    ensure(bCap, aCap);
    ensure(aCap, a);
    const loop = [a, b, bCap, aCap];
    let wallNormal = computePolygonNormal(loop.map((id) => model.vertices.get(id)!.p));
    if (dot3(wallNormal, outward) < 0) {
      loop.reverse();
      wallNormal = scale3(wallNormal, -1);
    }
    const wall = model.createFace(loop, wallNormal, frontMat, backMat);
    newFaceIds.push(wall.id);
  }

  // 7. New cap, keeping the loop order (CCW outer / CW holes) and the source materials.
  const capLoops = loops.map((loop) => loop.map((vid) => capVid.get(vid)!));
  for (const loop of capLoops) {
    for (let i = 0; i < loop.length; i++) {
      ensure(loop[i], loop[(i + 1) % loop.length]);
    }
  }
  const cap = model.createFace(capLoops[0], n, frontMat, backMat);
  cap.holes = capLoops.slice(1).map((loop) => [...loop]);
  newFaceIds.push(cap.id);

  for (const id of model.edges.keys()) {
    if (!edgesBeforeWalls.has(id) && !newEdgeIds.includes(id)) newEdgeIds.push(id);
  }
  addEntitiesToGroup(group, newEdgeIds, newFaceIds);
  model.weldAndCleanup();
  return { newFaceId: model.faces.has(cap.id) ? cap.id : null };
}

/**
 * Checks whether a face can be moved by pure vertex sliding (no new side faces needed):
 *  - Every bounding edge is shared by at least 2 faces and none are coplanar with `face`
 *  - Every non-face edge touching a vertex of `face` is parallel to `face.normal`
 *
 * A coplanar neighbour means the face is a sub-face of a larger planar region (a drawn
 * rectangle, a split face from Intersecar caras…): those edges must stay in place, so pushing
 * the face needs a wall (see `executeMixedPushPull`) instead of a pure slide.
 */
function canPureSlideFace(model: BRepModel, face: Face): boolean {
  const faceVertSet = new Set<string>(face.outerLoop);
  for (const h of face.holes) {
    for (const vid of h) faceVertSet.add(vid);
  }

  const faceEdgeIds = new Set(model.getFaceBoundingEdgeIds(face));
  for (const eId of faceEdgeIds) {
    const incident = model.getFacesForEdge(eId);
    if (incident.length < 2) return false; // Free boundary -> needs extruded side walls
    for (const other of incident) {
      if (other.id === face.id) continue;
      if (Math.abs(dot3(other.normal, face.normal)) > 0.995) {
        return false; // Coplanar neighbor face -> inset/split face, needs side walls!
      }
    }
  }

  // All non-face edges incident to face's vertices must be parallel to face.normal
  for (const vId of faceVertSet) {
    const edges = model.getEdgesForVertex(vId);
    for (const e of edges) {
      if (faceEdgeIds.has(e.id)) continue;
      const p1 = model.vertices.get(e.v1)?.p;
      const p2 = model.vertices.get(e.v2)?.p;
      if (!p1 || !p2) continue;
      const dir = normalize3(sub3(p2, p1));
      if (len3(dir) < 0.5) continue;
      if (Math.abs(dot3(dir, face.normal)) < 0.995) {
        return false;
      }
    }
  }

  return true;
}

export function executePushPull(
  model: BRepModel,
  faceId: string,
  distance: number,
  createCopy = false
): { newFaceId: string | null } {
  if (Math.abs(distance) <= EPS) return { newFaceId: faceId };

  const face = model.faces.get(faceId);
  if (!face) return { newFaceId: null };

  const loops = getFaceLoops3D(model, face);
  if (!loops) return { newFaceId: null };

  const n = cloneV3(face.normal);
  const delta = scale3(n, distance);
  const frontMat = face.frontMaterial;
  const backMat = face.backMaterial;

  const capOuter = loops.outer.map((p) => add3(p, delta));
  const capHoles = loops.holes.map((h) => h.map((p) => add3(p, delta)));
  const throughTarget = !createCopy && distance < -EPS ? findThroughCutTarget(model, face, capOuter) : null;

  const boundary = classifyBoundary(model, face);
  const isFreeStanding = boundary
    ? boundary.some((info) => info.neighbors.length === 0)
    : model.getFaceBoundingEdgeIds(face).some(
        (eId) => model.getFacesForEdge(eId).length <= 1
      );
  const hasStay = Boolean(boundary?.some((info) => info.stay));
  const hasMove = Boolean(
    boundary?.some((info) => !info.stay && info.neighbors.length > 0)
  );

  // Mixed face: part of its boundary limits with coplanar faces (which stay) and part with the
  // solid's side faces (which follow the pushed cap). Only the coplanar edges get new walls.
  if (!createCopy && !isFreeStanding && !throughTarget && boundary && hasStay && hasMove) {
    const mixed = executeMixedPushPull(model, face, boundary, distance);
    if (mixed) return mixed;
  }

  // Case 2: Pure slide of a solid cap face (e.g., top of an existing box)
  if (!createCopy && !hasStay && canPureSlideFace(model, face)) {
    const faceVerts = new Set<string>(face.outerLoop);
    for (const h of face.holes) {
      for (const vid of h) faceVerts.add(vid);
    }
    for (const vid of faceVerts) {
      const v = model.vertices.get(vid);
      if (v) {
        v.p = add3(v.p, delta);
      }
    }
    model.weldAndCleanup();

    // Check if the slid face now coincides with another face (pushed flush -> delete coincident faces)
    const slidFace = model.faces.get(faceId);
    if (slidFace) {
      const slidPlane = model.getFacePlane(slidFace);
      if (slidPlane) {
        const slidKey = canonicalPlaneKey(slidPlane);
        const slidSet = new Set(slidFace.outerLoop);
        for (const other of Array.from(model.faces.values())) {
          if (other.id === slidFace.id) continue;
          const oPlane = model.getFacePlane(other);
          if (
            oPlane &&
            canonicalPlaneKey(oPlane) === slidKey &&
            other.outerLoop.length === slidFace.outerLoop.length &&
            other.outerLoop.every((id) => slidSet.has(id))
          ) {
            model.faces.delete(other.id);
            model.faces.delete(slidFace.id);
            model.cleanupUnusedVertices();
            return { newFaceId: null };
          }
        }
      }
      return { newFaceId: slidFace.id };
    }
    return { newFaceId: null };
  }

  // Case 1, 3, 4: Extrude cap + side walls

  if (!createCopy) {
    if (isFreeStanding) {
      // Base stays to close the solid bottom, oriented away from extrusion direction
      if (dot3(face.normal, delta) > 0) {
        model.reverseFace(face.id);
      }
    } else {
      // Inset face on solid: remove original face so it opens into the extrusion
      model.faces.delete(face.id);
    }
  }

  // Where the solid material ends up: inside the swept prism (extruding a loose face, a copy,
  // or pulling outwards), or outside it (pushing a pocket into an existing solid).
  const materialInsidePrism = isFreeStanding || createCopy || distance > 0;

  // Expected outward normal for every side wall, so new walls face out of the solid
  // regardless of how the planar face rebuild happened to orient them.
  const wallExpectations: { point: Vec3; outward: Vec3 }[] = [];

  // Build side walls — collect ONLY the extrusion edges (ring[i] -> capRing[i]) for updateFacesForEdges
  // so we never accidentally trigger face resurrection on the deleted source face's plane.
  const extrusionEdgeIds: string[] = [];
  const createSideWalls = (ring: Vec3[], capRing: Vec3[], isHole: boolean) => {
    // Signed area of the ring w.r.t. n tells on which side of each segment the face interior lies
    let areaVec = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < ring.length; i++) areaVec = add3(areaVec, cross3(ring[i], ring[(i + 1) % ring.length]));
    const area = dot3(areaVec, n);
    const interiorOnLeft = isHole ? area < 0 : area > 0;

    for (let i = 0; i < ring.length; i++) {
      const next = (i + 1) % ring.length;
      const left = normalize3(cross3(n, sub3(ring[next], ring[i])));
      const awayFromInterior = interiorOnLeft ? scale3(left, -1) : left;
      wallExpectations.push({
        point: scale3(add3(add3(ring[i], ring[next]), add3(capRing[i], capRing[next])), 0.25),
        outward: materialInsidePrism ? awayFromInterior : scale3(awayFromInterior, -1),
      });
      const quad =
        distance > 0
          ? [ring[i], ring[next], capRing[next], capRing[i]]
          : [ring[i], capRing[i], capRing[next], ring[next]];

      const edges = model.addEdgeLoop(quad, true, { autoFace: false });
      for (const e of edges) {
        const p1 = model.vertices.get(e.v1)?.p;
        const p2 = model.vertices.get(e.v2)?.p;
        if (!p1 || !p2) continue;
        const dir = normalize3(sub3(p2, p1));
        if (Math.abs(dot3(dir, n)) > 0.9) {
          extrusionEdgeIds.push(e.id);
        }
      }
    }
  };

  createSideWalls(loops.outer, capOuter, false);
  for (let i = 0; i < loops.holes.length; i++) {
    createSideWalls(loops.holes[i], capHoles[i], true);
  }

  const beforeSideFaceIds = new Set(model.faces.keys());
  if (extrusionEdgeIds.length > 0) {
    const sideFaces = model.updateFacesForEdges(extrusionEdgeIds);
    for (const sf of sideFaces) {
      sf.frontMaterial = frontMat;
      sf.backMaterial = backMat;
      orientWallOutward(model, sf, wallExpectations);
    }
  }

  // Handle cap or through-cut
  let newFaceId: string | null = null;
  const { origin, u, v } = planeBasis(n);
  const cap2D = capOuter.map((p) => projectTo2D(p, origin, u, v));
  const capSample = interiorPointOfPolygon2D(cap2D);
  const capKey = canonicalPlaneKey(planeFromPointNormal(capOuter[0], n));

  if (throughTarget) {
    // Cut cap boundary into throughTarget face if not already cut, then delete interior cut face(s)
    model.addEdgeLoop(capOuter, true, { autoFace: true });

    for (const f of Array.from(model.faces.values())) {
      const fPlane = model.getFacePlane(f);
      if (!fPlane || canonicalPlaneKey(fPlane) !== capKey) continue;
      const fOuter2D = f.outerLoop
        .map((id) => model.vertices.get(id)?.p)
        .filter(Boolean)
        .map((p) => projectTo2D(p!, origin, u, v));
      if (fOuter2D.length >= 3) {
        const fSample = interiorPointOfPolygon2D(fOuter2D);
        if (pointInFace2D(fSample, cap2D, []) && f.holes.length === 0) {
          model.faces.delete(f.id);
        }
      }
    }
  } else {
    // Ensure cap face (and inner holes if source face had holes) exists and is oriented in push direction
    const capEdges: string[] = [];
    for (const e of model.addEdgeLoop(capOuter, true, { autoFace: false })) {
      capEdges.push(e.id);
    }
    for (const ch of capHoles) {
      for (const e of model.addEdgeLoop(ch, true, { autoFace: false })) {
        capEdges.push(e.id);
      }
    }
    if (capEdges.length > 0) {
      model.updateFacesForEdges(capEdges);
    }

    // Cap faces out of the solid: along the push for a prism, back up into the pocket otherwise
    const targetDir = distance > 0 || !materialInsidePrism ? n : scale3(n, -1);

    // If source face had holes, delete any inner hole cap faces created inside capHoles
    if (capHoles.length > 0) {
      const holePolys2D = capHoles.map((ch) => ch.map((p) => projectTo2D(p, origin, u, v)));
      for (const f of Array.from(model.faces.values())) {
        const fp = model.getFacePlane(f);
        if (!fp || canonicalPlaneKey(fp) !== capKey) continue;
        const pts2D = f.outerLoop
          .map((id) => model.vertices.get(id)?.p)
          .filter(Boolean)
          .map((p) => projectTo2D(p!, origin, u, v));
        if (pts2D.length < 3) continue;
        const pt = interiorPointOfPolygon2D(pts2D);
        if (holePolys2D.some((hp) => pointInFace2D(pt, hp, [])) && f.holes.length === 0) {
          model.faces.delete(f.id);
        }
      }
    }

    // Locate the cap face on capKey containing capSample
    const holePolys2DForCap = capHoles.map((ch) => ch.map((p) => projectTo2D(p, origin, u, v)));
    for (const f of model.faces.values()) {
      const fp = model.getFacePlane(f);
      if (!fp || canonicalPlaneKey(fp) !== capKey) continue;
      const fOuter2D = f.outerLoop
        .map((id) => model.vertices.get(id)?.p)
        .filter(Boolean)
        .map((p) => projectTo2D(p!, origin, u, v));
      if (fOuter2D.length < 3) continue;
      const fSample = interiorPointOfPolygon2D(fOuter2D);
      if (pointInFace2D(fSample, cap2D, holePolys2DForCap) || (!beforeSideFaceIds.has(f.id) && pointInFace2D(capSample, fOuter2D, []))) {
        if (dot3(f.normal, targetDir) < 0) {
          model.reverseFace(f.id);
        }
        f.frontMaterial = frontMat;
        f.backMaterial = backMat;
        newFaceId = f.id;
        break;
      }
    }
  }

  model.mergeCoplanarFaces(extrusionEdgeIds);
  model.weldAndCleanup();

  // Verify newFaceId still exists after merge
  if (!throughTarget && (!newFaceId || !model.faces.has(newFaceId))) {
    for (const f of model.faces.values()) {
      const fp = model.getFacePlane(f);
      if (fp && canonicalPlaneKey(fp) === capKey) {
        const fOuter2D = f.outerLoop
          .map((id) => model.vertices.get(id)?.p)
          .filter(Boolean)
          .map((p) => projectTo2D(p!, origin, u, v));
        if (fOuter2D.length >= 3 && pointInFace2D(capSample, fOuter2D, [])) {
          newFaceId = f.id;
          break;
        }
      }
    }
  }

  return { newFaceId };
}
