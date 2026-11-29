import { Face, Vec3 } from './types';
import { BRepModel } from './model';
import { add3, dot3, len3, normalize3, scale3 } from './math';

const key = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * Per-vertex shading normals for faces that touch at least one `smooth` edge.
 * Each vertex normal averages the face's own normal with the faces across the
 * soft/smooth edges incident to that vertex (one-ring), so rounded bevels shade
 * as a continuous curve while flat faces stay flat.
 *
 * Returns faceId → normals in triangulation order (outer loop, then each hole).
 */
export function computeSmoothVertexNormals(model: BRepModel): Map<string, Vec3[]> {
  const out = new Map<string, Vec3[]>();
  let anySmooth = false;
  const edgeByKey = new Map<string, { soft?: boolean; smooth?: boolean }>();
  for (const e of model.edges.values()) {
    edgeByKey.set(key(e.v1, e.v2), e);
    if (e.smooth) anySmooth = true;
  }
  if (!anySmooth) return out;

  const facesByEdge = new Map<string, Face[]>();
  for (const f of model.faces.values()) {
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const k = key(loop[i], loop[(i + 1) % loop.length]);
        let arr = facesByEdge.get(k);
        if (!arr) {
          arr = [];
          facesByEdge.set(k, arr);
        }
        arr.push(f);
      }
    }
  }

  for (const f of model.faces.values()) {
    const loops = [f.outerLoop, ...f.holes.filter((h) => h.length >= 3)];
    const touchesSmooth = loops.some((loop) =>
      loop.some((v, i) => edgeByKey.get(key(v, loop[(i + 1) % loop.length]))?.smooth)
    );
    if (!touchesSmooth) continue;

    const own = normalize3(f.normal);
    const normals: Vec3[] = [];
    for (const loop of loops) {
      const len = loop.length;
      for (let i = 0; i < len; i++) {
        const v = loop[i];
        let sum = own;
        for (const other of [loop[(i - 1 + len) % len], loop[(i + 1) % len]]) {
          const k = key(v, other);
          const e = edgeByKey.get(k);
          if (!e || !(e.soft || e.smooth)) continue;
          for (const g of facesByEdge.get(k) || []) {
            if (g.id === f.id) continue;
            const gn = normalize3(g.normal);
            sum = add3(sum, dot3(gn, own) >= 0 ? gn : scale3(gn, -1));
          }
        }
        normals.push(len3(sum) > 1e-9 ? normalize3(sum) : own);
      }
    }
    out.set(f.id, normals);
  }
  return out;
}
