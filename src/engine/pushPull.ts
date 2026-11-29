import { Face, Vec3 } from './types';
import { BRepModel } from './model';
import {
  EPS,
  add3,
  canonicalPlaneKey,
  cloneV3,
  cross3,
  dot3,
  interiorPointOfPolygon2D,
  len3,
  normalize3,
  planeBasis,
  planeFromPointNormal,
  pointInFace2D,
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

export function computePushPullPreview(
  model: BRepModel,
  faceId: string,
  distance: number,
  createCopy = false
): PushPullPreview | null {
  const face = model.faces.get(faceId);
  if (!face) return null;
  const loops = getFaceLoops3D(model, face);
  if (!loops) return null;

  const delta = scale3(face.normal, distance);
  const capOuter = loops.outer.map((p) => add3(p, delta));
  const capHoles = loops.holes.map((h) => h.map((p) => add3(p, delta)));

  const sideQuads: [Vec3, Vec3, Vec3, Vec3][] = [];
  const collectQuads = (ring: Vec3[], capRing: Vec3[]) => {
    for (let i = 0; i < ring.length; i++) {
      const next = (i + 1) % ring.length;
      sideQuads.push([ring[i], ring[next], capRing[next], capRing[i]]);
    }
  };
  collectQuads(loops.outer, capOuter);
  for (let i = 0; i < loops.holes.length; i++) {
    collectQuads(loops.holes[i], capHoles[i]);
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

/**
 * Checks whether a face can be moved by pure vertex sliding (no new side faces needed):
 *  - Every bounding edge is shared by at least 2 faces and none are coplanar with `face`
 *  - Every non-face edge touching a vertex of `face` is parallel to `face.normal`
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

  // Case 2: Pure slide of a solid cap face (e.g., top of an existing box)
  if (!createCopy && canPureSlideFace(model, face)) {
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
  const isFreeStanding = model.getFaceBoundingEdgeIds(face).some(
    (eId) => model.getFacesForEdge(eId).length <= 1
  );

  const capOuter = loops.outer.map((p) => add3(p, delta));
  const capHoles = loops.holes.map((h) => h.map((p) => add3(p, delta)));
  const throughTarget = !createCopy && distance < -EPS ? findThroughCutTarget(model, face, capOuter) : null;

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
