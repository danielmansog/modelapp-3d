import { InferenceResult, ToolId, Vec3 } from '../../engine/types';
import {
  add3,
  closestRayToSegment,
  dist3,
  dot3,
  formatLength,
  parseSingleMeasurement,
  planeFromPointNormal,
  rayPlaneIntersect,
  scale3,
  sub3,
} from '../../engine/math';
import {
  ChamferMode,
  DEFAULT_FILLET_SEGMENTS,
  chamferPreviewSegments,
  executeChamfer,
  getEdgeBevelFrame,
  planChamfer,
} from '../../engine/chamfer';
import { ModelingTool, ToolContext, createEmptyOverlay, pickEdgeNearScreen } from './ToolContext';

const HOVER_COLOR = '#F59E0B';
const PREVIEW_COLOR = '#1A73E8';
const INVALID_COLOR = '#DC2626';

/**
 * Bevels an edge shared by two faces.
 *  - mode 'flat'  → straight chamfer (measure = setback on each face)
 *  - mode 'round' → rounded fillet (measure = radius; "radio;segmentos" sets the arc resolution)
 */
export class ChamferTool implements ModelingTool {
  id: ToolId;
  name: string;
  defaultStatus: string;
  vcbLabel: string;

  private mode: ChamferMode;
  private activeEdgeId: string | null = null;
  private hoveredEdgeId: string | null = null;
  private currentSize = 0;
  private lastSize = 0;
  private segments = DEFAULT_FILLET_SEGMENTS;
  /** When the active edge was picked (a double click's first click picks it). */
  private pickedAt = 0;

  constructor(mode: ChamferMode) {
    this.mode = mode;
    if (mode === 'flat') {
      this.id = 'chamfer';
      this.name = 'Chaflán';
      this.vcbLabel = 'Distancia';
      this.defaultStatus =
        'Haz clic en una arista entre dos caras para achaflanarla. Doble clic: repetir la última distancia.';
    } else {
      this.id = 'fillet';
      this.name = 'Redondear arista';
      this.vcbLabel = 'Radio';
      this.defaultStatus =
        'Haz clic en una arista entre dos caras para redondearla. Escribe "radio;segmentos" para cambiar la suavidad.';
    }
  }

  private pickEdge(ctx: ToolContext, e: PointerEvent, ndcX: number, ndcY: number): string | null {
    const rect = ctx.viewport.container.getBoundingClientRect();
    return pickEdgeNearScreen(ctx, e.clientX - rect.left, e.clientY - rect.top, ndcX, ndcY, 10);
  }

  private edgeSegment(ctx: ToolContext, edgeId: string): [Vec3, Vec3] | null {
    const edge = ctx.model.edges.get(edgeId);
    if (!edge) return null;
    const a = ctx.model.vertices.get(edge.v1)?.p;
    const b = ctx.model.vertices.get(edge.v2)?.p;
    return a && b ? [a, b] : null;
  }

  private showHover(ctx: ToolContext): void {
    const ov = createEmptyOverlay();
    if (this.hoveredEdgeId) {
      const seg = this.edgeSegment(ctx, this.hoveredEdgeId);
      if (seg) {
        const usable = ctx.model.getFacesForEdge(this.hoveredEdgeId).length === 2;
        ov.previewEdges.push({ a: seg[0], b: seg[1], color: usable ? HOVER_COLOR : INVALID_COLOR });
      }
    }
    ctx.setOverlay(ov);
  }

  private showPreview(ctx: ToolContext): void {
    if (!this.activeEdgeId) return;
    const ov = createEmptyOverlay();
    const seg = this.edgeSegment(ctx, this.activeEdgeId);
    const res = planChamfer(ctx.model, this.activeEdgeId, {
      mode: this.mode,
      size: this.currentSize,
      segments: this.segments,
    });
    if (res.ok) {
      for (const [a, b] of chamferPreviewSegments(res.plan)) ov.previewEdges.push({ a, b, color: PREVIEW_COLOR });
      if (seg) ov.previewEdges.push({ a: seg[0], b: seg[1], color: HOVER_COLOR, dashed: true });
      ctx.callbacks.onStatusChange(
        res.plan.adjusted
          ? `${this.describeAdjusted(ctx, res.plan.adjusted)} Clic para confirmar.`
          : this.mode === 'flat'
            ? 'Mueve el cursor o escribe la distancia + Enter. Clic para confirmar.'
            : `Mueve el cursor o escribe el radio (o "radio;segmentos") + Enter. Segmentos: ${this.segments}.`
      );
    } else {
      if (seg) ov.previewEdges.push({ a: seg[0], b: seg[1], color: INVALID_COLOR });
      ctx.callbacks.onStatusChange(res.reason);
    }
    ctx.setOverlay(ov);
  }

  /** Measure from cursor: setback on the face under the cursor (converted to radius for fillets). */
  private measureFromRay(ctx: ToolContext, ndcX: number, ndcY: number): number | null {
    if (!this.activeEdgeId) return null;
    const frame = getEdgeBevelFrame(ctx.model, this.activeEdgeId);
    const seg = this.edgeSegment(ctx, this.activeEdgeId);
    if (!frame || !seg) return null;
    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);

