import { BRepModel } from './model';
import { SelectionState, Vec3 } from './types';
import { add3, cross3, dot3, normalize3, scale3, sub3 } from './math';
import { transformCurveData, transformCurves } from './curves';

export function collectAffectedVertices(model: BRepModel, selection: SelectionState): Set<string> {
  const vertIds = new Set<string>();
  for (const eId of selection.edges) {
    const e = model.edges.get(eId);
    if (e) {
      vertIds.add(e.v1);
      vertIds.add(e.v2);
    }
  }
  for (const fId of selection.faces) {
    const f = model.faces.get(fId);
    if (f) {
      for (const vid of f.outerLoop) vertIds.add(vid);
      for (const h of f.holes) {
        for (const vid of h) vertIds.add(vid);
      }
    }
  }
  return vertIds;
}

function duplicateSelectionGeometry(
  model: BRepModel,
  selection: SelectionState,
  transformPoint: (p: Vec3) => Vec3
): void {
  const edgesToCopy = new Set<string>(selection.edges);
  for (const fId of selection.faces) {
    const f = model.faces.get(fId);
    if (f) {
      for (const eId of model.getFaceBoundingEdgeIds(f)) {
        edgesToCopy.add(eId);
      }
    }
  }

  const touchedEdgeIds: string[] = [];
  // Curvas copiadas: la copia lleva su propia curva transformada.
  const curveCopies = new Map<string, string | null>();
  const copiedCurveId = (curveId: string): string | null => {
    if (!curveCopies.has(curveId)) {
      const orig = model.curves.get(curveId);
      const data = orig ? transformCurveData(orig, transformPoint) : null;
      curveCopies.set(curveId, orig && data ? model.addCurve({ ...orig, ...data }).id : null);
    }
    return curveCopies.get(curveId)!;
  };
  for (const eId of edgesToCopy) {
    const e = model.edges.get(eId);
    if (!e) continue;
    const p1 = model.vertices.get(e.v1)?.p;
    const p2 = model.vertices.get(e.v2)?.p;
    if (!p1 || !p2) continue;
    const created = model.addEdge(transformPoint(p1), transformPoint(p2), {
      autoFace: false,
      soft: e.soft,
      smooth: e.smooth,
    });
    if (e.curveId && created.length === 1 && created[0].id !== e.id) {
      const cid = copiedCurveId(e.curveId);
      if (cid) created[0].curveId = cid;
    }
    for (const ce of created) touchedEdgeIds.push(ce.id);
  }

  if (touchedEdgeIds.length > 0) {
    model.updateFacesForEdges(touchedEdgeIds);
  }
}

