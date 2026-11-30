import earcut from 'earcut';
import { BRepModel } from './model';
import { Face, Vec3 } from './types';
import { planeBasis, projectTo2D } from './math';

export interface TriangulatedFace {
  positions: Vec3[];
  indices: number[];
  normal: Vec3;
}

/**
 * Triangula una cara plana (con huecos) para render, exportación o pruebas de sólidos.
 *
 * Los triángulos salen siempre en sentido antihorario respecto a `face.normal`, sea cual sea el
 * sentido de los bucles: earcut devuelve sus triángulos con una orientación fija (antihoraria) en
 * el plano 2D, y la base (u, v) de `planeBasis` cumple u × v = normal. Si cambia cualquiera de las
 * dos cosas, revisa los consumidores (render, exportadores y `buildSolidTester`).
 */
export function triangulateFace(model: BRepModel, face: Face): TriangulatedFace | null {
  const outerPts = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (outerPts.length < 3) return null;

  const { origin, u, v } = planeBasis(face.normal);
  const flatCoords: number[] = [];
  const positions: Vec3[] = [];
  const holeIndices: number[] = [];

  for (const p of outerPts) {
    const p2 = projectTo2D(p, origin, u, v);
    flatCoords.push(p2.x, p2.y);
    positions.push(p);
  }

  for (const hole of face.holes) {
    const holePts = hole.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
    if (holePts.length < 3) continue;
    holeIndices.push(positions.length);
    for (const p of holePts) {
      const p2 = projectTo2D(p, origin, u, v);
      flatCoords.push(p2.x, p2.y);
      positions.push(p);
    }
  }

  const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  if (indices.length < 3) return null;

  return { positions, indices, normal: face.normal };
}
