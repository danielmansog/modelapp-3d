import { InferenceResult } from '../../engine/types';
import { add3, dot3, scale3, sub3 } from '../../engine/math';
import {
  ModelingTool,
  ToolContext,
  clearSelection,
  pickDimensionNearScreen,
  pickEdgeNearScreen,
  pickFaceAtNDC,
  pickGuideNearScreen,
} from './ToolContext';

function segmentIntersectsBox(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return (
    clip(-dx, x1 - minX) &&
    clip(dx, maxX - x1) &&
    clip(-dy, y1 - minY) &&
    clip(dy, maxY - y1)
  );
}

export class SelectTool implements ModelingTool {
  id = 'select' as const;
  name = 'Seleccionar';
  defaultStatus = 'Haz clic para seleccionar. Doble clic: cara+bordes. Triple clic: todo lo conectado. Arrastra para cuadro de selección.';
  vcbLabel = 'Medidas';

  private dragging = false;
  private startX = 0;
  private startY = 0;

  onPointerDown(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult): void {
    if (e.button !== 0) return;
    const rect = ctx.viewport.container.getBoundingClientRect();
    this.startX = e.clientX - rect.left;
    this.startY = e.clientY - rect.top;
    this.dragging = true;
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult): void {
    if (!this.dragging) return;
    const rect = ctx.viewport.container.getBoundingClientRect();
    const curX = e.clientX - rect.left;
    const curY = e.clientY - rect.top;
    if (Math.hypot(curX - this.startX, curY - this.startY) > 5) {
      ctx.callbacks.onMarqueeChange({
        x1: this.startX,
        y1: this.startY,
        x2: curX,
        y2: curY,
        crossing: curX < this.startX,
      });
    }
  }

  onPointerUp(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (!this.dragging || e.button !== 0) return;
    this.dragging = false;
    ctx.callbacks.onMarqueeChange(null);

    const rect = ctx.viewport.container.getBoundingClientRect();
    const curX = e.clientX - rect.left;
    const curY = e.clientY - rect.top;
    const distPx = Math.hypot(curX - this.startX, curY - this.startY);

    const additive = e.shiftKey || e.ctrlKey;

    if (distPx <= 5) {
      // Single click pick: edge -> guide -> dimension -> face
      if (!additive) clearSelection(ctx.selection);
      const edgeId = pickEdgeNearScreen(ctx, curX, curY, ndcX, ndcY, 9);
      if (edgeId) {
        if (e.shiftKey && ctx.selection.edges.has(edgeId)) {
          ctx.selection.edges.delete(edgeId);
        } else {
          ctx.selection.edges.add(edgeId);
        }
      } else {
        const guideId = pickGuideNearScreen(ctx, curX, curY, ndcX, ndcY, 11);
        if (guideId) {
          if (e.shiftKey && ctx.selection.guides.has(guideId)) {
            ctx.selection.guides.delete(guideId);
          } else {
            ctx.selection.guides.add(guideId);
          }
        } else {
          const dimId = pickDimensionNearScreen(ctx, curX, curY, ndcX, ndcY, 10);
          if (dimId) {
            if (!ctx.selection.dimensions) ctx.selection.dimensions = new Set();
            if (e.shiftKey && ctx.selection.dimensions.has(dimId)) {
              ctx.selection.dimensions.delete(dimId);
            } else {
              ctx.selection.dimensions.add(dimId);
            }
          } else {
            const faceHit = pickFaceAtNDC(ctx, ndcX, ndcY);
            if (faceHit) {
              if (e.shiftKey && ctx.selection.faces.has(faceHit.faceId)) {
                ctx.selection.faces.delete(faceHit.faceId);
              } else {
                ctx.selection.faces.add(faceHit.faceId);
              }
            }
          }
        }
      }
    } else {
      // Box marquee selection
      if (!additive) clearSelection(ctx.selection);
      const minX = Math.min(this.startX, curX);
      const maxX = Math.max(this.startX, curX);
      const minY = Math.min(this.startY, curY);
      const maxY = Math.max(this.startY, curY);
      const crossing = curX < this.startX;

      const cam = ctx.viewport.cameraController;
      const w = ctx.viewport.container.clientWidth;
      const h = ctx.viewport.container.clientHeight;
      const inBox = (sx: number, sy: number) => sx >= minX && sx <= maxX && sy >= minY && sy <= maxY;

      for (const edge of ctx.model.edges.values()) {
        const p1 = ctx.model.vertices.get(edge.v1)?.p;
        const p2 = ctx.model.vertices.get(edge.v2)?.p;
        if (!p1 || !p2) continue;
        const s1 = cam.projectToScreen(p1, w, h);
        const s2 = cam.projectToScreen(p2, w, h);
        if (!s1.visible || !s2.visible) continue;
        const b1 = inBox(s1.x, s1.y);
        const b2 = inBox(s2.x, s2.y);
        if (crossing ? b1 || b2 || segmentIntersectsBox(s1.x, s1.y, s2.x, s2.y, minX, minY, maxX, maxY) : b1 && b2) {
          ctx.selection.edges.add(edge.id);
        }
      }

      for (const face of ctx.model.faces.values()) {
        const pts = face.outerLoop
          .map((id) => ctx.model.vertices.get(id)?.p)
          .filter(Boolean)
          .map((p) => cam.projectToScreen(p!, w, h));
        if (pts.length < 3 || pts.some((s) => !s.visible)) continue;
        const hits = pts.map((s) => inBox(s.x, s.y));
        if (crossing ? hits.some(Boolean) : hits.every(Boolean)) {
          ctx.selection.faces.add(face.id);
        }
      }

      const camTarget = { x: cam.target.x, y: cam.target.y, z: cam.target.z };
      for (const g of ctx.model.guides.values()) {
        if (g.finiteEnd) {
          const s1 = cam.projectToScreen(g.origin, w, h);
          const s2 = cam.projectToScreen(g.finiteEnd, w, h);
          if (!s1.visible || !s2.visible) continue;
          const b1 = inBox(s1.x, s1.y);
          const b2 = inBox(s2.x, s2.y);
          if (crossing ? b1 || b2 || segmentIntersectsBox(s1.x, s1.y, s2.x, s2.y, minX, minY, maxX, maxY) : b1 && b2) {
            ctx.selection.guides.add(g.id);
          }
        } else {
          const tCenter = dot3(sub3(camTarget, g.origin), g.dir);
          const steps = 8;
          const span = 100;
          let hit = false;
          for (let i = 0; i < steps; i++) {
            const ta = tCenter - span + (i * 2 * span) / steps;
            const tb = tCenter - span + ((i + 1) * 2 * span) / steps;
            const sa = cam.projectToScreen(add3(g.origin, scale3(g.dir, ta)), w, h);
            const sb = cam.projectToScreen(add3(g.origin, scale3(g.dir, tb)), w, h);
            if (!sa.visible || !sb.visible) continue;
            if (segmentIntersectsBox(sa.x, sa.y, sb.x, sb.y, minX, minY, maxX, maxY)) {
              hit = true;
              break;
            }
          }
          if (hit) {
            ctx.selection.guides.add(g.id);
          }
        }
      }

      if (!ctx.selection.dimensions) ctx.selection.dimensions = new Set();
      for (const dim of ctx.model.dimensions.values()) {
        const p1o = add3(dim.p1, dim.offset);
        const p2o = add3(dim.p2, dim.offset);
        const s1 = cam.projectToScreen(p1o, w, h);
        const s2 = cam.projectToScreen(p2o, w, h);
        if (!s1.visible || !s2.visible) continue;
        const b1 = inBox(s1.x, s1.y);
        const b2 = inBox(s2.x, s2.y);
        if (crossing ? b1 || b2 || segmentIntersectsBox(s1.x, s1.y, s2.x, s2.y, minX, minY, maxX, maxY) : b1 && b2) {
          ctx.selection.dimensions.add(dim.id);
        }
      }
    }

    ctx.callbacks.onSelectionChanged();
    ctx.refreshSelectionView();
  }

