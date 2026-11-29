import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import {
  addGroupToSelection,
  clearSelection,
  expandSelectionToGroups,
  getSelectedGroupIds,
  removeGroupFromSelection,
} from '../groups';
import { importObjectIntoModel } from '../importers';
import { SelectionState } from '../types';

function makeRect(model: BRepModel, x1: number, y1: number, x2: number, y2: number, z = 0) {
  return model.addPolygonFace([
    { x: x1, y: y1, z },
    { x: x2, y: y1, z },
    { x: x2, y: y2, z },
    { x: x1, y: y2, z },
  ]);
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

describe('Objetos (grupos)', () => {
  it('crea un objeto con varias caras y lo explota dejando la geometría intacta', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 2, 2);
    makeRect(model, 2, 0, 4, 2);
    expect(model.faces.size).toBe(2);
    expect(model.edges.size).toBe(7);

    const selection = emptySelection();
    for (const face of model.faces.values()) selection.faces.add(face.id);

    const group = model.createGroup(selection, 'Mesa');
    expect(group).not.toBeNull();
    expect(group!.name).toBe('Mesa');
    expect(group!.faceIds.length).toBe(2);
    expect(group!.edgeIds.length).toBe(7);
    expect(model.groups.size).toBe(1);

    const res = model.explodeGroup(group!.id);
    expect(res).not.toBeNull();
    expect(res!.faceIds.length).toBe(2);
    expect(res!.edgeIds.length).toBe(7);
    expect(model.groups.size).toBe(0);
    expect(model.faces.size).toBe(2);
    expect(model.edges.size).toBe(7);
  });

  it('aísla los vértices compartidos con geometría externa y los vuelve a soldar al explotar', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 2, 2);
    const target = makeRect(model, 2, 0, 4, 2);
    expect(target).not.toBeNull();

    const selection = emptySelection();
    selection.faces.add(target!.id);

    const group = model.createGroup(selection, 'Objeto compartido');
    expect(group).not.toBeNull();
    expect(group!.faceIds).toEqual([target!.id]);
    expect(group!.edgeIds.length).toBe(4);
    // La cara agrupada usa sus propios vértices en la arista compartida.
    expect(model.vertices.size).toBe(8);
    expect(model.edges.size).toBe(8);

    const res = model.explodeGroup(group!.id);
    expect(res).not.toBeNull();
    expect(model.groups.size).toBe(0);
    expect(model.vertices.size).toBe(6);
    expect(model.edges.size).toBe(7);
  });

  it('selecciona el objeto completo al tocar una de sus entidades', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 2, 2);
    const target = makeRect(model, 2, 0, 4, 2);
    const selection = emptySelection();
    selection.faces.add(target!.id);
    const group = model.createGroup(selection, 'Objeto');
    expect(group).not.toBeNull();

    const clickSelection = emptySelection();
    clickSelection.faces.add(target!.id);

    // Sin selection.groups, el objeto se deduce de la entidad pulsada.
    const detected = getSelectedGroupIds(model, clickSelection);
    expect(detected.has(group!.id)).toBe(true);

    // El cuadro de selección completa todos los miembros del objeto.
    expandSelectionToGroups(model, clickSelection);
    expect(clickSelection.groups?.has(group!.id)).toBe(true);
    expect(clickSelection.faces.size).toBe(1);
    expect(clickSelection.edges.size).toBe(4);

    removeGroupFromSelection(model, group!.id, clickSelection);
    expect(clickSelection.edges.size).toBe(0);
    expect(clickSelection.faces.size).toBe(0);
    expect(clickSelection.groups?.has(group!.id)).toBe(false);

    addGroupToSelection(model, group!.id, clickSelection);
    expect(clickSelection.groups?.has(group!.id)).toBe(true);
    clearSelection(clickSelection);
    expect(clickSelection.edges.size).toBe(0);
    expect(clickSelection.groups?.size).toBe(0);
  });

  it('importa siempre la geometría como un objeto con el nombre del archivo', async () => {
    const objContent = `
v 0 0 0
v 2 0 0
v 2 2 0
v 0 2 0
f 1 2 3 4
`;
    const model = new BRepModel();
    makeRect(model, 10, 10, 12, 12);

    const res = await importObjectIntoModel(model, {
      name: 'tablero.obj',
      extension: 'obj',
      content: objContent,
    });

    expect(res.groupId).not.toBeNull();
    expect(model.groups.size).toBe(1);
    const group = model.groups.get(res.groupId!)!;
    expect(group.name).toBe('tablero');
    expect(group.faceIds.length).toBe(res.faceIds.length);
    expect(res.faceIds.length).toBe(1);

    const selection = emptySelection();
    addGroupToSelection(model, group.id, selection);
    for (const faceId of res.faceIds) expect(selection.faces.has(faceId)).toBe(true);
  });
});
