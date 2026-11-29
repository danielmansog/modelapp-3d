import { BRepModel } from './model';
import { Vec3 } from './types';

export interface ScreenPoint {
  x: number;
  y: number;
  visible: boolean;
}

/** Projects a world point to screen pixels, writing into `out` (no allocations). */
export type ScreenProjector = (p: Vec3, out: ScreenPoint) => void;

export interface ProjectionSource {
  projectToScreen(worldPt: Vec3, width: number, height: number): ScreenPoint;
  createScreenProjector?(width: number, height: number): ScreenProjector;
}

export function getScreenProjector(cam: ProjectionSource, width: number, height: number): ScreenProjector {
  if (cam.createScreenProjector) return cam.createScreenProjector(width, height);
  return (p, out) => {
    const s = cam.projectToScreen(p, width, height);
    out.x = s.x;
    out.y = s.y;
    out.visible = s.visible;
  };
}

/**
 * Screen-space positions of every vertex, computed once per pointer event so that
 * vertex / edge scans over large meshes can reject far-away entities cheaply.
 */
export class VertexScreenCache {
  private index = new Map<string, number>();
  private xs: Float64Array;
  private ys: Float64Array;
  private vis: Uint8Array;

  constructor(model: BRepModel, project: ScreenProjector) {
    const n = model.vertices.size;
    this.xs = new Float64Array(n);
    this.ys = new Float64Array(n);
    this.vis = new Uint8Array(n);
    const tmp: ScreenPoint = { x: 0, y: 0, visible: false };
    let i = 0;
    for (const v of model.vertices.values()) {
      project(v.p, tmp);
      this.index.set(v.id, i);
      this.xs[i] = tmp.x;
      this.ys[i] = tmp.y;
      this.vis[i] = tmp.visible ? 1 : 0;
      i++;
    }
  }

  /** Pixel distance from the vertex to (sx, sy); Infinity when off-screen/unknown. */
  vertexDist(id: string, sx: number, sy: number): number {
    const i = this.index.get(id);
    if (i === undefined || !this.vis[i]) return Infinity;
    return Math.hypot(this.xs[i] - sx, this.ys[i] - sy);
  }

  /**
   * Conservative test: false only when the projected segment certainly stays
   * farther than `r` pixels from (sx, sy). Segments with an endpoint behind the
   * camera are always kept, since their projection is not a plain segment.
   */
  segmentMayBeNear(v1: string, v2: string, sx: number, sy: number, r: number): boolean {
    const a = this.index.get(v1);
    const b = this.index.get(v2);
    if (a === undefined || b === undefined) return false;
    if (!this.vis[a] || !this.vis[b]) return true;
    const ax = this.xs[a];
    const ay = this.ys[a];
    const bx = this.xs[b];
    const by = this.ys[b];
    if (sx < Math.min(ax, bx) - r || sx > Math.max(ax, bx) + r) return false;
    if (sy < Math.min(ay, by) - r || sy > Math.max(ay, by) + r) return false;
    return true;
  }
}
