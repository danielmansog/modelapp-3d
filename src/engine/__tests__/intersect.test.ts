import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { executePushPull } from '../pushPull';
import { intersectFaces } from '../intersect';
import { moveEntities } from '../transforms';
import { dot3 } from '../math';
import { SelectionState } from '../types';

function addBox(
  model: BRepModel,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): Set<string> {
  const before = new Set(model.faces.keys());
  const bottom = model.addPolygonFace([
    { x: x0, y: y0, z: z0 },
    { x: x1, y: y0, z: z0 },
    { x: x1, y: y1, z: z0 },
    { x: x0, y: y1, z: z0 },
  ]);
  expect(bottom).not.toBeNull();
  executePushPull(model, bottom!.id, z1 - z0);

  const result = new Set<string>();
  for (const id of model.faces.keys()) {
    if (!before.has(id) || id === bottom!.id) result.add(id);
  }
  return result;
}

/**
 * Caja creada como malla directa (sin extracción automática de caras), para poder probar
 * intersecciones entre caras coplanares que no se han dividido al dibujarlas.
 */
function addRawBox(
  model: BRepModel,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): Set<string> {
  const p = (x: number, y: number, z: number) => ({ x, y, z });
  const p000 = p(x0, y0, z0);
  const p100 = p(x1, y0, z0);
  const p110 = p(x1, y1, z0);
  const p010 = p(x0, y1, z0);
  const p001 = p(x0, y0, z1);
  const p101 = p(x1, y0, z1);
  const p111 = p(x1, y1, z1);
  const p011 = p(x0, y1, z1);

  const polygons = [
    [p000, p010, p110, p100],
    [p001, p101, p111, p011],
    [p000, p100, p101, p001],
    [p010, p011, p111, p110],
    [p000, p001, p011, p010],
    [p100, p110, p111, p101],
  ].map((points) => ({ points }));

  const result = model.importRawFaces(polygons, {
    placeOnGround: false,
    softenCoplanar: false,
  });
  return new Set(result.faceIds);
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

function volume(model: BRepModel): number {
  let total = 0;
  for (const face of model.faces.values()) {
    const p = model.vertices.get(face.outerLoop[0])?.p;
    if (!p) continue;
    total += (dot3(p, face.normal) * model.computeFaceArea(face.id)) / 3;
  }
  return total;
}

function facesOnPlane(
  model: BRepModel,
  axis: 'x' | 'y' | 'z',
  value: number,
  normalSign: 1 | -1
): string[] {
  const result: string[] = [];
  for (const face of model.faces.values()) {
    if (face.normal[axis] * normalSign <= 0.99) continue;
    const onPlane = face.outerLoop.every(
      (id) => Math.abs(model.vertices.get(id)!.p[axis] - value) < 1e-6
    );
    if (onPlane) result.push(face.id);
  }
  return result;
}

describe('Intersección de caras', () => {
  it('divide las caras donde se cruzan dos cajas y crea el contorno de entrada', () => {
    const model = new BRepModel();
    addBox(model, 0, 4, 0, 3, 0, 3);
    addBox(model, 3, 5, 1, 2, 0.5, 2);

    const result = intersectFaces(model, { scope: 'model' });

    expect(result.segments).toBeGreaterThanOrEqual(4);
    expect(result.createdEdges).toBeGreaterThanOrEqual(4);
    expect(result.splitFaces).toBeGreaterThan(0);
    expect(volume(model)).toBeCloseTo(39, 6);

    // La cara derecha de la caja grande (x=4) queda partida en anillo + rectángulo interior.
    const rightFaces = facesOnPlane(model, 'x', 4, 1);
    expect(rightFaces.length).toBeGreaterThanOrEqual(2);
    const areas = rightFaces.map((id) => model.computeFaceArea(id)).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(1.5, 6);
    expect(rightFaces.some((id) => model.faces.get(id)!.holes.length === 1)).toBe(true);
  });

  it('imprime una caja apoyada sobre otra aunque las caras sean coplanares', () => {
    const model = new BRepModel();
    addRawBox(model, 0, 4, 0, 4, 0, 2);
    addRawBox(model, 1, 3, 1, 3, 2, 3);
    expect(model.faces.size).toBe(12);

    const result = intersectFaces(model, { scope: 'model' });

    expect(result.createdFaces).toBeGreaterThanOrEqual(1);
    expect(result.splitFaces).toBeGreaterThanOrEqual(1);
    expect(volume(model)).toBeCloseTo(36, 6);

    const topFaces = facesOnPlane(model, 'z', 2, 1);
    expect(topFaces.length).toBe(2);
    const areas = topFaces.map((id) => model.computeFaceArea(id)).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(4, 6);
    expect(areas[1]).toBeCloseTo(12, 6);
    expect(topFaces.some((id) => model.faces.get(id)!.holes.length === 1)).toBe(true);
  });

  it('es idempotente: repetir la intersección no añade geometría', () => {
    const model = new BRepModel();
    addRawBox(model, 0, 4, 0, 4, 0, 2);
    addRawBox(model, 1, 3, 1, 3, 2, 3);

    intersectFaces(model, { scope: 'model' });
    const edges = model.edges.size;
    const faces = model.faces.size;

    const second = intersectFaces(model, { scope: 'model' });

    expect(second.createdEdges).toBe(0);
    expect(second.createdFaces).toBe(0);
    expect(model.edges.size).toBe(edges);
    expect(model.faces.size).toBe(faces);
  });

  it('respeta los objetos: cada grupo recibe sus propias aristas y se mueve por separado', () => {
    const model = new BRepModel();
    const boxA = addBox(model, 0, 4, 0, 3, 0, 3);
    const boxB = addBox(model, 3, 5, 1, 2, 0.5, 2);

    const selA = emptySelection();
    for (const id of boxA) selA.faces.add(id);
    const groupA = model.createGroup(selA, 'Caja A')!;
    const selB = emptySelection();
    for (const id of boxB) selB.faces.add(id);
    const groupB = model.createGroup(selB, 'Caja B')!;

    const selectedFaces = new Set([...boxA, ...boxB]);
    const result = intersectFaces(model, { scope: 'selection', selectedFaces });

    expect(result.createdFaces).toBeGreaterThan(0);
    expect(model.groups.size).toBe(2);
    expect(groupA.faceIds.length).toBeGreaterThan(6);
    expect(groupB.faceIds.length).toBeGreaterThan(6);

    const sharedEdges = groupA.edgeIds.filter((id) => groupB.edgeIds.includes(id));
    expect(sharedEdges).toEqual([]);

    const vertsA = new Set<string>();
    for (const faceId of groupA.faceIds) {
      const face = model.faces.get(faceId)!;
      for (const id of face.outerLoop) vertsA.add(id);
      for (const hole of face.holes) for (const id of hole) vertsA.add(id);
    }
    const vertsB = new Set<string>();
    for (const faceId of groupB.faceIds) {
      const face = model.faces.get(faceId)!;
      for (const id of face.outerLoop) vertsB.add(id);
      for (const hole of face.holes) for (const id of hole) vertsB.add(id);
    }
    expect([...vertsA].filter((id) => vertsB.has(id))).toEqual([]);

    const bboxBefore = model.getGroupBoundingBox(groupB.id)!;
    const moveSel = emptySelection();
    for (const id of groupA.edgeIds) moveSel.edges.add(id);
    for (const id of groupA.faceIds) moveSel.faces.add(id);
    moveEntities(model, moveSel, { x: 0.25, y: 0, z: 0 });
    const bboxAfter = model.getGroupBoundingBox(groupB.id)!;

    expect(bboxAfter.min.x).toBeCloseTo(bboxBefore.min.x, 6);
    expect(bboxAfter.max.x).toBeCloseTo(bboxBefore.max.x, 6);
    expect(bboxAfter.min.z).toBeCloseTo(bboxBefore.min.z, 6);
  });
});
