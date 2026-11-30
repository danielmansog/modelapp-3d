import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { EntityGroup, SelectionState, Vec3 } from '../types';
import { executeSolidTools, groupSolidVolume, isClosedSolid } from '../solidTools';
import { cutGroupByPlane } from '../planeCut';

function emptySelection(): SelectionState {
  return {
    edges: new Set(),
    faces: new Set(),
    guides: new Set(),
    dimensions: new Set(),
    groups: new Set(),
  };
}

function addBoxFaces(
  model: BRepModel,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): string[] {
  const p = (x: number, y: number, z: number) => ({ x, y, z });
  const p000 = p(x0, y0, z0);
  const p100 = p(x1, y0, z0);
  const p110 = p(x1, y1, z0);
  const p010 = p(x0, y1, z0);
  const p001 = p(x0, y0, z1);
  const p101 = p(x1, y0, z1);
  const p111 = p(x1, y1, z1);
  const p011 = p(x0, y1, z1);

  return model.importRawFaces(
    [
      [p000, p010, p110, p100],
      [p001, p101, p111, p011],
      [p000, p100, p101, p001],
      [p010, p011, p111, p110],
      [p000, p001, p011, p010],
      [p100, p110, p111, p101],
    ].map((points) => ({ points })),
    { placeOnGround: false, softenCoplanar: false }
  ).faceIds;
}

function addBoxGroup(
  model: BRepModel,
  name: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): EntityGroup {
  const faces = addBoxFaces(model, x0, x1, y0, y1, z0, z1);
  const selection = emptySelection();
  for (const id of faces) selection.faces.add(id);
  const group = model.createGroup(selection, name);
  expect(group).not.toBeNull();
  return group!;
}

function makeHoleBox(model: BRepModel): EntityGroup {
  const box = addBoxGroup(model, 'Caja con agujero', 0, 4, 0, 4, 0, 4);
  const cutter = addBoxGroup(model, 'Taladro', 1, 3, 1, 3, -1, 5);
  const res = executeSolidTools(model, {
    operation: 'subtract',
    groupIds: [box.id, cutter.id],
    targetGroupId: box.id,
    cutterGroupId: cutter.id,
  });
  expect(res.ok).toBe(true);
  const result = res.resultGroupIds[0];
  model.groups.get(result)!.name = 'Caja con agujero';
  return model.groups.get(result)!;
}

function groupVertices(model: BRepModel, groupId: string): Vec3[] {
  const group = model.groups.get(groupId);
  if (!group) return [];
  const ids = new Set<string>();
  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    for (const loop of [face.outerLoop, ...face.holes]) {
      for (const vid of loop) ids.add(vid);
    }
  }
  return Array.from(ids)
    .map((id) => model.vertices.get(id)?.p)
    .filter((p): p is Vec3 => Boolean(p));
}

function planeConstant(model: BRepModel, faceId: string, normal: Vec3): number {
  const face = model.faces.get(faceId);
  const p = face ? model.vertices.get(face.outerLoop[0])?.p : null;
  if (!p) return 0;
  return normal.x * p.x + normal.y * p.y + normal.z * p.z;
}

