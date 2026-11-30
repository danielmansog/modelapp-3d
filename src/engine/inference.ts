import { BRepModel } from './model';
import { AxisLock, Face, InferenceResult, Plane, Vec2, Vec3 } from './types';
import {
  add3,
  closestRayToSegment,
  cross3,
  dist3,
  dot3,
  len3,
  lerp3,
  lineSegmentIntersect3D,
  normalize3,
  planeBasis,
  pointInFace2D,
  pointOnSegmentStrict,
  projectTo2D,
  rayPlaneIntersect,
  scale3,
  segmentSegmentIntersect3D,
  sub3,
} from './math';
import { ProjectionSource, ScreenPoint, VertexScreenCache, getScreenProjector } from './screenCache';

export interface CameraProjectionAdapter extends ProjectionSource {
  rayFromNDC(ndcX: number, ndcY: number): { origin: Vec3; dir: Vec3 };
}

export interface InferenceOptions {
  anchor?: Vec3 | null;
  axisLock?: AxisLock;
  constraintPlane?: Plane | null;
  referenceDir?: Vec3 | null;
}

const SNAP_RADIUS_PX = 12;
/** Tolerancia 3D para considerar que una arista o guía pasa por el anclaje. */
const ANCHOR_LINE_TOL = 1e-4;

/**
 * Dirección clave que parte del anclaje: los ejes del mundo, la prolongación de una
 * arista que termina ahí o la de una guía (de regla) que termina o pasa por ahí.
 */
interface AnchorDirection {
  dir: Vec3;
  type: 'edge_extension' | 'guide_extension' | 'perpendicular' | 'axis_x' | 'axis_y' | 'axis_z';
  label: string;
  color: string;
  entityId?: string;
  edgeId?: string;
}

function axisDirections(): AnchorDirection[] {
  return [
    { dir: { x: 1, y: 0, z: 0 }, type: 'axis_x', label: 'En el eje rojo', color: '#DC2626' },
    { dir: { x: 0, y: 1, z: 0 }, type: 'axis_y', label: 'En el eje verde', color: '#16A34A' },
    { dir: { x: 0, y: 0, z: 1 }, type: 'axis_z', label: 'En el eje azul', color: '#2563EB' },
  ];
}

/**
 * Líneas que terminan en el anclaje (o pasan por él): la dirección de cada arista
 * incidente y de cada guía se ofrece como prolongación recta. Así, al empezar una línea
 * desde un vértice, se puede seguir la continuidad de las aristas y guías que llegan a él.
 */
function collectAnchorDirections(model: BRepModel, anchor: Vec3): AnchorDirection[] {
  const out: AnchorDirection[] = [];
  const touches = (p: Vec3) => dist3(anchor, p) <= ANCHOR_LINE_TOL;

  for (const edge of model.edges.values()) {
    const p1 = model.vertices.get(edge.v1)?.p;
    const p2 = model.vertices.get(edge.v2)?.p;
    if (!p1 || !p2) continue;
    const onLine =
      touches(p1) || touches(p2) || pointOnSegmentStrict(anchor, p1, p2, ANCHOR_LINE_TOL).on;
    if (!onLine) continue;
    const delta = sub3(p2, p1);
    if (len3(delta) < 1e-6) continue;
    out.push({
      dir: normalize3(delta),
      type: 'edge_extension',
      label: 'Continuación de arista',
      color: '#EF4444',
      entityId: edge.id,
      edgeId: edge.id,
    });
  }

  for (const guide of model.guides.values()) {
    const end = guide.finiteEnd;
    const delta = end ? sub3(end, guide.origin) : guide.dir;
    if (len3(delta) < 1e-6) continue;
    const dir = normalize3(delta);
    let onLine: boolean;
    if (end) {
      onLine =
        touches(guide.origin) ||
        touches(end) ||
        pointOnSegmentStrict(anchor, guide.origin, end, ANCHOR_LINE_TOL).on;
    } else {
      const rel = sub3(anchor, guide.origin);
      const proj = add3(guide.origin, scale3(dir, dot3(rel, dir)));
      onLine = dist3(anchor, proj) <= ANCHOR_LINE_TOL;
    }
    if (!onLine) continue;
    out.push({
      dir,
      type: 'guide_extension',
      label: 'Continuación de guía',
      color: '#525252',
      entityId: guide.id,
    });
  }

  return out;
}