    let best: { setback: number; t: number } | null = null;
    for (const [d, n] of [
      [frame.d1, frame.n1],
      [frame.d2, frame.n2],
    ] as const) {
      const hit = rayPlaneIntersect(ray.origin, ray.dir, planeFromPointNormal(frame.origin, n));
      if (!hit) continue;
      const setback = dot3(sub3(hit.point, frame.origin), d);
      if (setback <= 0) continue;
      const t = dist3(ray.origin, hit.point);
      if (!best || t < best.t) best = { setback, t };
    }

    let setback: number;
    if (best) {
      setback = best.setback;
    } else {
      const far = 1000;
      const c = closestRayToSegment(
        ray.origin,
        ray.dir,
        add3(seg[0], scale3(frame.axis, -far)),
        add3(seg[1], scale3(frame.axis, far))
      );
      setback = c.dist;
    }
    return this.mode === 'flat' ? setback : setback * Math.tan(frame.angle / 2);
  }

  /** Explains that a corner shared with two other bevels forces the same bevel. */
  private describeAdjusted(
    ctx: ToolContext,
    adj: { mode: ChamferMode; size: number; segments: number },
    done = false
  ): string {
    const size = formatLength(adj.size, ctx.getUnits());
    const what = adj.mode === 'round' ? `redondeo de radio ${size} y ${adj.segments} segmentos` : `chaflán de ${size}`;
    return done
      ? `Esquina rematada: se ha usado el mismo ${what} que los otros dos biseles.`
      : `Esta arista cierra una esquina con otros dos biseles: se usará el mismo ${what}.`;
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (e.button !== 0) return;
    if (!this.activeEdgeId) {
      const edgeId = this.pickEdge(ctx, e, ndcX, ndcY);
      if (!edgeId) return;
      if (ctx.model.getFacesForEdge(edgeId).length !== 2) {
        ctx.callbacks.onStatusChange('La arista debe estar entre exactamente dos caras.');
        return;
      }
      this.activeEdgeId = edgeId;
      this.pickedAt = performance.now();
      this.hoveredEdgeId = null;
      this.currentSize = this.measureFromRay(ctx, ndcX, ndcY) ?? 0;
      ctx.callbacks.onVCBChange(this.vcbLabel, '');
      this.showPreview(ctx);
      return;
    }
    this.commit(ctx);
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (!this.activeEdgeId) {
      const edgeId = this.pickEdge(ctx, e, ndcX, ndcY);
      if (edgeId !== this.hoveredEdgeId) {
        this.hoveredEdgeId = edgeId;
        this.showHover(ctx);
      }
      return;
    }
    const size = this.measureFromRay(ctx, ndcX, ndcY);
    if (size === null) return;
    this.currentSize = size;
    ctx.callbacks.onVCBChange(this.vcbLabel, formatLength(size, ctx.getUnits()));
    this.showPreview(ctx);
  }

  onPointerUp(): void {}

  onDoubleClick(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (this.activeEdgeId) {
      // The first click of this double click just picked the edge: repeat the last measure
      // instead of committing whatever the cursor measured in between.
      if (this.lastSize > 1e-6 && performance.now() - this.pickedAt < 600) this.currentSize = this.lastSize;
      this.commit(ctx);
      return;
    }
    if (this.lastSize <= 1e-6) return;
    const edgeId = this.pickEdge(ctx, e, ndcX, ndcY);
    if (!edgeId) return;
    this.activeEdgeId = edgeId;
    this.currentSize = this.lastSize;
    this.commit(ctx);
  }

  private commit(ctx: ToolContext): void {
    if (!this.activeEdgeId) return;
    let message = this.defaultStatus;
    if (this.currentSize > 1e-6) {
      const res = executeChamfer(ctx.model, this.activeEdgeId, {
        mode: this.mode,
        size: this.currentSize,
        segments: this.segments,
      });
      if (res.success) {
        this.lastSize = this.currentSize;
        if (res.adjusted) message = this.describeAdjusted(ctx, res.adjusted, true);
        ctx.selection.edges.delete(this.activeEdgeId);
        ctx.callbacks.onModelMutated(true);
        ctx.refreshModelView();
      } else if (res.reason) {
        message = res.reason;
      }
    }
    this.activeEdgeId = null;
    this.hoveredEdgeId = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(message);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const parts = raw.split(';');
    const sizeRaw = parts[0]?.trim() ?? '';
    const segRaw = parts[1]?.trim() ?? '';

    if (this.mode === 'round' && segRaw) {
      const n = parseInt(segRaw, 10);
      if (Number.isFinite(n) && n >= 2) this.segments = Math.min(64, n);
    }

    if (!sizeRaw) {
      // Only segments were given (e.g. ";12")
      if (this.activeEdgeId) this.showPreview(ctx);
      else ctx.callbacks.onStatusChange(`Segmentos del redondeo: ${this.segments}.`);
      return true;
    }

    const val = parseSingleMeasurement(sizeRaw, ctx.getUnits());
    if (val === null || val <= 0) return false;
    if (!this.activeEdgeId) {
      // Typed before choosing an edge: remember it for the next double-click
      this.lastSize = val;
      ctx.callbacks.onStatusChange(
        `Medida fijada en ${formatLength(val, ctx.getUnits())}. Doble clic en una arista para aplicarla.`
      );
      return true;
    }
    this.currentSize = val;
    this.commit(ctx);
    return true;
  }

  deactivate(ctx: ToolContext): void {
    this.cancel(ctx);
  }

  cancel(ctx: ToolContext): void {
    this.activeEdgeId = null;
    this.hoveredEdgeId = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }
}