  onDoubleClick(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    const rect = ctx.viewport.container.getBoundingClientRect();
    const curX = e.clientX - rect.left;
    const curY = e.clientY - rect.top;

    if (!e.shiftKey) clearSelection(ctx.selection);
    const faceHit = pickFaceAtNDC(ctx, ndcX, ndcY);
    if (faceHit) {
      ctx.selection.faces.add(faceHit.faceId);
      const face = ctx.model.faces.get(faceHit.faceId);
      if (face) {
        for (const eId of ctx.model.getFaceBoundingEdgeIds(face)) {
          ctx.selection.edges.add(eId);
        }
      }
    } else {
      const edgeId = pickEdgeNearScreen(ctx, curX, curY, ndcX, ndcY, 9);
      if (edgeId) {
        ctx.selection.edges.add(edgeId);
        for (const f of ctx.model.getFacesForEdge(edgeId)) {
          ctx.selection.faces.add(f.id);
        }
      }
    }
    ctx.callbacks.onSelectionChanged();
    ctx.refreshSelectionView();
  }

  onTripleClick(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    const rect = ctx.viewport.container.getBoundingClientRect();
    const curX = e.clientX - rect.left;
    const curY = e.clientY - rect.top;

    const edgeId = pickEdgeNearScreen(ctx, curX, curY, ndcX, ndcY, 9);
    const faceHit = edgeId ? null : pickFaceAtNDC(ctx, ndcX, ndcY);
    if (!edgeId && !faceHit) return;

    const conn = ctx.model.getConnectedGeometry({
      edgeId: edgeId || undefined,
      faceId: faceHit?.faceId,
    });
    if (!e.shiftKey) clearSelection(ctx.selection);
    for (const eid of conn.edges) ctx.selection.edges.add(eid);
    for (const fid of conn.faces) ctx.selection.faces.add(fid);
    ctx.callbacks.onSelectionChanged();
    ctx.refreshSelectionView();
  }

  cancel(ctx: ToolContext): void {
    this.dragging = false;
    ctx.callbacks.onMarqueeChange(null);
  }
}
