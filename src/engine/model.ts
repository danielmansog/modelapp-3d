import {
  Curve,
  Dimension,
  Edge,
  EntityGroup,
  Face,
  GuideLine,
  MaterialDef,
  ModelSnapshot,
  Plane,
  SelectionState,
  UnitType,
  Vec2,
  Vec3,
  Vertex,
} from './types';
import {
  EPS,
  add3,
  canonicalPlaneKey,
  cloneV3,
  computePolygonArea3D,
  computePolygonNormal,
  cross3,
  dist3,
  dot3,
  equals3,
  interiorPointOfPolygon2D,
  len3,
  normalize3,
  planeBasis,
  planeFromPointNormal,
  planeFromThreePoints,
  pointInFace2D,
  pointOnSegmentStrict,
  projectTo2D,
  scale3,
  segmentSegmentIntersect3D,
  signedDistToPlane,
  sub3,
} from './math';
import { extractPlanarFaces } from './dcel';

let idCounter = 1;
function nextId(prefix: string): string {
  return `${prefix}_${(idCounter++).toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export class BRepModel {
  vertices = new Map<string, Vertex>();
  edges = new Map<string, Edge>();
  faces = new Map<string, Face>();
  guides = new Map<string, GuideLine>();
  dimensions = new Map<string, Dimension>();
  groups = new Map<string, EntityGroup>();
  curves = new Map<string, Curve>();
  customMaterials = new Map<string, MaterialDef>();
  units: UnitType = 'm';

  clear(): void {
    this.vertices.clear();
    this.edges.clear();
    this.faces.clear();
    this.guides.clear();
    this.dimensions.clear();
    this.groups.clear();
    this.curves.clear();
  }

  clone(): BRepModel {
    const m = new BRepModel();
    m.deserialize(this.serialize());
    return m;
  }

  serialize(): ModelSnapshot {
    return {
      version: 1,
      units: this.units,
      vertices: Array.from(this.vertices.values()).map((v) => ({ id: v.id, p: cloneV3(v.p) })),
      edges: Array.from(this.edges.values()).map((e) => ({ ...e })),
      faces: Array.from(this.faces.values()).map((f) => ({
        ...f,
        normal: cloneV3(f.normal),
        outerLoop: [...f.outerLoop],
        holes: f.holes.map((h) => [...h]),
      })),
      guides: Array.from(this.guides.values()).map((g) => ({
        ...g,
        origin: cloneV3(g.origin),
        dir: cloneV3(g.dir),
        finiteEnd: g.finiteEnd ? cloneV3(g.finiteEnd) : undefined,
      })),
      dimensions: Array.from(this.dimensions.values()).map((d) => ({
        ...d,
        p1: cloneV3(d.p1),
        p2: cloneV3(d.p2),
        offset: cloneV3(d.offset),
      })),
      groups: Array.from(this.groups.values()).map((grp) => ({
        ...grp,
        edgeIds: [...grp.edgeIds],
        faceIds: [...grp.faceIds],
        guideIds: [...grp.guideIds],
        dimensionIds: [...grp.dimensionIds],
      })),
      curves: Array.from(this.curves.values()).map((c) => ({
        ...c,
        center: cloneV3(c.center),
        normal: cloneV3(c.normal),
        startDir: cloneV3(c.startDir),
      })),
      customMaterials: Array.from(this.customMaterials.values()),
    };
  }

  deserialize(data: ModelSnapshot): void {
    this.clear();
    this.units = data.units || 'm';
    for (const v of data.vertices || []) {
      this.vertices.set(v.id, { id: v.id, p: cloneV3(v.p) });
    }
    for (const e of data.edges || []) {
      this.edges.set(e.id, { ...e });
    }
    for (const f of data.faces || []) {
      this.faces.set(f.id, {
        ...f,
        normal: cloneV3(f.normal),
        outerLoop: [...f.outerLoop],
        holes: (f.holes || []).map((h) => [...h]),
      });
    }
    for (const g of data.guides || []) {
      this.guides.set(g.id, {
        ...g,
        origin: cloneV3(g.origin),
        dir: cloneV3(g.dir),
        finiteEnd: g.finiteEnd ? cloneV3(g.finiteEnd) : undefined,
      });
    }
    for (const d of data.dimensions || []) {
      this.dimensions.set(d.id, {
        ...d,
        p1: cloneV3(d.p1),
        p2: cloneV3(d.p2),
        offset: cloneV3(d.offset),
      });
    }
    for (const grp of data.groups || []) {
      this.groups.set(grp.id, {
        id: grp.id,
        name: grp.name,
        edgeIds: [...(grp.edgeIds || [])],
        faceIds: [...(grp.faceIds || [])],
        guideIds: [...(grp.guideIds || [])],
        dimensionIds: [...(grp.dimensionIds || [])],
        hidden: grp.hidden,
      });
    }
    for (const c of data.curves || []) {
      this.curves.set(c.id, {
        ...c,
        center: cloneV3(c.center),
        normal: cloneV3(c.normal),
        startDir: cloneV3(c.startDir),
      });
    }
    this.customMaterials.clear();
    for (const mat of data.customMaterials || []) {
      this.customMaterials.set(mat.id, { ...mat });
    }
  }

  getOrCreateVertex(p: Vec3, tol = EPS, targetGroupId: string | null = null): Vertex {
    const vertGroupMap = this.groups.size > 0 ? this.buildVertexGroupMap() : null;
    for (const v of this.vertices.values()) {
      if (equals3(v.p, p, tol)) {
        if (!vertGroupMap || (vertGroupMap.get(v.id) ?? null) === targetGroupId) {
          return v;
        }
      }
    }
    const v: Vertex = { id: nextId('v'), p: cloneV3(p) };
    this.vertices.set(v.id, v);
    return v;
  }

  /** Creates a brand-new vertex (never merges with existing ones). */
  createVertex(p: Vec3): Vertex {
    const v: Vertex = { id: nextId('v'), p: cloneV3(p) };
    this.vertices.set(v.id, v);
    return v;
  }

  /** Returns the edge between two existing vertices, creating it (without face rebuild) if missing. */
  ensureEdgeBetween(
    v1: string,
    v2: string,
    flags: { soft?: boolean; smooth?: boolean; bevel?: boolean | string } = {}
  ): Edge {
    const existing = this.findEdgeBetween(v1, v2);
    if (existing) return existing;
    const edge: Edge = { id: nextId('e'), v1, v2 };
    if (flags.soft) edge.soft = true;
    if (flags.smooth) edge.smooth = true;
    if (flags.bevel) edge.bevel = flags.bevel;
    this.edges.set(edge.id, edge);
    return edge;
  }

  /** Inserts a face directly from an outer loop (CCW relative to `normal`). */
  createFace(outerLoop: string[], normal: Vec3, frontMaterial: string, backMaterial: string): Face {
    const face: Face = {
      id: nextId('f'),
      outerLoop: [...outerLoop],
      holes: [],
      normal: normalize3(normal),
      frontMaterial,
      backMaterial,
    };
    this.faces.set(face.id, face);
    return face;
  }

  findEdgeBetween(v1: string, v2: string): Edge | undefined {
    for (const e of this.edges.values()) {
      if ((e.v1 === v1 && e.v2 === v2) || (e.v1 === v2 && e.v2 === v1)) {
        return e;
      }
    }
    return undefined;
  }

  getEdgesForVertex(vId: string): Edge[] {
    const out: Edge[] = [];
    for (const e of this.edges.values()) {
      if (e.v1 === vId || e.v2 === vId) out.push(e);
    }
    return out;
  }

  getFacesForEdge(edgeId: string): Face[] {
    const edge = this.edges.get(edgeId);
    if (!edge) return [];
    return this.getFacesBetweenVertices(edge.v1, edge.v2);
  }

  getFacesBetweenVertices(v1: string, v2: string): Face[] {
    const out: Face[] = [];
    for (const f of this.faces.values()) {
      if (this.faceUsesEdge(f, v1, v2)) out.push(f);
    }
    return out;
  }

  /** Objeto/grupo al que pertenece una arista, o `null` si es geometría suelta. */
  getEdgeGroupId(edgeId: string): string | null {
    for (const group of this.groups.values()) {
      if (group.edgeIds.includes(edgeId)) return group.id;
    }
    return null;
  }

  private buildEdgeGroupMap(): Map<string, string | null> {
    const map = new Map<string, string | null>();
    for (const id of this.edges.keys()) map.set(id, null);
    for (const group of this.groups.values()) {
      for (const edgeId of group.edgeIds) {
        if (map.has(edgeId)) map.set(edgeId, group.id);
      }
    }
    return map;
  }

  faceUsesEdge(face: Face, v1: string, v2: string): boolean {
    const checkLoop = (loop: string[]) => {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        if ((a === v1 && b === v2) || (a === v2 && b === v1)) return true;
      }
      return false;
    };
    if (checkLoop(face.outerLoop)) return true;
    return face.holes.some(checkLoop);
  }

  faceUsesVertex(face: Face, vId: string): boolean {
    if (face.outerLoop.includes(vId)) return true;
    return face.holes.some((h) => h.includes(vId));
  }

  getFaceBoundingEdgeIds(face: Face): string[] {
    const result: string[] = [];
    const collect = (loop: string[]) => {
      for (let i = 0; i < loop.length; i++) {
        const e = this.findEdgeBetween(loop[i], loop[(i + 1) % loop.length]);
        if (e) result.push(e.id);
      }
    };
    collect(face.outerLoop);
    for (const h of face.holes) collect(h);
    return result;
  }

  getFacePlane(face: Face): Plane | null {
    if (face.outerLoop.length < 3) return null;
    const p0 = this.vertices.get(face.outerLoop[0])?.p;
    if (!p0) return null;
    return planeFromPointNormal(p0, face.normal);
  }

  /**
   * Splits an existing edge `edgeId` at vertex `splitVId`, updating all faces that reference it.
   */
  splitEdgeAtVertex(edgeId: string, splitVId: string): [Edge, Edge] | null {
    const edge = this.edges.get(edgeId);
    if (!edge || edge.v1 === splitVId || edge.v2 === splitVId) return null;

    const e1: Edge = {
      id: nextId('e'),
      v1: edge.v1,
      v2: splitVId,
      soft: edge.soft,
      smooth: edge.smooth,
      bevel: edge.bevel,
    };
    const e2: Edge = {
      id: nextId('e'),
      v1: splitVId,
      v2: edge.v2,
      soft: edge.soft,
      smooth: edge.smooth,
      bevel: edge.bevel,
    };

    this.edges.delete(edgeId);
    this.edges.set(e1.id, e1);
    this.edges.set(e2.id, e2);

    // Las aristas divididas siguen perteneciendo al mismo objeto que la original.
    for (const group of this.groups.values()) {
      const index = group.edgeIds.indexOf(edgeId);
      if (index >= 0) group.edgeIds.splice(index, 1, e1.id, e2.id);
    }

    // Insert splitVId into any face loops referencing (edge.v1 -> edge.v2) or (edge.v2 -> edge.v1)
    const insertIntoLoop = (loop: string[]): string[] => {
      const next: string[] = [];
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        next.push(a);
        if ((a === edge.v1 && b === edge.v2) || (a === edge.v2 && b === edge.v1)) {
          next.push(splitVId);
        }
      }
      return next;
    };

    for (const f of this.faces.values()) {
      if (this.faceUsesEdge(f, edge.v1, edge.v2)) {
        f.outerLoop = insertIntoLoop(f.outerLoop);
        f.holes = f.holes.map(insertIntoLoop);
      }
    }

    return [e1, e2];
  }

  /**
   * Inserts a single raw edge or subdivided edge chain between p1 and p2:
   * - Splits existing edges if p1/p2 or segment intersects them.
   * - Subdivides new segment at existing vertices along it.
   * - Optionally extracts/splits planar faces touching the new edges.
   */
  addEdge(
    p1: Vec3,
    p2: Vec3,
    options: {
      autoFace?: boolean;
      soft?: boolean;
      smooth?: boolean;
      /** Contexto (objeto/grupo o `null` para geometría suelta) de los vértices y aristas nuevas. */
      contextGroupId?: string | null;
      /**
       * Aristas y vértices (todos del contexto `contextGroupId`) que la nueva arista puede tocar.
       * Si se indica, sólo se buscan cortes y vértices entre ellos en vez de en todo el modelo, y
       * los conjuntos se actualizan con lo creado o dividido. Lo usa Intersecar caras.
       */
      nearby?: { edgeIds: Set<string>; vertexIds: Set<string> };
    } = {}
  ): Edge[] {
    if (equals3(p1, p2, EPS)) return [];
    const autoFace = options.autoFace !== false;
    const contextGroupId = options.contextGroupId ?? null;
    const nearby = options.nearby;
    const edgeGroupMap = !nearby && this.groups.size > 0 ? this.buildEdgeGroupMap() : null;
    const edgeContext = (edgeId: string): string | null =>
      edgeGroupMap ? (edgeGroupMap.get(edgeId) ?? null) : contextGroupId;

    const nearbyVertex = (p: Vec3): Vertex => {
      for (const id of nearby!.vertexIds) {
        const v = this.vertices.get(id);
        if (v && equals3(v.p, p, EPS)) return v;
      }
      const v = this.createVertex(p);
      nearby!.vertexIds.add(v.id);
      return v;
    };
    const vertexAt = (p: Vec3): Vertex =>
      nearby ? nearbyVertex(p) : this.getOrCreateVertex(p, EPS, contextGroupId);
    const splitEdge = (edgeId: string, vId: string) => {
      const parts = this.splitEdgeAtVertex(edgeId, vId);
      if (parts && nearby) {
        nearby.edgeIds.delete(edgeId);
        nearby.edgeIds.add(parts[0].id);
        nearby.edgeIds.add(parts[1].id);
      }
    };

    const vStart = vertexAt(p1);
    const vEnd = vertexAt(p2);
    if (vStart.id === vEnd.id) return [];

    // 1. Check if vStart or vEnd lie strictly inside any existing edges -> split those edges
    for (const vId of [vStart.id, vEnd.id]) {
      const v = this.vertices.get(vId)!;
      for (const eId of Array.from(nearby ? nearby.edgeIds : this.edges.keys())) {
        const e = this.edges.get(eId);
        if (!e || e.v1 === vId || e.v2 === vId) continue;
        if (edgeContext(eId) !== contextGroupId) continue;
        const ep1 = this.vertices.get(e.v1)?.p;
        const ep2 = this.vertices.get(e.v2)?.p;
        if (!ep1 || !ep2) continue;
        if (pointOnSegmentStrict(v.p, ep1, ep2, EPS).on) splitEdge(eId, vId);
      }
    }

    // 2. Find intersections between segment (vStart, vEnd) and existing edges
    const existingEdgeIds = Array.from(nearby ? nearby.edgeIds : this.edges.keys());
    for (const eId of existingEdgeIds) {
      const e = this.edges.get(eId);
      if (!e) continue;
      if (edgeContext(eId) !== contextGroupId) continue;
      if (e.v1 === vStart.id || e.v2 === vStart.id || e.v1 === vEnd.id || e.v2 === vEnd.id) {
        continue;
      }
      const ep1 = this.vertices.get(e.v1)?.p;
      const ep2 = this.vertices.get(e.v2)?.p;
      if (!ep1 || !ep2) continue;
      const hit = segmentSegmentIntersect3D(vStart.p, vEnd.p, ep1, ep2, EPS);
      if (hit) {
        const hitV = vertexAt(hit.point);
        if (hitV.id !== e.v1 && hitV.id !== e.v2) {
          splitEdge(e.id, hitV.id);
        }
      }
    }

    // 3. Collect all existing vertices lying strictly on segment (vStart.p, vEnd.p)
    const vertGroupMap = !nearby && this.groups.size > 0 ? this.buildVertexGroupMap() : null;
    const segVerts: { id: string; t: number }[] = [
      { id: vStart.id, t: 0 },
      { id: vEnd.id, t: 1 },
    ];
    const segmentCandidates = nearby
      ? Array.from(nearby.vertexIds, (id) => this.vertices.get(id)).filter((v): v is Vertex => Boolean(v))
      : this.vertices.values();
    for (const v of segmentCandidates) {
      if (v.id === vStart.id || v.id === vEnd.id) continue;
      if (vertGroupMap && (vertGroupMap.get(v.id) ?? null) !== contextGroupId) continue;
      const check = pointOnSegmentStrict(v.p, vStart.p, vEnd.p, EPS);
      if (check.on) {
        segVerts.push({ id: v.id, t: check.t });
      }
    }
    segVerts.sort((a, b) => a.t - b.t);

    // Deduplicate sorted vertices
    const orderedIds: string[] = [];
    for (const item of segVerts) {
      if (orderedIds.length === 0 || orderedIds[orderedIds.length - 1] !== item.id) {
        orderedIds.push(item.id);
      }
    }

    // 4. Create edges along chain
    const createdOrTouched: Edge[] = [];
    const newlyCreatedIds: string[] = [];
    for (let i = 0; i < orderedIds.length - 1; i++) {
      const a = orderedIds[i];
      const b = orderedIds[i + 1];
      if (a === b) continue;
      const existing = nearby ? this.findNearbyEdge(nearby.edgeIds, a, b) : this.findEdgeBetween(a, b);
      if (existing) {
        createdOrTouched.push(existing);
      } else {
        const edge: Edge = {
          id: nextId('e'),
          v1: a,
          v2: b,
          soft: options.soft,
          smooth: options.smooth,
        };
        this.edges.set(edge.id, edge);
        nearby?.edgeIds.add(edge.id);
        createdOrTouched.push(edge);
        newlyCreatedIds.push(edge.id);
      }
    }

    if (contextGroupId) {
      const group = this.groups.get(contextGroupId);
      if (group) {
        for (const e of createdOrTouched) {
          if (!group.edgeIds.includes(e.id)) group.edgeIds.push(e.id);
        }
      }
    }

    if (autoFace && createdOrTouched.length > 0) {
      this.updateFacesForEdges(createdOrTouched.map((e) => e.id));
    }

    return createdOrTouched;
  }

  private findNearbyEdge(edgeIds: Set<string>, a: string, b: string): Edge | null {
    for (const id of edgeIds) {
      const e = this.edges.get(id);
      if (e && ((e.v1 === a && e.v2 === b) || (e.v1 === b && e.v2 === a))) return e;
    }
    return null;
  }

  /**
   * Adds a chain of edges (e.g., rectangle, circle, polygon) and resolves planar faces once at the end.
   */
  addEdgeLoop(
    points: Vec3[],
    closed = true,
    options: { autoFace?: boolean; frontMaterial?: string; backMaterial?: string } = {}
  ): Edge[] {
    if (points.length < 2) return [];
    const touched: Edge[] = [];
    const count = closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const segs = this.addEdge(a, b, { autoFace: false });
      touched.push(...segs);
    }

    if (options.autoFace !== false && touched.length > 0) {
      const createdFaces = this.updateFacesForEdges(touched.map((e) => e.id));
      if (options.frontMaterial || options.backMaterial) {
        for (const f of createdFaces) {
          if (options.frontMaterial) f.frontMaterial = options.frontMaterial;
          if (options.backMaterial) f.backMaterial = options.backMaterial;
        }
      }
    }
    return touched;
  }

  addPolygonFace(
    points: Vec3[],
    frontMaterial = 'default_front',
    backMaterial = 'default_back'
  ): Face | null {
    if (points.length < 3) return null;
    const beforeIds = new Set(this.faces.keys());
    this.addEdgeLoop(points, true, { autoFace: true, frontMaterial, backMaterial });
    for (const [id, f] of this.faces.entries()) {
      if (!beforeIds.has(id)) {
        return f;
      }
    }
    // Check if an existing face matches this polygon
    const targetNormal = computePolygonNormal(points);
    for (const f of this.faces.values()) {
      if (Math.abs(dot3(f.normal, targetNormal)) > 0.999) {
        const plane = this.getFacePlane(f);
        if (plane && Math.abs(signedDistToPlane(points[0], plane)) < EPS) {
          return f;
        }
      }
    }
    return null;
  }

  /**
   * Finds candidate planes touching `edgeIds` and runs DCEL planar face extraction
   * to create new faces or split existing coplanar faces without disturbing unrelated deleted faces.
   */
  updateFacesForEdges(edgeIds: string[]): Face[] {
    const targetEdgeSet = new Set(edgeIds);
    const candidatePlanes = new Map<string, Plane>();

    // 1. Planes of existing faces containing any target edge or endpoint
    const targetVerts = new Set<string>();
    for (const eId of edgeIds) {
      const e = this.edges.get(eId);
      if (e) {
        targetVerts.add(e.v1);
        targetVerts.add(e.v2);
      }
    }

    for (const f of this.faces.values()) {
      let touches = false;
      for (const vId of targetVerts) {
        if (this.faceUsesVertex(f, vId)) {
          touches = true;
          break;
        }
      }
      if (touches) {
        const pl = this.getFacePlane(f);
        if (pl) {
          candidatePlanes.set(canonicalPlaneKey(pl), pl);
        }
      }
    }

    // 2. Planes formed by each target edge and incident edges (including 2-hop)
    for (const eId of edgeIds) {
      const e = this.edges.get(eId);
      if (!e) continue;
      const p1 = this.vertices.get(e.v1)?.p;
      const p2 = this.vertices.get(e.v2)?.p;
      if (!p1 || !p2) continue;

      const incident = [...this.getEdgesForVertex(e.v1), ...this.getEdgesForVertex(e.v2)];
      for (const inc of incident) {
        if (inc.id === e.id) continue;
        const otherVId =
          inc.v1 === e.v1 || inc.v1 === e.v2 ? inc.v2 : inc.v1;
        const p3 = this.vertices.get(otherVId)?.p;
        if (!p3) continue;
        const pl = planeFromThreePoints(p1, p2, p3);
        if (pl) {
          const key = canonicalPlaneKey(pl);
          if (!candidatePlanes.has(key)) {
            candidatePlanes.set(key, pl);
          }
        }
      }
    }

    const newlyCreatedFaces: Face[] = [];

    // 3. Extract planar faces on each candidate plane
    for (const plane of candidatePlanes.values()) {
      const created = this.rebuildFacesInPlane(plane, targetEdgeSet);
      newlyCreatedFaces.push(...created);
    }

    return newlyCreatedFaces;
  }

  private rebuildFacesInPlane(plane: Plane, triggerEdges: Set<string>): Face[] {
    // Collect all vertices & edges lying on this plane
    const planeVertIds = new Set<string>();
    for (const v of this.vertices.values()) {
      if (Math.abs(signedDistToPlane(v.p, plane)) <= EPS) {
        planeVertIds.add(v.id);
      }
    }

    const planeEdges: Edge[] = [];
    let hasTriggerEdgeInPlane = false;
    for (const e of this.edges.values()) {
      if (planeVertIds.has(e.v1) && planeVertIds.has(e.v2)) {
        planeEdges.push(e);
        if (triggerEdges.has(e.id)) hasTriggerEdgeInPlane = true;
      }
    }

    if (!hasTriggerEdgeInPlane || planeEdges.length < 3) return [];

    // Canonical plane basis
    let basisNormal = plane.normal;
    // Prefer standard Z-up orientation for horizontal planes (SketchUp convention: ground faces face +Z!)
    if (Math.abs(basisNormal.z) > 0.999) {
      basisNormal = { x: 0, y: 0, z: 1 };
    }
    const { origin, u, v } = planeBasis(basisNormal);

    const vertices2D = new Map<string, Vec2>();
    for (const vId of planeVertIds) {
      const vert = this.vertices.get(vId)!;
      vertices2D.set(vId, projectTo2D(vert.p, origin, u, v));
    }

    const extracted = extractPlanarFaces(
      vertices2D,
      planeEdges.map((e) => ({ id: e.id, v1: e.v1, v2: e.v2 }))
    );
    if (extracted.length === 0) return [];

    // Find existing faces on this exact plane
    const planeKey = canonicalPlaneKey(plane);
    const existingCoplanarFaces: { face: Face; outer2D: Vec2[]; holes2D: Vec2[][] }[] = [];
    for (const f of this.faces.values()) {
      const fPlane = this.getFacePlane(f);
      if (fPlane && canonicalPlaneKey(fPlane) === planeKey) {
        existingCoplanarFaces.push({
          face: f,
          outer2D: f.outerLoop.map((id) => vertices2D.get(id) || projectTo2D(this.vertices.get(id)!.p, origin, u, v)),
          holes2D: f.holes.map((h) =>
            h.map((id) => vertices2D.get(id) || projectTo2D(this.vertices.get(id)!.p, origin, u, v))
          ),
        });
      }
    }

    // Track which extracted faces are matched to existing faces or triggered by new edges
    const created: Face[] = [];
    const facesToRemove = new Set<string>();
    const newFacesToAdd: Face[] = [];

    // Check which extracted loops use any trigger edge
    const usesTrigger = (ef: { outerLoop: string[]; holes: string[][] }) => {
      const check = (loop: string[]) => {
        for (let i = 0; i < loop.length; i++) {
          const e = this.findEdgeBetween(loop[i], loop[(i + 1) % loop.length]);
          if (e && triggerEdges.has(e.id)) return true;
        }
        return false;
      };
      return check(ef.outerLoop) || ef.holes.some(check);
    };

    const sameLoopSet = (a: string[], b: string[]) => {
      if (a.length !== b.length) return false;
      const setA = new Set(a);
      return b.every((id) => setA.has(id));
    };

    for (const ef of extracted) {
      const outer2D = ef.outerLoop.map((id) => vertices2D.get(id)!);
      const holes2D = ef.holes.map((h) => h.map((id) => vertices2D.get(id)!));
      const samplePt = interiorPointOfPolygon2D(outer2D, holes2D);

      // Find an existing coplanar face that contains this extracted face's interior point
      let parentExisting: Face | null = null;
      for (const ex of existingCoplanarFaces) {
        if (pointInFace2D(samplePt, ex.outer2D, ex.holes2D)) {
          parentExisting = ex.face;
          break;
        }
      }

      if (parentExisting) {
        // Check if parentExisting is already identical to ef (same outerLoop & holes count)
        const identical =
          sameLoopSet(parentExisting.outerLoop, ef.outerLoop) &&
          parentExisting.holes.length === ef.holes.length &&
          ef.holes.every((h, idx) => sameLoopSet(h, parentExisting!.holes[idx]));

        if (identical) {
          continue; // Untouched existing face — keep as-is!
        }

        // Parent face was split or got a hole! Mark parent for replacement and inherit its materials/orientation
        facesToRemove.add(parentExisting.id);
        const inheritReverse = dot3(parentExisting.normal, basisNormal) < 0;
        const newFace: Face = {
          id: nextId('f'),
          outerLoop: inheritReverse ? [...ef.outerLoop].reverse() : [...ef.outerLoop],
          holes: inheritReverse
            ? ef.holes.map((h) => [...h].reverse())
            : ef.holes.map((h) => [...h]),
          normal: inheritReverse ? scale3(basisNormal, -1) : cloneV3(basisNormal),
          frontMaterial: parentExisting.frontMaterial,
          backMaterial: parentExisting.backMaterial,
        };
        newFacesToAdd.push(newFace);
      } else if (usesTrigger(ef)) {
        // Brand new face enclosed by the newly drawn edge(s)!
        const newFace: Face = {
          id: nextId('f'),
          outerLoop: [...ef.outerLoop],
          holes: ef.holes.map((h) => [...h]),
          normal: cloneV3(basisNormal),
          frontMaterial: 'default_front',
          backMaterial: 'default_back',
        };
        newFacesToAdd.push(newFace);
      }
    }

    for (const id of facesToRemove) {
      this.faces.delete(id);
    }
    for (const f of newFacesToAdd) {
      this.faces.set(f.id, f);
      created.push(f);
    }

    return created;
  }

  /**
   * Deletes an edge. Removes non-coplanar faces using it, and merges two coplanar faces
   * if the deleted edge was an interior split between them!
   */
  deleteEdge(edgeId: string): void {
    const edge = this.edges.get(edgeId);
    if (!edge) return;

    const dependentFaces = this.getFacesForEdge(edgeId);
    this.edges.delete(edgeId);

    // Check if exactly 2 coplanar faces were separated solely by this edge (or coplanar group)
    if (dependentFaces.length === 2) {
      const f1 = dependentFaces[0];
      const f2 = dependentFaces[1];
      const p1 = this.getFacePlane(f1);
      const p2 = this.getFacePlane(f2);
      if (p1 && p2 && canonicalPlaneKey(p1) === canonicalPlaneKey(p2)) {
        this.faces.delete(f1.id);
        this.faces.delete(f2.id);
        this.mergeFacesFromRemovedDivider(p1, f1, f2);
        this.cleanupUnusedVertices();
        return;
      }
    }

    for (const f of dependentFaces) {
      this.faces.delete(f.id);
    }
    this.cleanupUnusedVertices();
    this.pruneGroups();
  }

  private mergeFacesFromRemovedDivider(plane: Plane, f1: Face, f2: Face): void {
    let basisNormal = plane.normal;
    if (dot3(f1.normal, basisNormal) < 0) {
      basisNormal = scale3(basisNormal, -1);
    }
    const { origin, u, v } = planeBasis(basisNormal);

    // Collect boundary edges of f1 and f2 that still exist in this.edges
    const edgeSet = new Map<string, Edge>();
    const collect = (f: Face) => {
      for (const eId of this.getFaceBoundingEdgeIds(f)) {
        const e = this.edges.get(eId);
        if (e) edgeSet.set(e.id, e);
      }
    };
    collect(f1);
    collect(f2);

    const vertices2D = new Map<string, Vec2>();
    for (const e of edgeSet.values()) {
      for (const vid of [e.v1, e.v2]) {
        if (!vertices2D.has(vid)) {
          vertices2D.set(vid, projectTo2D(this.vertices.get(vid)!.p, origin, u, v));
        }
      }
    }

    const extracted = extractPlanarFaces(
      vertices2D,
      Array.from(edgeSet.values()).map((e) => ({ id: e.id, v1: e.v1, v2: e.v2 }))
    );

    const ownerGroup = this.getGroupForEntity({ faceId: f1.id }) || this.getGroupForEntity({ faceId: f2.id });
    for (const ef of extracted) {
      const newFace: Face = {
        id: nextId('f'),
        outerLoop: [...ef.outerLoop],
        holes: ef.holes.map((h) => [...h]),
        normal: cloneV3(basisNormal),
        frontMaterial: f1.frontMaterial,
        backMaterial: f1.backMaterial,
      };
      this.faces.set(newFace.id, newFace);
      if (ownerGroup) ownerGroup.faceIds.push(newFace.id);
    }
    this.pruneGroups();
  }

  deleteFace(faceId: string): void {
    this.faces.delete(faceId);
    this.pruneGroups();
  }

  reverseFace(faceId: string): void {
    const f = this.faces.get(faceId);
    if (!f) return;
    f.normal = scale3(f.normal, -1);
    f.outerLoop.reverse();
    f.holes = f.holes.map((h) => [...h].reverse());
  }

  /**
   * Removes interior edges shared by exactly 2 coplanar faces (and no other faces)
   * when both faces have identical materials, merging them into one clean face.
   */
  mergeCoplanarFaces(candidateEdgeIds?: string[]): void {
    const ids = candidateEdgeIds || Array.from(this.edges.keys());
    for (const eId of ids) {
      const edge = this.edges.get(eId);
      if (!edge) continue;
      const faces = this.getFacesForEdge(eId);
      if (faces.length !== 2) continue;
      const [f1, f2] = faces;
      if (f1.id === f2.id) continue;
      if (f1.frontMaterial !== f2.frontMaterial || f1.backMaterial !== f2.backMaterial) continue;
      if (dot3(f1.normal, f2.normal) < 0.999) continue;
      const p1 = this.getFacePlane(f1);
      const p2 = this.getFacePlane(f2);
      if (!p1 || !p2 || canonicalPlaneKey(p1) !== canonicalPlaneKey(p2)) continue;

      this.edges.delete(eId);
      this.faces.delete(f1.id);
      this.faces.delete(f2.id);
      this.mergeFacesFromRemovedDivider(p1, f1, f2);
    }
    this.cleanupUnusedVertices();
    this.pruneGroups();
  }

  cleanupUnusedVertices(): void {
    const used = new Set<string>();
    for (const e of this.edges.values()) {
      used.add(e.v1);
      used.add(e.v2);
    }
    for (const f of this.faces.values()) {
      for (const vid of f.outerLoop) used.add(vid);
      for (const h of f.holes) {
        for (const vid of h) used.add(vid);
      }
    }
    for (const vid of Array.from(this.vertices.keys())) {
      if (!used.has(vid)) {
        this.vertices.delete(vid);
      }
    }
    this.pruneCurves();
  }

  /** Registra una curva nueva (sin aristas asociadas todavía). */
  addCurve(data: Omit<Curve, 'id'>): Curve {
    const curve: Curve = {
      ...data,
      id: nextId('c'),
      center: cloneV3(data.center),
      normal: normalize3(data.normal),
      startDir: normalize3(data.startDir),
    };
    this.curves.set(curve.id, curve);
    return curve;
  }

  /** Elimina las curvas que ya no tienen aristas y las marcas de curvas inexistentes. */
  pruneCurves(): void {
    if (this.curves.size === 0) {
      for (const e of this.edges.values()) if (e.curveId) delete e.curveId;
      return;
    }
    const used = new Set<string>();
    for (const e of this.edges.values()) {
      if (!e.curveId) continue;
      if (this.curves.has(e.curveId)) used.add(e.curveId);
      else delete e.curveId;
    }
    for (const id of Array.from(this.curves.keys())) {
      if (!used.has(id)) this.curves.delete(id);
    }
  }

  /**
   * Welds coincident vertices, removes zero-length/duplicate edges, and prunes degenerate faces.
   */
  weldAndCleanup(): void {
    const vertGroupMap = this.groups.size > 0 ? this.buildVertexGroupMap() : null;
    const remap = new Map<string, string>();
    const kept: Vertex[] = [];
    for (const v of this.vertices.values()) {
      let target: Vertex | null = null;
      const vGrp = vertGroupMap ? (vertGroupMap.get(v.id) ?? null) : null;
      for (const k of kept) {
        if (equals3(v.p, k.p, EPS)) {
          const kGrp = vertGroupMap ? (vertGroupMap.get(k.id) ?? null) : null;
          if (vGrp === kGrp) {
            target = k;
            break;
          }
        }
      }
      if (target) {
        remap.set(v.id, target.id);
      } else {
        kept.push(v);
        remap.set(v.id, v.id);
      }
    }

    for (const [vid, targetId] of remap.entries()) {
      if (vid !== targetId) {
        this.vertices.delete(vid);
      }
    }

    const seenEdges = new Map<string, Edge>();
    for (const e of Array.from(this.edges.values())) {
      e.v1 = remap.get(e.v1) || e.v1;
      e.v2 = remap.get(e.v2) || e.v2;
      if (e.v1 === e.v2) {
        this.edges.delete(e.id);
        continue;
      }
      const key = e.v1 < e.v2 ? `${e.v1}:${e.v2}` : `${e.v2}:${e.v1}`;
      if (seenEdges.has(key)) {
        this.edges.delete(e.id);
      } else {
        seenEdges.set(key, e);
      }
    }

    const cleanLoop = (loop: string[]): string[] => {
      const mapped = loop.map((id) => remap.get(id) || id);
      const dedup: string[] = [];
      for (const id of mapped) {
        if (dedup.length === 0 || dedup[dedup.length - 1] !== id) {
          dedup.push(id);
        }
      }
      if (dedup.length > 1 && dedup[0] === dedup[dedup.length - 1]) {
        dedup.pop();
      }
      return dedup;
    };

    for (const f of Array.from(this.faces.values())) {
      f.outerLoop = cleanLoop(f.outerLoop);
      f.holes = f.holes.map(cleanLoop).filter((h) => h.length >= 3);
      if (f.outerLoop.length < 3 || this.computeFaceArea(f.id) < 1e-12) {
        this.faces.delete(f.id);
      } else {
        const pts = f.outerLoop.map((id) => this.vertices.get(id)?.p).filter(Boolean) as Vec3[];
        if (pts.length >= 3) {
          const n = computePolygonNormal(pts);
          if (len3(n) > 0.5) {
            // Keep existing orientation sign
            f.normal = dot3(n, f.normal) >= 0 ? n : scale3(n, -1);
          }
        }
      }
    }

    this.cleanupUnusedVertices();
    this.pruneGroups();
  }

  computeEdgeLength(edgeId: string): number {
    const e = this.edges.get(edgeId);
    if (!e) return 0;
    const p1 = this.vertices.get(e.v1)?.p;
    const p2 = this.vertices.get(e.v2)?.p;
    if (!p1 || !p2) return 0;
    return dist3(p1, p2);
  }

  computeFaceArea(faceId: string): number {
    const f = this.faces.get(faceId);
    if (!f) return 0;
    const outer = f.outerLoop.map((id) => this.vertices.get(id)?.p).filter(Boolean) as Vec3[];
    if (outer.length !== f.outerLoop.length) return 0;
    const holes = f.holes.map(
      (h) => h.map((id) => this.vertices.get(id)?.p).filter(Boolean) as Vec3[]
    );
    return computePolygonArea3D(outer, holes);
  }

  getFaceCentroid(faceId: string): Vec3 | null {
    const f = this.faces.get(faceId);
    if (!f || f.outerLoop.length === 0) return null;
    let sum = { x: 0, y: 0, z: 0 };
    let count = 0;
    for (const id of f.outerLoop) {
      const v = this.vertices.get(id);
      if (v) {
        sum = add3(sum, v.p);
        count++;
      }
    }
    return count > 0 ? scale3(sum, 1 / count) : null;
  }

  /**
   * Returns all connected edges & faces starting from a given edge or face (SketchUp triple-click).
   */
  getConnectedGeometry(start: { edgeId?: string; faceId?: string }): {
    edges: Set<string>;
    faces: Set<string>;
  } {
    const resEdges = new Set<string>();
    const resFaces = new Set<string>();
    const visitedVerts = new Set<string>();
    const vertQueue: string[] = [];

    if (start.edgeId) {
      const e = this.edges.get(start.edgeId);
      if (e) {
        vertQueue.push(e.v1, e.v2);
      }
    } else if (start.faceId) {
      const f = this.faces.get(start.faceId);
      if (f) {
        for (const vid of f.outerLoop) vertQueue.push(vid);
      }
    }

    // Vertex -> edges adjacency built once (getEdgesForVertex is O(E) per call).
    const adjacency = new Map<string, Edge[]>();
    for (const e of this.edges.values()) {
      for (const v of [e.v1, e.v2]) {
        let list = adjacency.get(v);
        if (!list) {
          list = [];
          adjacency.set(v, list);
        }
        list.push(e);
      }
    }

    while (vertQueue.length > 0) {
      const vid = vertQueue.pop()!;
      if (visitedVerts.has(vid)) continue;
      visitedVerts.add(vid);

      for (const e of adjacency.get(vid) ?? []) {
        resEdges.add(e.id);
        if (!visitedVerts.has(e.v1)) vertQueue.push(e.v1);
        if (!visitedVerts.has(e.v2)) vertQueue.push(e.v2);
      }
    }

    for (const f of this.faces.values()) {
      if (f.outerLoop.some((vid) => visitedVerts.has(vid))) {
        resFaces.add(f.id);
      }
    }

    return { edges: resEdges, faces: resFaces };
  }

  getBoundingBox(selection?: { edges?: Set<string>; faces?: Set<string> }): {
    min: Vec3;
    max: Vec3;
  } | null {
    const vertIds = new Set<string>();
    if (selection && ((selection.edges?.size ?? 0) > 0 || (selection.faces?.size ?? 0) > 0)) {
      for (const eId of selection.edges || []) {
        const e = this.edges.get(eId);
        if (e) {
          vertIds.add(e.v1);
          vertIds.add(e.v2);
        }
      }
      for (const fId of selection.faces || []) {
        const f = this.faces.get(fId);
        if (f) {
          for (const vid of f.outerLoop) vertIds.add(vid);
        }
      }
    } else {
      for (const vid of this.vertices.keys()) vertIds.add(vid);
    }

    if (vertIds.size === 0) return null;
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };

    for (const vid of vertIds) {
      const p = this.vertices.get(vid)?.p;
      if (!p) continue;
      if (p.x < min.x) min.x = p.x;
      if (p.y < min.y) min.y = p.y;
      if (p.z < min.z) min.z = p.z;
      if (p.x > max.x) max.x = p.x;
      if (p.y > max.y) max.y = p.y;
      if (p.z > max.z) max.z = p.z;
    }

    if (!Number.isFinite(min.x)) return null;
    return { min, max };
  }

  addGuide(origin: Vec3, dir: Vec3, finiteEnd?: Vec3): GuideLine {
    const g: GuideLine = {
      id: nextId('g'),
      origin: cloneV3(origin),
      dir: normalize3(dir),
      finiteEnd: finiteEnd ? cloneV3(finiteEnd) : undefined,
    };
    this.guides.set(g.id, g);
    return g;
  }

  addDimension(p1: Vec3, p2: Vec3, offset: Vec3, text?: string): Dimension {
    const d: Dimension = {
      id: nextId('d'),
      p1: cloneV3(p1),
      p2: cloneV3(p2),
      offset: cloneV3(offset),
      text,
    };
    this.dimensions.set(d.id, d);
    return d;
  }

  /**
   * Fast O(V + F) batch ingestion of polygon faces (for .obj, .stl, .glb, .gltf, .skm imports).
   * Welds vertices via spatial hash, deduplicates edges, optionally places on Z=0, and softens coplanar diagonals.
   */
  importRawFaces(
    polygons: { points: Vec3[]; holes?: Vec3[][]; frontMaterial?: string; backMaterial?: string }[],
    options: { placeOnGround?: boolean; softenCoplanar?: boolean; softenAngleDeg?: number } = {}
  ): { edgeIds: string[]; faceIds: string[]; bbox: { min: Vec3; max: Vec3 } | null } {
    if (polygons.length === 0) {
      return { edgeIds: [], faceIds: [], bbox: null };
    }

    const placeOnGround = options.placeOnGround !== false;
    const softenCoplanar = options.softenCoplanar !== false;

    // 1. Compute incoming bounding box
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const poly of polygons) {
      for (const p of poly.points) {
        if (p.x < min.x) min.x = p.x;
        if (p.y < min.y) min.y = p.y;
        if (p.z < min.z) min.z = p.z;
        if (p.x > max.x) max.x = p.x;
        if (p.y > max.y) max.y = p.y;
        if (p.z > max.z) max.z = p.z;
      }
    }
    if (!Number.isFinite(min.x)) {
      return { edgeIds: [], faceIds: [], bbox: null };
    }

    let shiftX = 0;
    let shiftY = 0;
    let shiftZ = 0;
    if (placeOnGround) {
      shiftZ = -min.z;
      const cx = (min.x + max.x) * 0.5;
      const cy = (min.y + max.y) * 0.5;
      if (Math.hypot(cx, cy) > 25) {
        shiftX = -cx;
        shiftY = -cy;
      }
    }

    const q = (n: number) => Math.round(n * 10000);
    const vKey = (p: Vec3) => `${q(p.x)},${q(p.y)},${q(p.z)}`;
    const eKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

    // Seed spatial hash & edge map with existing model entities
    const vertHash = new Map<string, Vertex>();
    for (const v of this.vertices.values()) {
      vertHash.set(vKey(v.p), v);
    }
    const edgeMap = new Map<string, Edge>();
    for (const e of this.edges.values()) {
      edgeMap.set(eKey(e.v1, e.v2), e);
    }

    const getOrAddVertex = (raw: Vec3): Vertex => {
      const p = { x: raw.x + shiftX, y: raw.y + shiftY, z: raw.z + shiftZ };
      const k = vKey(p);
      const existing = vertHash.get(k);
      if (existing) return existing;
      const v: Vertex = { id: nextId('v'), p };
      this.vertices.set(v.id, v);
      vertHash.set(k, v);
      return v;
    };

    const importedEdgeIds: string[] = [];
    const importedFaceIds: string[] = [];
    const edgeToFaces = new Map<string, Face[]>();

    const registerLoopEdges = (loopIds: string[], face: Face) => {
      for (let i = 0; i < loopIds.length; i++) {
        const a = loopIds[i];
        const b = loopIds[(i + 1) % loopIds.length];
        if (a === b) continue;
        const k = eKey(a, b);
        let edge = edgeMap.get(k);
        if (!edge) {
          edge = { id: nextId('e'), v1: a, v2: b };
          this.edges.set(edge.id, edge);
          edgeMap.set(k, edge);
          importedEdgeIds.push(edge.id);
        }
        let list = edgeToFaces.get(edge.id);
        if (!list) {
          list = [];
          edgeToFaces.set(edge.id, list);
        }
        list.push(face);
      }
    };

    const cleanVertRing = (pts: Vec3[]): { ids: string[]; coords: Vec3[] } => {
      const ids: string[] = [];
      const coords: Vec3[] = [];
      for (const raw of pts) {
        const v = getOrAddVertex(raw);
        if (ids.length === 0 || ids[ids.length - 1] !== v.id) {
          ids.push(v.id);
          coords.push(v.p);
        }
      }
      if (ids.length > 1 && ids[0] === ids[ids.length - 1]) {
        ids.pop();
        coords.pop();
      }
      return { ids, coords };
    };

    for (const poly of polygons) {
      const outer = cleanVertRing(poly.points);
      if (outer.ids.length < 3) continue;
      const normal = computePolygonNormal(outer.coords);
      if (len3(normal) < 0.5) continue;

      const holes: string[][] = [];
      if (poly.holes) {
        for (const hPts of poly.holes) {
          const h = cleanVertRing(hPts);
          if (h.ids.length >= 3) holes.push(h.ids);
        }
      }

      const face: Face = {
        id: nextId('f'),
        outerLoop: outer.ids,
        holes,
        normal,
        frontMaterial: poly.frontMaterial || 'default_front',
        backMaterial: poly.backMaterial || 'default_back',
      };
      this.faces.set(face.id, face);
      importedFaceIds.push(face.id);

      registerLoopEdges(outer.ids, face);
      for (const hIds of holes) registerLoopEdges(hIds, face);
    }

    if (softenCoplanar) {
      // Default ≈5.7° keeps only near-coplanar seams soft; mesh imports pass a
      // larger angle so curved surfaces read as smooth instead of a dense wireframe.
      const minDot = options.softenAngleDeg !== undefined ? Math.cos((options.softenAngleDeg * Math.PI) / 180) : 0.995;
      for (const [edgeId, faces] of edgeToFaces.entries()) {
        if (faces.length === 2 && dot3(faces[0].normal, faces[1].normal) > minDot) {
          const e = this.edges.get(edgeId);
          if (e) e.soft = true;
        }
      }
    }

    return {
      edgeIds: importedEdgeIds,
      faceIds: importedFaceIds,
      bbox: {
        min: { x: min.x + shiftX, y: min.y + shiftY, z: min.z + shiftZ },
        max: { x: max.x + shiftX, y: max.y + shiftY, z: max.z + shiftZ },
      },
    };
  }

  getGroupForEntity(query: {
    edgeId?: string;
    faceId?: string;
    guideId?: string;
    dimensionId?: string;
  }): EntityGroup | null {
    for (const grp of this.groups.values()) {
      if (query.edgeId && grp.edgeIds.includes(query.edgeId)) return grp;
      if (query.faceId && grp.faceIds.includes(query.faceId)) return grp;
      if (query.guideId && grp.guideIds.includes(query.guideId)) return grp;
      if (query.dimensionId && grp.dimensionIds.includes(query.dimensionId)) return grp;
    }
    return null;
  }

  buildVertexGroupMap(): Map<string, string | null> {
    const map = new Map<string, string | null>();
    if (this.groups.size === 0) return map;

    const edgeToGroup = new Map<string, string>();
    const faceToGroup = new Map<string, string>();
    for (const grp of this.groups.values()) {
      for (const eid of grp.edgeIds) edgeToGroup.set(eid, grp.id);
      for (const fid of grp.faceIds) faceToGroup.set(fid, grp.id);
    }

    for (const e of this.edges.values()) {
      const gid = edgeToGroup.get(e.id) ?? null;
      if (gid !== null || !map.has(e.v1)) map.set(e.v1, gid);
      if (gid !== null || !map.has(e.v2)) map.set(e.v2, gid);
    }
    for (const f of this.faces.values()) {
      const gid = faceToGroup.get(f.id) ?? null;
      for (const vid of f.outerLoop) {
        if (gid !== null || !map.has(vid)) map.set(vid, gid);
      }
      for (const h of f.holes) {
        for (const vid of h) {
          if (gid !== null || !map.has(vid)) map.set(vid, gid);
        }
      }
    }
    return map;
  }

  getGroupBoundingBox(groupId: string): { min: Vec3; max: Vec3 } | null {
    const grp = this.groups.get(groupId);
    if (!grp) return null;
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    const expand = (p: Vec3) => {
      if (p.x < min.x) min.x = p.x;
      if (p.y < min.y) min.y = p.y;
      if (p.z < min.z) min.z = p.z;
      if (p.x > max.x) max.x = p.x;
      if (p.y > max.y) max.y = p.y;
      if (p.z > max.z) max.z = p.z;
    };

    for (const eId of grp.edgeIds) {
      const e = this.edges.get(eId);
      if (!e) continue;
      const p1 = this.vertices.get(e.v1)?.p;
      const p2 = this.vertices.get(e.v2)?.p;
      if (p1) expand(p1);
      if (p2) expand(p2);
    }
    for (const fId of grp.faceIds) {
      const f = this.faces.get(fId);
      if (!f) continue;
      for (const vid of f.outerLoop) {
        const p = this.vertices.get(vid)?.p;
        if (p) expand(p);
      }
    }
    for (const gId of grp.guideIds) {
      const g = this.guides.get(gId);
      if (!g) continue;
      expand(g.origin);
      if (g.finiteEnd) expand(g.finiteEnd);
    }
    for (const dId of grp.dimensionIds) {
      const d = this.dimensions.get(dId);
      if (!d) continue;
      expand(d.p1);
      expand(d.p2);
    }

    if (!Number.isFinite(min.x)) return null;
    return { min, max };
  }

  createGroup(selection: SelectionState, name?: string): EntityGroup | null {
    const faceSet = new Set<string>();
    const edgeSet = new Set<string>();
    const guideSet = new Set<string>();
    const dimSet = new Set<string>();

    for (const gId of selection.groups || []) {
      const grp = this.groups.get(gId);
      if (!grp) continue;
      for (const fid of grp.faceIds) if (this.faces.has(fid)) faceSet.add(fid);
      for (const eid of grp.edgeIds) if (this.edges.has(eid)) edgeSet.add(eid);
      for (const gid of grp.guideIds) if (this.guides.has(gid)) guideSet.add(gid);
      for (const did of grp.dimensionIds) if (this.dimensions.has(did)) dimSet.add(did);
    }

    if (selection.faces.size > 0) {
      // Mapa local vértice-vértice → arista: getFaceBoundingEdgeIds es O(aristas) por
      // cara y con mallas importadas grandes (cientos de miles de caras) se volvía O(n²).
      const edgeByKey = new Map<string, string>();
      const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
      for (const e of this.edges.values()) edgeByKey.set(key(e.v1, e.v2), e.id);
      const collect = (loop: string[]) => {
        for (let i = 0; i < loop.length; i++) {
          const eid = edgeByKey.get(key(loop[i], loop[(i + 1) % loop.length]));
          if (eid) edgeSet.add(eid);
        }
      };
      for (const fid of selection.faces) {
        const f = this.faces.get(fid);
        if (!f) continue;
        faceSet.add(fid);
        collect(f.outerLoop);
        for (const h of f.holes) collect(h);
      }
    }
    for (const eid of selection.edges) {
      if (this.edges.has(eid)) edgeSet.add(eid);
    }
    for (const gid of selection.guides) {
      if (this.guides.has(gid)) guideSet.add(gid);
    }
    for (const did of selection.dimensions || []) {
      if (this.dimensions.has(did)) dimSet.add(did);
    }

    if (faceSet.size === 0 && edgeSet.size === 0 && guideSet.size === 0 && dimSet.size === 0) {
      return null;
    }

    // Vertex isolation: find vertices used by the group AND also used outside the group
    const groupVerts = new Set<string>();
    for (const eid of edgeSet) {
      const e = this.edges.get(eid);
      if (e) {
        groupVerts.add(e.v1);
        groupVerts.add(e.v2);
      }
    }
    for (const fid of faceSet) {
      const f = this.faces.get(fid);
      if (f) {
        for (const vid of f.outerLoop) groupVerts.add(vid);
        for (const h of f.holes) for (const vid of h) groupVerts.add(vid);
      }
    }

    const externalVerts = new Set<string>();
    for (const e of this.edges.values()) {
      if (edgeSet.has(e.id)) continue;
      if (groupVerts.has(e.v1)) externalVerts.add(e.v1);
      if (groupVerts.has(e.v2)) externalVerts.add(e.v2);
    }
    for (const f of this.faces.values()) {
      if (faceSet.has(f.id)) continue;
      for (const vid of f.outerLoop) if (groupVerts.has(vid)) externalVerts.add(vid);
      for (const h of f.holes) {
        for (const vid of h) if (groupVerts.has(vid)) externalVerts.add(vid);
      }
    }

    const vRemap = new Map<string, string>();
    for (const vid of externalVerts) {
      const orig = this.vertices.get(vid);
      if (!orig) continue;
      const dup: Vertex = { id: nextId('v'), p: cloneV3(orig.p) };
      this.vertices.set(dup.id, dup);
      vRemap.set(vid, dup.id);
    }

    if (vRemap.size > 0) {
      // Also duplicate edges that are shared between a grouped face and an external face
      // (so the group owns its own edge instances and deleting/moving them doesn't break external faces)
      // Aristas del grupo que también bordean alguna cara externa (mapa local en lugar
      // de getFacesForEdge, que recorre todo el modelo por arista).
      const sharedBoundaryEdges = new Set<string>();
      const groupEdgeByKey = new Map<string, string>();
      const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
      for (const eid of edgeSet) {
        const e = this.edges.get(eid);
        if (e) groupEdgeByKey.set(key(e.v1, e.v2), eid);
      }
      const markShared = (loop: string[]) => {
        for (let i = 0; i < loop.length; i++) {
          const eid = groupEdgeByKey.get(key(loop[i], loop[(i + 1) % loop.length]));
          if (eid) sharedBoundaryEdges.add(eid);
        }
      };
      for (const f of this.faces.values()) {
        if (faceSet.has(f.id)) continue;
        markShared(f.outerLoop);
        for (const h of f.holes) markShared(h);
      }

      for (const eid of Array.from(edgeSet)) {
        const e = this.edges.get(eid);
        if (!e) continue;
        if (sharedBoundaryEdges.has(eid)) {
          // Keep original edge for external face, create isolated edge copy for group
          const newE: Edge = {
            id: nextId('e'),
            v1: vRemap.get(e.v1) || e.v1,
            v2: vRemap.get(e.v2) || e.v2,
            soft: e.soft,
            smooth: e.smooth,
          };
          // La curva acompaña a la copia del objeto; la arista que queda fuera la pierde.
          if (e.curveId) {
            newE.curveId = e.curveId;
            delete e.curveId;
          }
          this.edges.set(newE.id, newE);
          edgeSet.delete(eid);
          edgeSet.add(newE.id);
        } else {
          if (vRemap.has(e.v1)) e.v1 = vRemap.get(e.v1)!;
          if (vRemap.has(e.v2)) e.v2 = vRemap.get(e.v2)!;
        }
      }

      for (const fid of faceSet) {
        const f = this.faces.get(fid);
        if (!f) continue;
        f.outerLoop = f.outerLoop.map((vid) => vRemap.get(vid) || vid);
        f.holes = f.holes.map((h) => h.map((vid) => vRemap.get(vid) || vid));
      }
    }

    // Remove grouped entities from any existing groups before adding to new group
    for (const grp of this.groups.values()) {
      grp.edgeIds = grp.edgeIds.filter((id) => !edgeSet.has(id));
      grp.faceIds = grp.faceIds.filter((id) => !faceSet.has(id));
      grp.guideIds = grp.guideIds.filter((id) => !guideSet.has(id));
      grp.dimensionIds = grp.dimensionIds.filter((id) => !dimSet.has(id));
    }
    this.pruneGroups();

    const groupNum = this.groups.size + 1;
    const group: EntityGroup = {
      id: nextId('grp'),
      name: (name && name.trim()) || `Objeto ${groupNum}`,
      edgeIds: Array.from(edgeSet),
      faceIds: Array.from(faceSet),
      guideIds: Array.from(guideSet),
      dimensionIds: Array.from(dimSet),
      hidden: false,
    };
    this.groups.set(group.id, group);
    return group;
  }

  explodeGroup(
    groupId: string
  ): { edgeIds: string[]; faceIds: string[]; guideIds: string[]; dimensionIds: string[] } | null {
    const grp = this.groups.get(groupId);
    if (!grp) return null;
    const edgeIds = [...grp.edgeIds];
    const faceIds = [...grp.faceIds];
    const guideIds = [...grp.guideIds];
    const dimensionIds = [...grp.dimensionIds];

    this.groups.delete(groupId);
    this.weldAndCleanup();

    return {
      edgeIds: edgeIds.filter((id) => this.edges.has(id)),
      faceIds: faceIds.filter((id) => this.faces.has(id)),
      guideIds: guideIds.filter((id) => this.guides.has(id)),
      dimensionIds: dimensionIds.filter((id) => this.dimensions.has(id)),
    };
  }

  renameGroup(groupId: string, name: string): void {
    const grp = this.groups.get(groupId);
    if (grp && name.trim()) {
      grp.name = name.trim();
    }
  }

  toggleGroupHidden(groupId: string): void {
    const grp = this.groups.get(groupId);
    if (grp) {
      grp.hidden = !grp.hidden;
    }
  }

  isEntityHidden(query: {
    edgeId?: string;
    faceId?: string;
    guideId?: string;
    dimensionId?: string;
  }): boolean {
    const grp = this.getGroupForEntity(query);
    return Boolean(grp?.hidden);
  }

  pruneGroups(): void {
    for (const [gid, grp] of Array.from(this.groups.entries())) {
      grp.edgeIds = grp.edgeIds.filter((id) => this.edges.has(id));
      grp.faceIds = grp.faceIds.filter((id) => this.faces.has(id));
      grp.guideIds = grp.guideIds.filter((id) => this.guides.has(id));
      grp.dimensionIds = grp.dimensionIds.filter((id) => this.dimensions.has(id));
      if (
        grp.edgeIds.length === 0 &&
        grp.faceIds.length === 0 &&
        grp.guideIds.length === 0 &&
        grp.dimensionIds.length === 0
      ) {
        this.groups.delete(gid);
      }
    }
  }
}
