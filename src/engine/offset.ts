import { BRepModel } from './model';
import { Vec3 } from './types';
import {
  offsetPolygon2D,
  planeBasis,
  polygonSignedArea2D,
  projectTo2D,
  unprojectFrom2D,
} from './math';

/**
 * Computes 3D offset loop points for a face.
 * Positive distance offsets inward (creates inset face + frame);
 * Negative distance offsets outward.
 */
export function computeOffsetLoop3D(
  model: BRepModel,
  faceId: string,
  distance: number
): Vec3[] | null {
  if (Math.abs(distance) < 1e-5) return null;
  const face = model.faces.get(faceId);
  if (!face || face.outerLoop.length < 3) return null;

  const pts3D = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (pts3D.length < 3) return null;

  const { origin, u, v } = planeBasis(face.normal);
  const pts2D = pts3D.map((p) => projectTo2D(p, origin, u, v));
  const planeHeight = pts3D[0];

  // Ensure CCW relative to (u, v) for offsetPolygon2D
  const area2D = polygonSignedArea2D(pts2D);
  if (Math.abs(area2D) < 1e-8) return null;

  const offset2D = offsetPolygon2D(pts2D, distance);
  if (offset2D.length < 3) return null;

  // Compute exact 3D points lying on face plane
  const base2DOrigin = {
    x: planeHeight.x - (pts2D[0].x * u.x + pts2D[0].y * v.x),
    y: planeHeight.y - (pts2D[0].x * u.y + pts2D[0].y * v.y),
    z: planeHeight.z - (pts2D[0].x * u.z + pts2D[0].y * v.z),
  };

  return offset2D.map((p2) => unprojectFrom2D(p2, base2DOrigin, u, v));
}

export function executeOffset(
  model: BRepModel,
  faceId: string,
  distance: number
): { success: boolean; createdFaceIds: string[] } {
  const face = model.faces.get(faceId);
  if (!face) return { success: false, createdFaceIds: [] };

  const loop3D = computeOffsetLoop3D(model, faceId, distance);
  if (!loop3D || loop3D.length < 3) return { success: false, createdFaceIds: [] };

  const beforeIds = new Set(model.faces.keys());
  model.addEdgeLoop(loop3D, true, {
    autoFace: true,
    frontMaterial: face.frontMaterial,
    backMaterial: face.backMaterial,
  });

  const createdFaceIds: string[] = [];
  for (const id of model.faces.keys()) {
    if (!beforeIds.has(id)) {
      createdFaceIds.push(id);
    }
  }

  return { success: true, createdFaceIds };
}
