import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { triangulateFace } from '../triangulate';
import { cross3, dot3, sub3 } from '../math';
import { Vec3 } from '../types';

function triangleNormals(model: BRepModel, faceId: string): number[] {
  const tri = triangulateFace(model, model.faces.get(faceId)!)!;
  const face = model.faces.get(faceId)!;
  const out: number[] = [];
  for (let i = 0; i < tri.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => tri.positions[tri.indices[i + k]]);
    out.push(dot3(cross3(sub3(b, a), sub3(c, a)), face.normal));
  }
  return out;
}

describe('Triangulación de caras', () => {
  const square = (z: number): Vec3[] => [
    { x: 0, y: 0, z },
    { x: 2, y: 0, z },
    { x: 2, y: 2, z },
    { x: 0, y: 2, z },
  ];

  it('los triángulos son antihorarios respecto a la normal de la cara', () => {
    const model = new BRepModel();
    const face = model.addPolygonFace(square(0))!;
    const values = triangleNormals(model, face.id);
    expect(values.length).toBe(2);
    for (const v of values) expect(v).toBeGreaterThan(0);
  });

  it('también con la cara invertida (normal y bucle al revés)', () => {
    const model = new BRepModel();
    const face = model.addPolygonFace(square(0))!;
    model.reverseFace(face.id);
    for (const v of triangleNormals(model, face.id)) expect(v).toBeGreaterThan(0);
  });
});
