import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { EntityGroup, SelectionState } from '../types';
import {
  executeSolidTools,
  groupSolidVolume,
  isClosedSolid,
  orientSolidGroup,
  SolidOperation,
} from '../solidTools';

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

function run(
  model: BRepModel,
  operation: SolidOperation,
  a: EntityGroup,
  b: EntityGroup
) {
  return executeSolidTools(model, {
    operation,
    groupIds: [a.id, b.id],
    targetGroupId: a.id,
    cutterGroupId: b.id,
  });
}

describe('Herramientas de sólidos', () => {
  // A: cubo 3x3x3 (27 m³). B: caja 2x1x1 (2 m³) que solapa 1 m³ con A.
  function overlapping() {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Caja A', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Caja B', 2, 4, 1, 2, 1, 2);
    return { model, a, b };
  }

  it('une dos objetos en una sola envolvente exterior', () => {
    const { model, a, b } = overlapping();
    const res = executeSolidTools(model, { operation: 'union', groupIds: [a.id, b.id] });

    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    expect(model.groups.has(a.id)).toBe(false);
    expect(model.groups.has(b.id)).toBe(false);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(28, 5);
  });

  it('resta el volumen del cortador y elimina el cortador', () => {
    const { model, a, b } = overlapping();
    const res = run(model, 'subtract', a, b);

    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    expect(model.groups.has(b.id)).toBe(false);
    const result = res.resultGroupIds[0];
    expect(model.groups.get(result)!.name).toBe('Caja A');
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(26, 5);
  });

  it('recorta el objetivo pero conserva el cortador', () => {
    const { model, a, b } = overlapping();
    const res = run(model, 'trim', a, b);

    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(2);
    expect(model.groups.has(b.id)).toBe(true);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(26, 5);
    expect(groupSolidVolume(model, b.id)).toBeCloseTo(2, 5);
  });

  it('conserva sólo el volumen común al intersecar', () => {
    const { model, a, b } = overlapping();
    const res = run(model, 'intersect', a, b);

    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(1, 5);
  });

  it('divide dos objetos en el resto de cada uno y la intersección', () => {
    const { model, a, b } = overlapping();
    const res = run(model, 'split', a, b);

    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(3);
    const volumes = res.resultGroupIds
      .map((id) => Math.abs(groupSolidVolume(model, id)))
      .sort((x, y) => x - y);
    expect(volumes[0]).toBeCloseTo(1, 5);
    expect(volumes[1]).toBeCloseTo(1, 5);
    expect(volumes[2]).toBeCloseTo(26, 5);
    for (const id of res.resultGroupIds) expect(isClosedSolid(model, id)).toBe(true);
  });

  it('resta una caja interior y deja una cavidad cerrada', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Exterior', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Interior', 1, 2, 1, 2, 1, 2);

    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(true);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(26, 5);
  });

  it('resta un cortador que atraviesa el objeto y deja un túnel cerrado', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Muro', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Pasador', 1, 2, -1, 4, 1, 2);

    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(true);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(24, 5);
  });

  it('resta un cortador enrasado con la tapa y deja un bolsillo abierto', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Bloque', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Bolsillo', 1, 2, 1, 2, 2, 3);

    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(26, 5);
  });

  it('recorta con un cortador enrasado y conserva el cortador', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Bloque', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Bolsillo', 1, 2, 1, 2, 0, 1);

    const res = run(model, 'trim', a, b);
    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(2);
    expect(groupSolidVolume(model, res.resultGroupIds[0])).toBeCloseTo(26, 5);
    expect(groupSolidVolume(model, b.id)).toBeCloseTo(1, 6);
  });

  it('divide con un cortador enrasado en el resto y la intersección', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Bloque', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Bolsillo', 1, 2, 1, 2, 2, 3);

    const res = run(model, 'split', a, b);
    expect(res.ok).toBe(true);
    const volumes = res.resultGroupIds
      .map((id) => Math.abs(groupSolidVolume(model, id)))
      .sort((x, y) => x - y);
    expect(volumes).toHaveLength(2);
    expect(volumes[0]).toBeCloseTo(1, 5);
    expect(volumes[1]).toBeCloseTo(26, 5);
    for (const id of res.resultGroupIds) expect(isClosedSolid(model, id)).toBe(true);
  });

  it('une tres objetos en una sola envolvente exterior', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'A', 0, 2, 0, 2, 0, 2);
    const b = addBoxGroup(model, 'B', 1, 3, 0, 2, 0, 2);
    const c = addBoxGroup(model, 'C', 2, 4, 0, 2, 0, 2);

    const res = executeSolidTools(model, {
      operation: 'union',
      groupIds: [a.id, b.id, c.id],
    });
    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(16, 5);
  });

  it('une dos cajas que se tocan por una cara y elimina la interfaz interior', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Abajo', 0, 2, 0, 2, 0, 2);
    const b = addBoxGroup(model, 'Arriba', 0, 2, 0, 2, 2, 4);

    const res = executeSolidTools(model, { operation: 'union', groupIds: [a.id, b.id] });
    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(16, 5);
    // Las caras laterales coplanares se fusionan en una sola pared.
    expect(model.groups.get(result)!.faceIds.length).toBeLessThan(12);
  });

  it('no resta nada si dos cajas sólo se tocan por una cara', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'A', 0, 2, 0, 2, 0, 2);
    const b = addBoxGroup(model, 'B', 2, 4, 0, 2, 0, 2);

    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(false);
    expect(model.groups.size).toBe(2);
    expect(groupSolidVolume(model, a.id)).toBeCloseTo(8, 6);
  });

  it('une una caja pequeña apoyada sobre otra y deja la tapa alrededor', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'Base', 0, 3, 0, 3, 0, 3);
    const b = addBoxGroup(model, 'Torre', 1, 2, 1, 2, 3, 4);

    const res = executeSolidTools(model, { operation: 'union', groupIds: [a.id, b.id] });
    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(28, 5);
  });

  it('une objetos separados en un solo objeto con dos envolventes', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'A', 0, 1, 0, 1, 0, 1);
    const b = addBoxGroup(model, 'B', 2, 3, 0, 1, 0, 1);

    const res = executeSolidTools(model, { operation: 'union', groupIds: [a.id, b.id] });
    expect(res.ok).toBe(true);
    expect(model.groups.size).toBe(1);
    const result = res.resultGroupIds[0];
    expect(isClosedSolid(model, result)).toBe(true);
    expect(groupSolidVolume(model, result)).toBeCloseTo(2, 5);
  });

  it('no modifica nada si los objetos no se solapan', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'A', 0, 1, 0, 1, 0, 1);
    const b = addBoxGroup(model, 'B', 2, 3, 0, 1, 0, 1);

    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(false);
    expect(model.groups.size).toBe(2);
    expect(model.faces.size).toBe(12);
    expect(groupSolidVolume(model, a.id)).toBeCloseTo(1, 6);
  });

  it('acepta un objeto con una cara invertida y lo orienta antes de restar', () => {
    const { model, a, b } = overlapping();
    model.reverseFace(model.groups.get(b.id)!.faceIds[2]);
    expect(isClosedSolid(model, b.id)).toBe(true);

    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(true);
    expect(groupSolidVolume(model, res.resultGroupIds[0])).toBeCloseTo(26, 5);
  });

  it('las paredes del hueco al restar muestran el material frontal', () => {
    const { model, a, b } = overlapping();
    const front = model.faces.get(a.faceIds[0])!.frontMaterial;
    const back = model.faces.get(a.faceIds[0])!.backMaterial;
    const res = run(model, 'subtract', a, b);
    expect(res.ok).toBe(true);
    for (const id of model.groups.get(res.resultGroupIds[0])!.faceIds) {
      const face = model.faces.get(id)!;
      expect(face.frontMaterial).toBe(front);
      expect(face.backMaterial).toBe(back);
    }
  });

  it('orienta un objeto hueco: la cavidad interior mira hacia dentro', () => {
    const model = new BRepModel();
    const outer = addBoxFaces(model, 0, 4, 0, 4, 0, 4);
    const inner = addBoxFaces(model, 1, 3, 1, 3, 1, 3);
    for (const id of inner) model.reverseFace(id);
    const selection = emptySelection();
    for (const id of [...outer, ...inner]) selection.faces.add(id);
    const group = model.createGroup(selection, 'Hueco')!;
    expect(groupSolidVolume(model, group.id)).toBeCloseTo(56, 5);

    // Desordenar la orientación de una cara exterior y otra de la cavidad.
    model.reverseFace(outer[0]);
    model.reverseFace(inner[0]);
    expect(isClosedSolid(model, group.id)).toBe(true);
    expect(orientSolidGroup(model, group.id)).toBe(2);
    expect(groupSolidVolume(model, group.id)).toBeCloseTo(56, 5);
  });

  it('rechaza objetos que no son sólidos cerrados', () => {
    const model = new BRepModel();
    const a = addBoxGroup(model, 'A', 0, 2, 0, 2, 0, 2);
    const b = addBoxGroup(model, 'B', 1, 3, 0, 2, 0, 2);
    // Abrir el objeto B quitando una cara.
    const face = model.groups.get(b.id)!.faceIds[0];
    model.faces.delete(face);
    model.pruneGroups();

    const res = run(model, 'union', a, b);
    expect(res.ok).toBe(false);
    expect(res.error).toContain('sólido cerrado');
  });
});