/**
 * Perpendiculares a las líneas del anclaje dentro de un plano (la cara bajo el cursor,
 * el plano de dibujo o la cara más visible del anclaje). En 3D una perpendicular no es
 * única: fijar el plano es lo que la hace predecible y útil al dibujar.
 */
function perpendicularDirections(
  directions: AnchorDirection[],
  planeNormal: Vec3
): AnchorDirection[] {
  const normal = normalize3(planeNormal);
  const out: AnchorDirection[] = [];
  for (const source of directions) {
    if (source.type !== 'edge_extension' && source.type !== 'guide_extension') continue;
    const perp = cross3(normal, source.dir);
    if (len3(perp) < 1e-4) continue;
    out.push({
      dir: normalize3(perp),
      type: 'perpendicular',
      label: source.type === 'guide_extension' ? 'Perpendicular a guía' : 'Perpendicular a arista',
      color: '#D946EF',
      entityId: source.entityId,
      edgeId: source.edgeId,
    });
  }
  return out;
}

/**
 * Cara más de frente entre las que tocan las aristas del anclaje. Sirve de plano para
 * las perpendiculares cuando el cursor ya no está sobre ninguna cara (por ejemplo, al
 * prolongar una línea más allá del borde de la cara en la que se empezó).
 */
function referenceFaceNormalAtAnchor(
  model: BRepModel,
  directions: AnchorDirection[],
  viewDir: Vec3
): Vec3 | null {
  let best: Face | null = null;
  let bestDot = Infinity;
  const seen = new Set<string>();
  for (const direction of directions) {
    if (!direction.edgeId) continue;
    for (const face of model.getFacesForEdge(direction.edgeId)) {
      if (seen.has(face.id)) continue;
      seen.add(face.id);
      const d = dot3(face.normal, viewDir);
      if (d < bestDot) {
        bestDot = d;
        best = face;
      }
    }
  }
  return best ? normalize3(best.normal) : null;
}

/**
 * Engancha un punto (sobre una cara o el plano de dibujo) a la línea clave del anclaje
 * que pase más cerca en pantalla. Los ejes conservan su nombre y prioridad; las
 * prolongaciones y perpendiculares de aristas y guías usan el mismo radio de enganche
 * que los puntos medios.
 */
function checkAnchorSnapFromPoint(
  pt: Vec3,
  anchor: Vec3,
  anchorDirections: AnchorDirection[],
  camera: CameraProjectionAdapter,
  w: number,
  h: number
): InferenceResult | null {
  const delta = sub3(pt, anchor);
  if (len3(delta) < 1e-4) return null;

  const sPt = camera.projectToScreen(pt, w, h);
  if (!sPt.visible) return null;

  const candidates: { candidate: AnchorDirection; maxPx: number }[] = [
    ...axisDirections().map((candidate) => ({ candidate, maxPx: 10 })),
    ...anchorDirections.map((candidate) => ({ candidate, maxPx: SNAP_RADIUS_PX })),
  ];

  let best: { point: Vec3; candidate: AnchorDirection; px: number } | null = null;
  for (const { candidate, maxPx } of candidates) {
    const t = dot3(delta, candidate.dir);
    const proj = add3(anchor, scale3(candidate.dir, t));
    const sProj = camera.projectToScreen(proj, w, h);
    if (!sProj.visible) continue;
    const px = Math.hypot(sProj.x - sPt.x, sProj.y - sPt.y);
    if (px <= maxPx && (!best || px < best.px)) {
      best = { point: proj, candidate, px };
    }
  }
  if (!best) return null;

  const result: InferenceResult = {
    point: best.point,
    type: best.candidate.type,
    label: best.candidate.label,
    color: best.candidate.color,
    axisOrigin: anchor,
    axisDir: best.candidate.dir,
  };
  if (best.candidate.entityId) result.entityId = best.candidate.entityId;
  if (best.candidate.edgeId) result.edgeId = best.candidate.edgeId;
  return result;
}