function duplicateGroupWithTransform(
  model: BRepModel,
  groupId: string,
  transformPoint: (p: Vec3) => Vec3
): void {
  const orig = model.groups.get(groupId);
  if (!orig) return;

  const polygons: { points: Vec3[]; holes?: Vec3[][]; frontMaterial?: string; backMaterial?: string }[] = [];
  const faceEdgeKeys = new Set<string>();
  const ek = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

  for (const fId of orig.faceIds) {
    const f = model.faces.get(fId);
    if (!f) continue;
    const pts = f.outerLoop
      .map((vid) => model.vertices.get(vid)?.p)
      .filter(Boolean)
      .map((p) => transformPoint(p!));
    if (pts.length < 3) continue;
    const holes = f.holes
      .map((h) =>
        h
          .map((vid) => model.vertices.get(vid)?.p)
          .filter(Boolean)
          .map((p) => transformPoint(p!))
      )
      .filter((h) => h.length >= 3);
    polygons.push({
      points: pts,
      holes,
      frontMaterial: f.frontMaterial,
      backMaterial: f.backMaterial,
    });
    for (let i = 0; i < f.outerLoop.length; i++) {
      faceEdgeKeys.add(ek(f.outerLoop[i], f.outerLoop[(i + 1) % f.outerLoop.length]));
    }
  }

  const res = model.importRawFaces(polygons, { placeOnGround: false, softenCoplanar: false });
  const newEdgeSet = new Set(res.edgeIds);
  const newFaceSet = new Set(res.faceIds);

  // Also duplicate any loose edges in the group that aren't part of faces
  for (const eId of orig.edgeIds) {
    const e = model.edges.get(eId);
    if (!e || faceEdgeKeys.has(ek(e.v1, e.v2))) continue;
    const p1 = model.vertices.get(e.v1)?.p;
    const p2 = model.vertices.get(e.v2)?.p;
    if (!p1 || !p2) continue;
    const v1 = model.getOrCreateVertex(transformPoint(p1), 1e-5, '__dup__');
    const v2 = model.getOrCreateVertex(transformPoint(p2), 1e-5, '__dup__');
    const created = model.addEdge(v1.p, v2.p, { autoFace: false, soft: e.soft, smooth: e.smooth });
    for (const ce of created) newEdgeSet.add(ce.id);
  }

  const newGuideIds: string[] = [];
  for (const gId of orig.guideIds) {
    const g = model.guides.get(gId);
    if (!g) continue;
    const newO = transformPoint(g.origin);
    const newDirEnd = transformPoint(add3(g.origin, g.dir));
    const newEnd = g.finiteEnd ? transformPoint(g.finiteEnd) : undefined;
    const ng = model.addGuide(newO, sub3(newDirEnd, newO), newEnd);
    newGuideIds.push(ng.id);
  }

  model.createGroup(
    {
      edges: newEdgeSet,
      faces: newFaceSet,
      guides: new Set(newGuideIds),
      dimensions: new Set(),
    },
    `${orig.name} (copia)`
  );
}

export function moveEntities(
  model: BRepModel,
  selection: SelectionState,
  delta: Vec3,
  copy = false
): void {
  if (copy) {
    if (selection.groups && selection.groups.size > 0) {
      const coveredEdges = new Set<string>();
      const coveredFaces = new Set<string>();
      for (const gId of selection.groups) {
        const grp = model.groups.get(gId);
        if (grp) {
          for (const eid of grp.edgeIds) coveredEdges.add(eid);
          for (const fid of grp.faceIds) coveredFaces.add(fid);
          duplicateGroupWithTransform(model, gId, (p) => add3(p, delta));
        }
      }
      const looseSel: SelectionState = {
        edges: new Set(Array.from(selection.edges).filter((id) => !coveredEdges.has(id))),
        faces: new Set(Array.from(selection.faces).filter((id) => !coveredFaces.has(id))),
        guides: new Set(),
      };
      if (looseSel.edges.size > 0 || looseSel.faces.size > 0) {
        duplicateSelectionGeometry(model, looseSel, (p) => add3(p, delta));
      }
      model.weldAndCleanup();
      return;
    }
    duplicateSelectionGeometry(model, selection, (p) => add3(p, delta));
    model.weldAndCleanup();
    return;
  }

  const vertIds = collectAffectedVertices(model, selection);
  transformCurves(model, vertIds, (p) => add3(p, delta));
  for (const vid of vertIds) {
    const v = model.vertices.get(vid);
    if (v) {
      v.p = add3(v.p, delta);
    }
  }
  model.weldAndCleanup();
}

export function rotatePointAroundAxis(
  p: Vec3,
  origin: Vec3,
  axis: Vec3,
  angleRad: number
): Vec3 {
  const k = normalize3(axis);
  const rel = sub3(p, origin);
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  // Rodrigues' rotation formula
  const term1 = scale3(rel, cos);
  const term2 = scale3(cross3(k, rel), sin);
  const term3 = scale3(k, dot3(k, rel) * (1 - cos));
  return add3(origin, add3(term1, add3(term2, term3)));
}