describe('Cortar por plano', () => {
  it('corta un cubo en dos sólidos cerrados con las caras del corte enfrentadas', () => {
    const model = new BRepModel();
    const box = addBoxGroup(model, 'Cubo', 0, 2, 0, 2, 0, 2);
    const originalVolume = groupSolidVolume(model, box.id);
    expect(originalVolume).toBeCloseTo(8, 6);

    const normal = { x: 1, y: 0, z: 0 };
    const res = cutGroupByPlane(model, box.id, { normal, d: -1 }, 0.01);
    expect(res.ok).toBe(true);
    expect(res.groupIds).toHaveLength(2);
    expect(model.groups.has(box.id)).toBe(false);

    const [left, right] = res.groupIds;
    expect(isClosedSolid(model, left)).toBe(true);
    expect(isClosedSolid(model, right)).toBe(true);
    expect(groupSolidVolume(model, left)).toBeCloseTo(4, 5);
    expect(groupSolidVolume(model, right)).toBeCloseTo(4, 5);
    expect(groupSolidVolume(model, left) + groupSolidVolume(model, right)).toBeCloseTo(
      originalVolume,
      5
    );
    expect(model.groups.get(left)!.name).toBe('Pieza (1)');
    expect(model.groups.get(right)!.name).toBe('Pieza (2)');

    // La mitad positiva se ha separado 10 mm.
    const rightVerts = groupVertices(model, right);
    const minX = Math.min(...rightVerts.map((p) => p.x));
    const maxX = Math.max(...rightVerts.map((p) => p.x));
    expect(minX).toBeCloseTo(1.01, 5);
    expect(maxX).toBeCloseTo(2.01, 5);

    // Cara del corte de cada mitad: normales opuestas y planos separados la holgura.
    const leftCuts = Array.from(model.groups.get(left)!.faceIds).filter((id) => {
      const f = model.faces.get(id)!;
      return f.normal.x > 0.999;
    });
    const rightCuts = Array.from(model.groups.get(right)!.faceIds).filter((id) => {
      const f = model.faces.get(id)!;
      return f.normal.x < -0.999;
    });
    expect(leftCuts.length).toBeGreaterThan(0);
    expect(rightCuts.length).toBeGreaterThan(0);
    expect(planeConstant(model, leftCuts[0], normal)).toBeCloseTo(1, 5);
    expect(planeConstant(model, rightCuts[0], normal)).toBeCloseTo(1.01, 5);
  });

  it('corta una pieza con un agujero pasante', () => {
    const model = new BRepModel();
    const piece = makeHoleBox(model);
    expect(isClosedSolid(model, piece.id)).toBe(true);
    expect(groupSolidVolume(model, piece.id)).toBeCloseTo(48, 4);

    const res = cutGroupByPlane(model, piece.id, { normal: { x: 0, y: 0, z: 1 }, d: -2 }, 0.01);
    expect(res.ok).toBe(true);
    const [lower, upper] = res.groupIds;
    expect(isClosedSolid(model, lower)).toBe(true);
    expect(isClosedSolid(model, upper)).toBe(true);
    expect(groupSolidVolume(model, lower)).toBeCloseTo(24, 4);
    expect(groupSolidVolume(model, upper)).toBeCloseTo(24, 4);
  });

  it('rechaza un plano que no atraviesa la pieza', () => {
    const model = new BRepModel();
    const box = addBoxGroup(model, 'Caja', 0, 2, 0, 2, 0, 2);
    const res = cutGroupByPlane(model, box.id, { normal: { x: 1, y: 0, z: 0 }, d: -3 }, 0.01);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no atraviesa la pieza/i);
    expect(model.groups.has(box.id)).toBe(true);
    expect(groupSolidVolume(model, box.id)).toBeCloseTo(8, 6);
  });

  it('aplica la separación pedida y admite separación cero', () => {
    const model = new BRepModel();
    const box = addBoxGroup(model, 'Caja', 0, 2, 0, 2, 0, 2);
    const res = cutGroupByPlane(model, box.id, { normal: { x: 0, y: 0, z: 1 }, d: -0.5 }, 0);
    expect(res.ok).toBe(true);
    const [bottom, top] = res.groupIds;
    const bottomMax = Math.max(...groupVertices(model, bottom).map((p) => p.z));
    const topMin = Math.min(...groupVertices(model, top).map((p) => p.z));
    expect(bottomMax).toBeCloseTo(0.5, 5);
    expect(topMin).toBeCloseTo(0.5, 5);

    const model2 = new BRepModel();
    const box2 = addBoxGroup(model2, 'Caja 2', 0, 2, 0, 2, 0, 2);
    const res2 = cutGroupByPlane(model2, box2.id, { normal: { x: 0, y: 0, z: 1 }, d: -0.5 }, 0.02);
    expect(res2.ok).toBe(true);
    const topMin2 = Math.min(...groupVertices(model2, res2.groupIds[1]).map((p) => p.z));
    expect(topMin2).toBeCloseTo(0.52, 5);
  });

  it('rechaza objetos que no son sólidos cerrados y no modifica el modelo', () => {
    const model = new BRepModel();
    const faces = addBoxFaces(model, 0, 2, 0, 2, 0, 2);
    const selection = emptySelection();
    // Solo la tapa: no es un sólido cerrado.
    selection.faces.add(faces[1]);
    const open = model.createGroup(selection, 'Cara suelta')!;
    const before = model.faces.size;
    const res = cutGroupByPlane(model, open.id, { normal: { x: 1, y: 0, z: 0 }, d: -1 }, 0.01);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/sólido cerrado/i);
    expect(model.faces.size).toBe(before);
  });
});