export function runInference(
  ndcX: number,
  ndcY: number,
  viewportW: number,
  viewportH: number,
  camera: CameraProjectionAdapter,
  model: BRepModel,
  options: InferenceOptions = {}
): InferenceResult {
  const screenX = ((ndcX + 1) * 0.5) * viewportW;
  const screenY = ((1 - ndcY) * 0.5) * viewportH;
  const ray = camera.rayFromNDC(ndcX, ndcY);

  const project = getScreenProjector(camera, viewportW, viewportH);
  const tmpScreen: ScreenPoint = { x: 0, y: 0, visible: false };
  const screenDist = (pt: Vec3): number => {
    project(pt, tmpScreen);
    if (!tmpScreen.visible) return Infinity;
    return Math.hypot(tmpScreen.x - screenX, tmpScreen.y - screenY);
  };
  // Lazily built: only needed when the model has geometry to scan.
  let vcache: VertexScreenCache | null = null;
  const getCache = () => (vcache ??= new VertexScreenCache(model, project));

  // Face under the cursor. Snaps to a vertex, an edge or an axis must keep
  // reporting the plane of the face they belong to: otherwise drawing tools
  // (rectangle, circle, arc…) fall back to the ground plane when the first
  // click catches the edge of the very face the user is drawing on.
  let faceUnderRayCache: ReturnType<typeof pickFaceAlongRay> | null = null;
  let faceUnderRayComputed = false;
  const getFaceUnderRay = (): ReturnType<typeof pickFaceAlongRay> => {
    if (!faceUnderRayComputed) {
      faceUnderRayComputed = true;
      faceUnderRayCache = pickFaceAlongRay(ray.origin, ray.dir, model);
    }
    return faceUnderRayCache;
  };
  // Without a face under the cursor (silhouette, edge-on face…), pick the
  // adjacent face that looks most towards the camera.
  const bestFaceNormal = (faces: Face[]): Vec3 | undefined => {
    let best: Face | null = null;
    let bestDot = Infinity;
    for (const face of faces) {
      const d = dot3(face.normal, ray.dir);
      if (d < bestDot) {
        bestDot = d;
        best = face;
      }
    }
    return best?.normal;
  };
  const normalFromVertex = (vertexId: string): Vec3 | undefined => {
    const under = getFaceUnderRay();
    if (under) return under.normal;
    const adjacent: Face[] = [];
    for (const face of model.faces.values()) {
      if (model.faceUsesVertex(face, vertexId)) adjacent.push(face);
    }
    return bestFaceNormal(adjacent);
  };
  const normalFromEdge = (edgeId: string): Vec3 | undefined => {
    const under = getFaceUnderRay();
    if (under) return under.normal;
    return bestFaceNormal(model.getFacesForEdge(edgeId));
  };

  // Helper: if axisLock is active relative to anchor, project any snapped candidate onto the locked axis line
  const applyAxisLock = (candidate: Vec3): Vec3 | null => {
    if (!options.axisLock || !options.anchor) return candidate;
    const axisDir =
      options.axisLock === 'x'
        ? { x: 1, y: 0, z: 0 }
        : options.axisLock === 'y'
          ? { x: 0, y: 1, z: 0 }
          : { x: 0, y: 0, z: 1 };
    const t = dot3(sub3(candidate, options.anchor), axisDir);
    return add3(options.anchor, scale3(axisDir, t));
  };

  // Solo se calculan si de verdad hace falta enganchar a una línea del anclaje.
  let anchorDirectionsCache: AnchorDirection[] | null = null;
  const getAnchorDirections = (): AnchorDirection[] => {
    if (!options.anchor) return [];
    return (anchorDirectionsCache ??= collectAnchorDirections(model, options.anchor));
  };

  // 1. Check Origin (0,0,0)
  const originPt = { x: 0, y: 0, z: 0 };
  const originPx = screenDist(originPt);

  // 2. Check Vertices (Endpoints)
  let bestEndpoint: { pt: Vec3; id: string; px: number } | null = null;
  for (const v of model.vertices.values()) {
    const d = getCache().vertexDist(v.id, screenX, screenY);
    if (d <= SNAP_RADIUS_PX && (!bestEndpoint || d < bestEndpoint.px)) {
      bestEndpoint = { pt: v.p, id: v.id, px: d };
    }
  }

  if (bestEndpoint) {
    const locked = applyAxisLock(bestEndpoint.pt);
    if (locked && options.axisLock && options.anchor) {
      return {
        point: locked,
        type: `axis_${options.axisLock}`,
        label: `Desde punto final (${options.axisLock.toUpperCase()})`,
        color: axisColor(options.axisLock),
        entityId: bestEndpoint.id,
        axisOrigin: options.anchor,
        axisDir: axisVec(options.axisLock),
        normal: normalFromVertex(bestEndpoint.id),
      };
    }
    return {
      point: { ...bestEndpoint.pt },
      type: 'endpoint',
      label: 'Punto final',
      color: '#16A34A',
      entityId: bestEndpoint.id,
      normal: normalFromVertex(bestEndpoint.id),
    };
  }

  // Guide segments (infinite lines are clipped to a large span) are shared by
  // the midpoint split below and by the guide intersection checks.
  const guideSegs: { a: Vec3; b: Vec3 }[] =
    model.guides.size > 0
      ? Array.from(model.guides.values()).map((g) => ({
          a: g.finiteEnd ? g.origin : add3(g.origin, scale3(g.dir, -800)),
          b: g.finiteEnd ?? add3(g.origin, scale3(g.dir, 800)),
        }))
      : [];

  // 3. Check Midpoints. A guide crossing an edge splits it into pieces, and the
  // midpoint of every piece is a snap too (e.g. from an edge end to the crossing).
  let bestMid: { pt: Vec3; edgeId: string; px: number; label: string } | null = null;
  for (const e of model.edges.values()) {
    if (!getCache().segmentMayBeNear(e.v1, e.v2, screenX, screenY, SNAP_RADIUS_PX)) continue;
    const p1 = model.vertices.get(e.v1)?.p;
    const p2 = model.vertices.get(e.v2)?.p;
    if (!p1 || !p2) continue;
    const ts = [0, 1];
    for (const g of guideSegs) {
      const hit = segmentSegmentIntersect3D(g.a, g.b, p1, p2, 1e-4);
      if (!hit || hit.tb <= 1e-6 || hit.tb >= 1 - 1e-6) continue;
      if (ts.every((t) => Math.abs(t - hit.tb) > 1e-6)) ts.push(hit.tb);
    }
    ts.sort((a, b) => a - b);
    const split = ts.length > 2;
    // The whole-edge midpoint keeps working even when a guide crosses the edge.
    const midTs: { t: number; label: string }[] = [{ t: 0.5, label: 'Punto medio' }];
    if (split) {
      for (let i = 0; i < ts.length - 1; i++) {
        midTs.push({ t: (ts[i] + ts[i + 1]) * 0.5, label: 'Punto medio del tramo' });
      }
    }
    for (const { t, label } of midTs) {
      const mid = lerp3(p1, p2, t);
      const d = screenDist(mid);
      if (d <= SNAP_RADIUS_PX && (!bestMid || d < bestMid.px)) {
        bestMid = { pt: mid, edgeId: e.id, px: d, label };
      }
    }
  }

  if (bestMid) {
    const locked = applyAxisLock(bestMid.pt);
    if (locked && options.axisLock && options.anchor) {
      return {
        point: locked,
        type: `axis_${options.axisLock}`,
        label: `Desde punto medio (${options.axisLock.toUpperCase()})`,
        color: axisColor(options.axisLock),
        edgeId: bestMid.edgeId,
        axisOrigin: options.anchor,
        axisDir: axisVec(options.axisLock),
        normal: normalFromEdge(bestMid.edgeId),
      };
    }
    return {
      point: bestMid.pt,
      type: 'midpoint',
      label: bestMid.label,
      color: '#06B6D4',
      edgeId: bestMid.edgeId,
      normal: normalFromEdge(bestMid.edgeId),
    };
  }

  if (originPx <= SNAP_RADIUS_PX && !options.axisLock) {
    return {
      point: originPt,
      type: 'origin',
      label: 'Origen',
      color: '#16A34A',
      normal: getFaceUnderRay()?.normal,
    };
  }

  // 3b. Check Guide-Guide, Guide-Edge and Guide-Axis Intersections
  if (guideSegs.length > 0) {
    const hits: { pt: Vec3; px: number }[] = [];
    const addIntersection = (pt: Vec3) => {
      const px = screenDist(pt);
      if (px <= SNAP_RADIUS_PX) hits.push({ pt, px });
    };

    // El cruce de una guía con los ejes del mundo (rojo, verde o azul desde
    // el origen) también es un punto clave.
    const worldAxes = axisDirections();
    for (let i = 0; i < guideSegs.length; i++) {
      for (let j = i + 1; j < guideSegs.length; j++) {
        const hit = segmentSegmentIntersect3D(guideSegs[i].a, guideSegs[i].b, guideSegs[j].a, guideSegs[j].b, 1e-4);
        if (hit) addIntersection(hit.point);
      }
      for (const e of model.edges.values()) {
        const p1 = model.vertices.get(e.v1)?.p;
        const p2 = model.vertices.get(e.v2)?.p;
        if (!p1 || !p2) continue;
        const hit = segmentSegmentIntersect3D(guideSegs[i].a, guideSegs[i].b, p1, p2, 1e-4);
        if (hit) addIntersection(hit.point);
      }

      for (const axis of worldAxes) {
        const hit = lineSegmentIntersect3D(originPt, axis.dir, guideSegs[i].a, guideSegs[i].b, 1e-4);
        if (hit) addIntersection(hit.point);
      }
    }

    let bestInt: { pt: Vec3; px: number } | null = null;
    for (const candidate of hits) {
      if (!bestInt || candidate.px < bestInt.px) bestInt = candidate;
    }

    if (bestInt) {
      const locked = applyAxisLock(bestInt.pt);
      if (locked && options.axisLock && options.anchor) {
        return {
          point: locked,
          type: `axis_${options.axisLock}`,
          label: `Desde intersección (${options.axisLock.toUpperCase()})`,
          color: axisColor(options.axisLock),
          axisOrigin: options.anchor,
          axisDir: axisVec(options.axisLock),
          normal: getFaceUnderRay()?.normal,
        };
      }
      return {
        point: bestInt.pt,
        type: 'intersection',
        label: 'Intersección',
        color: '#111111',
        faceId: getFaceUnderRay()?.faceId,
        normal: getFaceUnderRay()?.normal,
      };
    }
  }

  // 4. If explicit axisLock is active from anchor, intersect ray with locked axis line
  if (options.axisLock && options.anchor) {
    const axisDir = axisVec(options.axisLock);
    const pt = projectRayOntoLine(ray.origin, ray.dir, options.anchor, axisDir);
    return {
      point: pt,
      type: `axis_${options.axisLock}`,
      label:
        options.axisLock === 'x'
          ? 'En el eje rojo'
          : options.axisLock === 'y'
            ? 'En el eje verde'
            : 'En el eje azul',
      color: axisColor(options.axisLock),
      axisOrigin: options.anchor,
      axisDir,
      normal: getFaceUnderRay()?.normal,
    };
  }

  // 5. Check On Edge
  let bestEdgeHit: { pt: Vec3; edgeId: string; px: number } | null = null;
  for (const e of model.edges.values()) {
    if (!getCache().segmentMayBeNear(e.v1, e.v2, screenX, screenY, SNAP_RADIUS_PX)) continue;
    const p1 = model.vertices.get(e.v1)?.p;
    const p2 = model.vertices.get(e.v2)?.p;
    if (!p1 || !p2) continue;
    const closest = closestRayToSegment(ray.origin, ray.dir, p1, p2);
    const px = screenDist(closest.segPoint);
    if (px <= SNAP_RADIUS_PX * 0.85 && (!bestEdgeHit || px < bestEdgeHit.px)) {
      bestEdgeHit = { pt: closest.segPoint, edgeId: e.id, px };
    }
  }

  // 5b. Guide lines lock just like edges (they usually lie over a face, so they must be
  // checked before faces); the closer of edge and guide wins.
  let bestGuide: { pt: Vec3; id: string; px: number } | null = null;
  for (const g of model.guides.values()) {
    const far = g.finiteEnd || add3(g.origin, scale3(g.dir, 800));
    const start = g.finiteEnd ? g.origin : add3(g.origin, scale3(g.dir, -800));
    const closest = closestRayToSegment(ray.origin, ray.dir, start, far);
    const px = screenDist(closest.segPoint);
    if (px <= SNAP_RADIUS_PX * 0.85 && (!bestGuide || px < bestGuide.px)) {
      bestGuide = { pt: closest.segPoint, id: g.id, px };
    }
  }

  if (bestGuide && (!bestEdgeHit || bestGuide.px < bestEdgeHit.px)) {
    return {
      point: bestGuide.pt,
      type: 'guide',
      label: 'En la línea guía',
      color: '#525252',
      entityId: bestGuide.id,
      faceId: getFaceUnderRay()?.faceId,
      normal: getFaceUnderRay()?.normal,
    };
  }

  if (bestEdgeHit) {
    return {
      point: bestEdgeHit.pt,
      type: 'on_edge',
      label: 'En la arista',
      color: '#EF4444',
      edgeId: bestEdgeHit.edgeId,
      normal: normalFromEdge(bestEdgeHit.edgeId),
    };
  }

  // 6. Check On Face (ray-plane intersection + 2D point-in-face)
  const faceHit = getFaceUnderRay();
  if (faceHit) {
    // Check axis, extension and perpendicular inference relative to anchor on the face plane
    if (options.anchor) {
      const anchorDirs = getAnchorDirections();
      const candidates = [...anchorDirs, ...perpendicularDirections(anchorDirs, faceHit.normal)];
      const anchorInf = checkAnchorSnapFromPoint(
        faceHit.point,
        options.anchor,
        candidates,
        camera,
        viewportW,
        viewportH
      );
      if (anchorInf) return { ...anchorInf, normal: faceHit.normal };
    }
    return {
      point: faceHit.point,
      type: 'on_face',
      label: 'En la cara',
      color: '#2563EB',
      faceId: faceHit.faceId,
      normal: faceHit.normal,
    };
  }

  // 8. Check Axis Inference lines from anchor (including vertical Blue Z-axis in 3D!)
  if (options.anchor) {
    const candidates: { axis: 'x' | 'y' | 'z'; dir: Vec3; label: string; color: string }[] = [
      { axis: 'x', dir: { x: 1, y: 0, z: 0 }, label: 'En el eje rojo', color: '#DC2626' },
      { axis: 'y', dir: { x: 0, y: 1, z: 0 }, label: 'En el eje verde', color: '#16A34A' },
      { axis: 'z', dir: { x: 0, y: 0, z: 1 }, label: 'En el eje azul', color: '#2563EB' },
    ];
    let bestAxis: { pt: Vec3; axis: 'x' | 'y' | 'z'; dir: Vec3; label: string; color: string; px: number } | null = null;
    for (const c of candidates) {
      const pt = projectRayOntoLine(ray.origin, ray.dir, options.anchor, c.dir);
      const px = screenDist(pt);
      if (px <= SNAP_RADIUS_PX * 1.15 && (!bestAxis || px < bestAxis.px)) {
        bestAxis = { pt, ...c, px };
      }
    }
    if (bestAxis) {
      return {
        point: bestAxis.pt,
        type: `axis_${bestAxis.axis}`,
        label: bestAxis.label,
        color: bestAxis.color,
        axisOrigin: options.anchor,
        axisDir: bestAxis.dir,
        normal: getFaceUnderRay()?.normal,
      };
    }

    // Continuación y perpendiculares de aristas y guías que llegan al anclaje
    // (en espacio libre se usa la cara más visible del anclaje como plano).
    const anchorDirs = getAnchorDirections();
    const anchorPlane: Vec3 =
      referenceFaceNormalAtAnchor(model, anchorDirs, ray.dir) ??
      options.constraintPlane?.normal ??
      { x: 0, y: 0, z: 1 };
    const anchorCandidates = [
      ...anchorDirs,
      ...perpendicularDirections(anchorDirs, anchorPlane),
    ];
    let bestAnchorLine: { pt: Vec3; candidate: AnchorDirection; px: number } | null = null;
    for (const candidate of anchorCandidates) {
      const pt = projectRayOntoLine(ray.origin, ray.dir, options.anchor, candidate.dir);
      const px = screenDist(pt);
      if (px <= SNAP_RADIUS_PX && (!bestAnchorLine || px < bestAnchorLine.px)) {
        bestAnchorLine = { pt, candidate, px };
      }
    }
    if (bestAnchorLine) {
      const result: InferenceResult = {
        point: bestAnchorLine.pt,
        type: bestAnchorLine.candidate.type,
        label: bestAnchorLine.candidate.label,
        color: bestAnchorLine.candidate.color,
        axisOrigin: options.anchor,
        axisDir: bestAnchorLine.candidate.dir,
        normal: getFaceUnderRay()?.normal,
      };
      if (bestAnchorLine.candidate.entityId) result.entityId = bestAnchorLine.candidate.entityId;
      if (bestAnchorLine.candidate.edgeId) result.edgeId = bestAnchorLine.candidate.edgeId;
      return result;
    }

    // Check perpendicular / parallel to referenceDir (Magenta inference)
    if (options.referenceDir && len3(options.referenceDir) > 0.5) {
      const parDir = normalize3(options.referenceDir);
      const perpDir = normalize3(cross3(parDir, { x: 0, y: 0, z: 1 }));
      const magDirs = [
        { dir: parDir, type: 'parallel' as const, label: 'Paralelo a la arista' },
        ...(len3(perpDir) > 0.5
          ? [{ dir: perpDir, type: 'perpendicular' as const, label: 'Perpendicular a la arista' }]
          : []),
      ];
      for (const m of magDirs) {
        const pt = projectRayOntoLine(ray.origin, ray.dir, options.anchor, m.dir);
        if (screenDist(pt) <= SNAP_RADIUS_PX) {
          return {
            point: pt,
            type: m.type,
            label: m.label,
            color: '#D946EF',
            axisOrigin: options.anchor,
            axisDir: m.dir,
            normal: getFaceUnderRay()?.normal,
          };
        }
      }
    }
  }

  // 8b. Check World Axes through Origin (Red X, Green Y, Blue Z)
  {
    const worldAxes: { axis: 'x' | 'y' | 'z'; dir: Vec3; label: string; color: string }[] = [
      { axis: 'x', dir: { x: 1, y: 0, z: 0 }, label: 'En el eje rojo', color: '#DC2626' },
      { axis: 'y', dir: { x: 0, y: 1, z: 0 }, label: 'En el eje verde', color: '#16A34A' },
      { axis: 'z', dir: { x: 0, y: 0, z: 1 }, label: 'En el eje azul', color: '#2563EB' },
    ];
    let bestWorldAxis: { pt: Vec3; axis: 'x' | 'y' | 'z'; dir: Vec3; label: string; color: string; px: number } | null = null;
    for (const c of worldAxes) {
      const pt = projectRayOntoLine(ray.origin, ray.dir, originPt, c.dir);
      if (dot3(sub3(pt, ray.origin), ray.dir) <= 0) continue;
      const px = screenDist(pt);
      if (px <= SNAP_RADIUS_PX && (!bestWorldAxis || px < bestWorldAxis.px)) {
        bestWorldAxis = { pt, ...c, px };
      }
    }
    if (bestWorldAxis) {
      return {
        point: bestWorldAxis.pt,
        type: `axis_${bestWorldAxis.axis}`,
        label: bestWorldAxis.label,
        color: bestWorldAxis.color,
        axisOrigin: originPt,
        axisDir: bestWorldAxis.dir,
        normal: getFaceUnderRay()?.normal,
      };
    }
  }

  // 9. Constraint Plane or Ground Plane (Z = 0)
  const targetPlane: Plane = options.constraintPlane || { normal: { x: 0, y: 0, z: 1 }, d: 0 };
  const hit = rayPlaneIntersect(ray.origin, ray.dir, targetPlane);
  if (hit && hit.t < 2000) {
    if (options.anchor) {
      const anchorDirs = getAnchorDirections();
      const candidates = [...anchorDirs, ...perpendicularDirections(anchorDirs, targetPlane.normal)];
      const anchorInf = checkAnchorSnapFromPoint(
        hit.point,
        options.anchor,
        candidates,
        camera,
        viewportW,
        viewportH
      );
      if (anchorInf) return anchorInf;
    }
    return {
      point: hit.point,
      type: 'ground',
      label: '',
      color: '#111111',
      normal: targetPlane.normal,
    };
  }

  // Fallback: vertical plane facing camera through anchor or origin
  const fallbackOrigin = options.anchor || originPt;
  const camHoriz = normalize3({ x: ray.dir.x, y: ray.dir.y, z: 0 });
  const vPlaneNorm = len3(camHoriz) > 0.2 ? camHoriz : { x: 0, y: 1, z: 0 };
  const vPlane: Plane = { normal: vPlaneNorm, d: -dot3(vPlaneNorm, fallbackOrigin) };
  const vHit = rayPlaneIntersect(ray.origin, ray.dir, vPlane);
  if (vHit) {
    return {
      point: vHit.point,
      type: 'none',
      label: '',
      color: '#111111',
      normal: vPlaneNorm,
    };
  }

  return {
    point: add3(ray.origin, scale3(ray.dir, 10)),
    type: 'none',
    label: '',
    color: '#111111',
  };
}