export function rotateEntities(
  model: BRepModel,
  selection: SelectionState,
  origin: Vec3,
  axis: Vec3,
  angleRad: number,
  copy = false
): void {
  if (Math.abs(angleRad) < 1e-7) return;

  if (copy) {
    if (selection.groups && selection.groups.size > 0) {
      const coveredEdges = new Set<string>();
      const coveredFaces = new Set<string>();
      for (const gId of selection.groups) {
        const grp = model.groups.get(gId);
        if (grp) {
          for (const eid of grp.edgeIds) coveredEdges.add(eid);
          for (const fid of grp.faceIds) coveredFaces.add(fid);
          duplicateGroupWithTransform(model, gId, (p) =>
            rotatePointAroundAxis(p, origin, axis, angleRad)
          );
        }
      }
      const looseSel: SelectionState = {
        edges: new Set(Array.from(selection.edges).filter((id) => !coveredEdges.has(id))),
        faces: new Set(Array.from(selection.faces).filter((id) => !coveredFaces.has(id))),
        guides: new Set(),
      };
      if (looseSel.edges.size > 0 || looseSel.faces.size > 0) {
        duplicateSelectionGeometry(model, looseSel, (p) =>
          rotatePointAroundAxis(p, origin, axis, angleRad)
        );
      }
      model.weldAndCleanup();
      return;
    }
    duplicateSelectionGeometry(model, selection, (p) =>
      rotatePointAroundAxis(p, origin, axis, angleRad)
    );
    model.weldAndCleanup();
    return;
  }

  const vertIds = collectAffectedVertices(model, selection);
  transformCurves(model, vertIds, (p) => rotatePointAroundAxis(p, origin, axis, angleRad));
  for (const vid of vertIds) {
    const v = model.vertices.get(vid);
    if (v) {
      v.p = rotatePointAroundAxis(v.p, origin, axis, angleRad);
    }
  }
  model.weldAndCleanup();
}

export function scaleEntities(
  model: BRepModel,
  selection: SelectionState,
  pivot: Vec3,
  factors: Vec3
): void {
  const vertIds = collectAffectedVertices(model, selection);
  transformCurves(model, vertIds, (p) => ({
    x: pivot.x + (p.x - pivot.x) * factors.x,
    y: pivot.y + (p.y - pivot.y) * factors.y,
    z: pivot.z + (p.z - pivot.z) * factors.z,
  }));
  for (const vid of vertIds) {
    const v = model.vertices.get(vid);
    if (v) {
      const rel = sub3(v.p, pivot);
      v.p = {
        x: pivot.x + rel.x * factors.x,
        y: pivot.y + rel.y * factors.y,
        z: pivot.z + rel.z * factors.z,
      };
    }
  }
  model.weldAndCleanup();
}

export function deleteSelection(model: BRepModel, selection: SelectionState): void {
  const facesToDelete = new Set(selection.faces);
  const edgesToDelete = new Set(selection.edges);
  const guidesToDelete = new Set(selection.guides);
  const dimsToDelete = new Set(selection.dimensions || []);

  for (const gId of selection.groups || []) {
    const grp = model.groups.get(gId);
    if (!grp) continue;
    for (const fid of grp.faceIds) facesToDelete.add(fid);
    for (const eid of grp.edgeIds) edgesToDelete.add(eid);
    for (const gid of grp.guideIds) guidesToDelete.add(gid);
    for (const did of grp.dimensionIds) dimsToDelete.add(did);
    model.groups.delete(gId);
  }

  for (const fId of facesToDelete) {
    model.deleteFace(fId);
  }
  for (const eId of edgesToDelete) {
    model.deleteEdge(eId);
  }
  for (const gId of guidesToDelete) {
    model.guides.delete(gId);
  }
  for (const dId of dimsToDelete) {
    model.dimensions.delete(dId);
  }
  model.cleanupUnusedVertices();
  model.pruneGroups();
}
