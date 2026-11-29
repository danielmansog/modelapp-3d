import { BRepModel } from '../engine/model';

/**
 * Cheap hash of everything the static scene geometry depends on (vertex
 * positions, face loops/materials/normals, edges and their soft flag).
 * Material ids are hashed only when they change between consecutive faces.
 * Callers that know only the selection/hover changed should skip this
 * entirely (see ViewportManager.rebuildModel's `geometryUnchanged`).
 * Face ids are intentionally not part of the key — rendering does not depend
 * on them, and per-face caches fall back to re-triangulating unknown ids.
 */
export function computeSceneFingerprint(model: BRepModel): string {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x27d4eb2f | 0;
  const n = (k: number) => {
    h1 = Math.imul(h1 ^ k, 16777619);
    h2 = (Math.imul(h2 ^ k, 0x5bd1e995) + 0x6b43a9b5) | 0;
  };
  const f = (x: number) => n(Math.round(x * 1e5) | 0);
  const strHash = (str: string) => {
    let h = 0x811c9dc5 | 0;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h;
  };

  const sh = (str: string) => {
    for (let k = 0; k < str.length; k++) n(str.charCodeAt(k));
    n(-7);
  };

  for (const v of model.vertices.values()) {
    f(v.p.x);
    f(v.p.y);
    f(v.p.z);
  }

  let lastFront = '';
  let lastFrontH = 0;
  let lastBack = '';
  let lastBackH = 0;
  for (const face of model.faces.values()) {
    n(face.outerLoop.length);
    for (const id of face.outerLoop) sh(id);
    for (const h of face.holes) {
      n(-h.length - 1);
      for (const id of h) sh(id);
    }
    if (face.frontMaterial !== lastFront) {
      lastFront = face.frontMaterial;
      lastFrontH = strHash(lastFront);
    }
    if (face.backMaterial !== lastBack) {
      lastBack = face.backMaterial;
      lastBackH = strHash(lastBack);
    }
    n(lastFrontH);
    n(lastBackH);
    f(face.normal.x);
    f(face.normal.y);
    f(face.normal.z);
  }
  for (const e of model.edges.values()) {
    sh(e.v1);
    sh(e.v2);
    n((e.soft ? 1 : 0) + (e.smooth ? 2 : 0));
  }
  const mats = model.customMaterials.size > 0 ? strHash(JSON.stringify(Array.from(model.customMaterials.values()))) : 0;
  return `${model.vertices.size}/${model.faces.size}/${model.edges.size}|${h1}|${h2}|${mats}`;
}