/** Double-sided Möller–Trumbore; returns the ray parameter of the hit, or null. */
function rayTriangleT(o: Vec3, d: Vec3, a: Vec3, b: Vec3, c: Vec3): number | null {
  const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z;
  const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
  const px = d.y * e2z - d.z * e2y;
  const py = d.z * e2x - d.x * e2z;
  const pz = d.x * e2y - d.y * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  const scale = Math.abs(e1x * e1x + e1y * e1y + e1z * e1z) + Math.abs(e2x * e2x + e2y * e2y + e2z * e2z);
  if (Math.abs(det) <= 1e-12 * scale) return null;
  const inv = 1 / det;
  const tx = o.x - a.x, ty = o.y - a.y, tz = o.z - a.z;
  const u = (tx * px + ty * py + tz * pz) * inv;
  const eps = 1e-7;
  if (u < -eps || u > 1 + eps) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
  if (v < -eps || u + v > 1 + eps) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t >= 0 ? t : null;
}

export function pickFaceAlongRay(
  rayOrigin: Vec3,
  rayDir: Vec3,
  model: BRepModel
): { faceId: string; point: Vec3; normal: Vec3; t: number } | null {
  let closest: { faceId: string; point: Vec3; normal: Vec3; t: number } | null = null;

  for (const face of model.faces.values()) {
    if (face.outerLoop.length === 3 && face.holes.length === 0) {
      const a = model.vertices.get(face.outerLoop[0])?.p;
      const b = model.vertices.get(face.outerLoop[1])?.p;
      const c = model.vertices.get(face.outerLoop[2])?.p;
      if (!a || !b || !c) continue;
      const t = rayTriangleT(rayOrigin, rayDir, a, b, c);
      if (t !== null && (!closest || t < closest.t)) {
        closest = {
          faceId: face.id,
          point: { x: rayOrigin.x + rayDir.x * t, y: rayOrigin.y + rayDir.y * t, z: rayOrigin.z + rayDir.z * t },
          normal: face.normal,
          t,
        };
      }
      continue;
    }
    const plane = model.getFacePlane(face);
    if (!plane) continue;
    const hit = rayPlaneIntersect(rayOrigin, rayDir, plane);
    if (!hit) continue;
    if (closest && hit.t >= closest.t) continue;

    const { origin, u, v } = planeBasis(face.normal);
    const pt2D = projectTo2D(hit.point, origin, u, v);
    const outer2D = face.outerLoop
      .map((id) => model.vertices.get(id)?.p)
      .filter(Boolean)
      .map((p) => projectTo2D(p!, origin, u, v));
    if (outer2D.length < 3) continue;

    const holes2D: Vec2[][] = face.holes.map((h) =>
      h
        .map((id) => model.vertices.get(id)?.p)
        .filter(Boolean)
        .map((p) => projectTo2D(p!, origin, u, v))
    );

    if (pointInFace2D(pt2D, outer2D, holes2D)) {
      closest = { faceId: face.id, point: hit.point, normal: face.normal, t: hit.t };
    }
  }
  return closest;
}

export function projectRayOntoLine(
  rayOrigin: Vec3,
  rayDir: Vec3,
  lineOrigin: Vec3,
  lineDir: Vec3
): Vec3 {
  const u = normalize3(rayDir);
  const v = normalize3(lineDir);
  const w0 = sub3(rayOrigin, lineOrigin);
  const a = dot3(u, u);
  const b = dot3(u, v);
  const c = dot3(v, v);
  const d = dot3(u, w0);
  const e = dot3(v, w0);
  const denom = a * c - b * b;
  if (Math.abs(denom) < 1e-6) {
    return add3(lineOrigin, scale3(v, e / c));
  }
  const tc = (a * e - b * d) / denom;
  return add3(lineOrigin, scale3(v, tc));
}

function axisVec(axis: 'x' | 'y' | 'z'): Vec3 {
  if (axis === 'x') return { x: 1, y: 0, z: 0 };
  if (axis === 'y') return { x: 0, y: 1, z: 0 };
  return { x: 0, y: 0, z: 1 };
}

function axisColor(axis: 'x' | 'y' | 'z'): string {
  if (axis === 'x') return '#DC2626';
  if (axis === 'y') return '#16A34A';
  return '#2563EB';
}
