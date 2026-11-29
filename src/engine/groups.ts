import { BRepModel } from './model';
import { SelectionState } from './types';

/**
 * Utilidades de selección para objetos (grupos). Un objeto agrupa aristas, caras,
 * guías y cotas para que se manipulen como una sola entidad.
 */

export function clearSelection(selection: SelectionState): void {
  selection.edges.clear();
  selection.faces.clear();
  selection.guides.clear();
  selection.dimensions?.clear();
  selection.groups?.clear();
}

export function addGroupToSelection(
  model: BRepModel,
  groupId: string,
  selection: SelectionState
): boolean {
  const group = model.groups.get(groupId);
  if (!group) return false;

  for (const edgeId of group.edgeIds) {
    if (model.edges.has(edgeId)) selection.edges.add(edgeId);
  }
  for (const faceId of group.faceIds) {
    if (model.faces.has(faceId)) selection.faces.add(faceId);
  }
  for (const guideId of group.guideIds) {
    if (model.guides.has(guideId)) selection.guides.add(guideId);
  }
  if (!selection.dimensions) selection.dimensions = new Set();
  for (const dimensionId of group.dimensionIds) {
    if (model.dimensions.has(dimensionId)) selection.dimensions.add(dimensionId);
  }
  if (!selection.groups) selection.groups = new Set();
  selection.groups.add(groupId);
  return true;
}

export function removeGroupFromSelection(
  model: BRepModel,
  groupId: string,
  selection: SelectionState
): boolean {
  const group = model.groups.get(groupId);
  if (!group) return false;

  for (const edgeId of group.edgeIds) selection.edges.delete(edgeId);
  for (const faceId of group.faceIds) selection.faces.delete(faceId);
  for (const guideId of group.guideIds) selection.guides.delete(guideId);
  for (const dimensionId of group.dimensionIds) selection.dimensions?.delete(dimensionId);
  selection.groups?.delete(groupId);
  return true;
}

/**
 * Si la selección toca cualquier entidad de un objeto, la completa con todos sus
 * miembros. Se usa tras el cuadro de selección para no dejar objetos a medias.
 */
export function expandSelectionToGroups(model: BRepModel, selection: SelectionState): void {
  if (model.groups.size === 0) return;
  for (const group of model.groups.values()) {
    const touched =
      group.edgeIds.some((id) => selection.edges.has(id)) ||
      group.faceIds.some((id) => selection.faces.has(id)) ||
      group.guideIds.some((id) => selection.guides.has(id)) ||
      group.dimensionIds.some((id) => selection.dimensions?.has(id));
    if (touched) addGroupToSelection(model, group.id, selection);
  }
}

/**
 * Objetos implicados en la selección. Primero usa `selection.groups`; si no hay
 * (por ejemplo tras una selección programática), los deduce de las entidades.
 */
export function getSelectedGroupIds(model: BRepModel, selection: SelectionState): Set<string> {
  const result = new Set<string>();
  for (const groupId of selection.groups || []) {
    if (model.groups.has(groupId)) result.add(groupId);
  }

  for (const group of model.groups.values()) {
    if (
      group.edgeIds.some((id) => selection.edges.has(id)) ||
      group.faceIds.some((id) => selection.faces.has(id)) ||
      group.guideIds.some((id) => selection.guides.has(id)) ||
      group.dimensionIds.some((id) => selection.dimensions?.has(id))
    ) {
      result.add(group.id);
    }
  }
  return result;
}
