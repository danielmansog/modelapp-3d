import { InferenceResult, Plane, Vec3 } from '../../engine/types';
import {
  add3,
  cross3,
  dist3,
  dot3,
  formatLength,
  len3,
  normalize3,
  parseSingleMeasurement,
  scale3,
  sub3,
} from '../../engine/math';
import { rotatePointAroundAxis } from '../../engine/transforms';
import {
  ModelingTool,
  ToolContext,
  createEmptyOverlay,
  pickOrbitFocusPoint,
  resolveRotationAxis,
} from './ToolContext';

export class TapeTool implements ModelingTool {
  id = 'tape' as const;
  name = 'Medir';
  defaultStatus =
    'Haz clic en una arista, eje o línea guía para trazar una guía paralela infinita, o en dos puntos para medir. Escribe distancia + Enter.';
  vcbLabel = 'Distancia';

  private startPt: Vec3 | null = null;
  private lastPt: Vec3 | null = null;
  private parallelDir: Vec3 | null = null;
  private constraintPlane: Plane | null = null;
  private lastPerpVec: Vec3 | null = null;
  private startScreenPos: { x: number; y: number } | null = null;

  getAnchor(): Vec3 | null {
    return this.startPt;
  }

  getConstraintPlane(): Plane | null {
    return this.constraintPlane;
  }

  private resolveParallelColor(inf: InferenceResult, perpVec: Vec3): string {
    if (inf.type.startsWith('axis_') || inf.type === 'perpendicular' || inf.type === 'parallel') {
      return inf.color;
    }
    const dir = normalize3(perpVec);
    if (len3(dir) > 0.5) {
      if (Math.abs(dir.x) > 0.999) return '#DC2626';
      if (Math.abs(dir.y) > 0.999) return '#16A34A';
      if (Math.abs(dir.z) > 0.999) return '#2563EB';
    }
    return '#334155';
  }

  private commitParallel(ctx: ToolContext, perpVec: Vec3): void {
    if (!this.startPt || !this.parallelDir) return;
    const d = len3(perpVec);
    if (d > 1e-4) {
      const guideOrigin = add3(this.startPt, perpVec);
      ctx.model.addGuide(guideOrigin, this.parallelDir);
      ctx.callbacks.onModelMutated(true);
      ctx.refreshModelView();
      ctx.callbacks.onStatusChange(
        `Guía paralela creada a ${formatLength(d, ctx.getUnits())}`
      );
    }
    this.reset(ctx);
  }

  private reset(ctx: ToolContext): void {
    this.startPt = null;
    this.lastPt = null;
    this.parallelDir = null;
    this.constraintPlane = null;
    this.lastPerpVec = null;
    this.startScreenPos = null;
    ctx.clearOverlay();
    ctx.callbacks.onInferenceTooltip(null);
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.startPt) {
      this.startPt = { ...inf.point };
      this.lastPt = { ...inf.point };
      this.startScreenPos = { x: e.clientX, y: e.clientY };
      this.lastPerpVec = null;
      this.parallelDir = null;
      this.constraintPlane = null;

      if ((inf.type === 'on_edge' || inf.type === 'midpoint') && inf.edgeId) {
        const edge = ctx.model.edges.get(inf.edgeId);
        if (edge) {
          const p1 = ctx.model.vertices.get(edge.v1)?.p;
          const p2 = ctx.model.vertices.get(edge.v2)?.p;
          if (p1 && p2) {
            const dir = normalize3(sub3(p2, p1));
            if (len3(dir) > 0.5) {
              this.parallelDir = dir;
              const adjFaces = ctx.model.getFacesForEdge(edge.id);
              if (Math.abs(dir.z) >= 0.9 || Math.abs(dir.z) < 0.1 || adjFaces.length === 0) {
                this.constraintPlane = { normal: { x: 0, y: 0, z: 1 }, d: -inf.point.z };
              } else {
                const facePlane = ctx.model.getFacePlane(adjFaces[0]);
                this.constraintPlane = facePlane || { normal: { x: 0, y: 0, z: 1 }, d: -inf.point.z };
              }
            }
          }
        }
      } else if (
        (inf.type === 'axis_x' || inf.type === 'axis_y' || inf.type === 'axis_z') &&
        inf.axisDir
      ) {
        this.parallelDir = normalize3(inf.axisDir);
        this.constraintPlane = { normal: { x: 0, y: 0, z: 1 }, d: -inf.point.z };
      } else if (inf.type === 'guide' && inf.entityId) {
        // Any guide (infinite or a measured segment) works like an edge for parallel guides
        const g = ctx.model.guides.get(inf.entityId);
        const dir = g ? normalize3(g.finiteEnd ? sub3(g.finiteEnd, g.origin) : g.dir) : null;
        if (dir && len3(dir) > 0.5) {
          this.parallelDir = dir;
          this.constraintPlane = { normal: { x: 0, y: 0, z: 1 }, d: -inf.point.z };
        }
      }

      if (this.parallelDir) {
        ctx.callbacks.onStatusChange(
          'Arrastra o haz clic para colocar la guía paralela infinita, o escribe distancia + Enter.'
        );
      } else {
        ctx.callbacks.onStatusChange('Haz clic en el segundo punto para medir y crear guía.');
      }
      return;
    }

    if (this.parallelDir && this.lastPerpVec) {
      this.commitParallel(ctx, this.lastPerpVec);
      return;
    }

    const d = dist3(this.startPt, inf.point);
    if (d > 1e-4) {
      const dir = normalize3(sub3(inf.point, this.startPt));
      ctx.model.addGuide(this.startPt, dir, inf.point);
      ctx.callbacks.onModelMutated(true);
      ctx.refreshModelView();
      ctx.callbacks.onStatusChange(`Distancia medida: ${formatLength(d, ctx.getUnits())}`);
    }
    this.reset(ctx);
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;

    if (this.startPt && this.parallelDir) {
      this.lastPt = { ...inf.point };
      const rawDelta = sub3(inf.point, this.startPt);
      const perpVec = sub3(rawDelta, scale3(this.parallelDir, dot3(rawDelta, this.parallelDir)));
      this.lastPerpVec = perpVec;
      const offsetDist = len3(perpVec);
      const guideOrigin = add3(this.startPt, perpVec);
      const arrowColor = this.resolveParallelColor(inf, perpVec);

      const distStr = formatLength(offsetDist, ctx.getUnits());
      ctx.callbacks.onVCBChange('Distancia', distStr);

      const rect = ctx.viewport.container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const label =
        inf.label && inf.type.startsWith('axis_') ? `${distStr} · ${inf.label}` : distStr;
      ctx.callbacks.onInferenceTooltip({ x: sx, y: sy, label, color: arrowColor });

      if (offsetDist > 1e-4) {
        ov.previewEdges.push({ a: this.startPt, b: guideOrigin, color: arrowColor });
      }
      ov.previewEdges.push({
        a: add3(guideOrigin, scale3(this.parallelDir, -800)),
        b: add3(guideOrigin, scale3(this.parallelDir, 800)),
        color: '#262626',
        dashed: true,
      });
    } else if (this.startPt) {
      this.lastPt = { ...inf.point };
      const d = dist3(this.startPt, inf.point);
      ctx.callbacks.onVCBChange('Longitud', formatLength(d, ctx.getUnits()));
      ov.previewEdges.push({ a: this.startPt, b: inf.point, color: '#404040', dashed: true });
    }

    ctx.setOverlay(ov);
  }

  onPointerUp(ctx: ToolContext, e: PointerEvent): void {
    if (e.button !== 0) return;
    if (this.startPt && this.parallelDir && this.startScreenPos && this.lastPerpVec) {
      const movedPx = Math.hypot(
        e.clientX - this.startScreenPos.x,
        e.clientY - this.startScreenPos.y
      );
      if (movedPx > 12 && len3(this.lastPerpVec) > 1e-4) {
        this.commitParallel(ctx, this.lastPerpVec);
      }
    }
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.startPt) return false;
    const d = parseSingleMeasurement(raw, ctx.getUnits());
    if (d === null || d <= 1e-4) return false;

    if (this.parallelDir) {
      let offsetDir = this.lastPerpVec ? normalize3(this.lastPerpVec) : { x: 0, y: 0, z: 0 };
      if (len3(offsetDir) < 0.5) {
        const up = Math.abs(this.parallelDir.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
        offsetDir = normalize3(cross3(this.parallelDir, up));
      }
      this.commitParallel(ctx, scale3(offsetDir, d));
      return true;
    }

    if (!this.lastPt) return false;
    const dir = normalize3(sub3(this.lastPt, this.startPt));
    if (len3(dir) < 0.5) return false;
    const end = add3(this.startPt, scale3(dir, d));
    ctx.model.addGuide(this.startPt, dir, end);
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.reset(ctx);
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.reset(ctx);
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }
}

export class ProtractorTool implements ModelingTool {
  id = 'protractor' as const;
  name = 'Transportador';
  defaultStatus =
    'Clic en el vértice, brazo base y ángulo para medir o crear guía angular. Flechas fijan el eje (← Verde, → Rojo, ↑ Azul, ↓ libre).';
  vcbLabel = 'Ángulo';

  private center: Vec3 | null = null;
  private normal: Vec3 = { x: 0, y: 0, z: 1 };
  private startDir: Vec3 | null = null;

  /** Tras fijar el vértice, el cursor se proyecta sobre el plano del transportador. */
  getConstraintPlane(): Plane | null {
    if (!this.center) return null;
    return { normal: this.normal, d: -dot3(this.normal, this.center) };
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.center) {
      this.center = { ...inf.point };
      this.normal = resolveRotationAxis(ctx, inf);
      return;
    }
    if (!this.startDir) {
      const d = sub3(inf.point, this.center);
      const proj = sub3(d, scale3(this.normal, dot3(d, this.normal)));
      if (len3(proj) < 1e-4) return;
      this.startDir = normalize3(proj);
      return;
    }
    const d = sub3(inf.point, this.center);
    const dir = normalize3(sub3(d, scale3(this.normal, dot3(d, this.normal))));
    if (len3(dir) > 0.5) {
      ctx.model.addGuide(this.center, dir);
      ctx.callbacks.onModelMutated(true);
      ctx.refreshModelView();
    }
    this.center = null;
    this.startDir = null;
    ctx.clearOverlay();
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    const origin = this.center || inf.point;
    // Hasta elegir el brazo base, el eje puede cambiarse con las flechas.
    if (this.center && !this.startDir && ctx.axisLock) this.normal = resolveRotationAxis(ctx, inf);
    const normal = this.center ? this.normal : resolveRotationAxis(ctx, inf);
    let curDir: Vec3 | undefined;
    if (this.center && this.startDir) {
      const d = sub3(inf.point, this.center);
      const proj = sub3(d, scale3(this.normal, dot3(d, this.normal)));
      if (len3(proj) > 1e-4) {
        curDir = normalize3(proj);
        const ortho = normalize3(cross3(this.normal, this.startDir));
        const deg = (Math.atan2(dot3(curDir, ortho), dot3(curDir, this.startDir)) * 180) / Math.PI;
        ctx.callbacks.onVCBChange('Ángulo', `${deg.toFixed(1)}°`);
      }
    }
    // Línea discontinua del centro al cursor (sobre el plano del transportador), como la de Medir.
    if (this.center) {
      const d = sub3(inf.point, this.center);
      const onPlane = add3(this.center, sub3(d, scale3(this.normal, dot3(d, this.normal))));
      if (dist3(onPlane, this.center) > 1e-4) {
        ov.previewEdges.push({ a: this.center, b: onPlane, color: '#404040', dashed: true });
      }
    }
    ov.protractorRing = { origin, normal, radius: 1.2, startDir: this.startDir || undefined, currentDir: curDir };
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.center || !this.startDir) return false;
    const deg = parseFloat(raw.trim().replace(',', '.'));
    if (!Number.isFinite(deg)) return false;
    const pt = rotatePointAroundAxis(add3(this.center, this.startDir), this.center, this.normal, (deg * Math.PI) / 180);
    const dir = normalize3(sub3(pt, this.center));
    ctx.model.addGuide(this.center, dir);
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.center = null;
    this.startDir = null;
    ctx.clearOverlay();
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.center = null;
    this.startDir = null;
    ctx.clearOverlay();
  }
}

export class DimensionTool implements ModelingTool {
  id = 'dimension' as const;
  name = 'Acotación';
  defaultStatus = 'Haz clic en dos puntos y luego coloca la línea de cota.';
  vcbLabel = 'Longitud';

  private p1: Vec3 | null = null;
  private p2: Vec3 | null = null;

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.p1) {
      this.p1 = { ...inf.point };
      return;
    }
    if (!this.p2) {
      if (dist3(this.p1, inf.point) < 1e-4) return;
      this.p2 = { ...inf.point };
      return;
    }
    const mid = scale3(add3(this.p1, this.p2), 0.5);
    const lineDir = normalize3(sub3(this.p2, this.p1));
    const delta = sub3(inf.point, mid);
    const offset = sub3(delta, scale3(lineDir, dot3(delta, lineDir)));
    ctx.model.addDimension(this.p1, this.p2, offset, formatLength(dist3(this.p1, this.p2), ctx.getUnits()));
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.p1 = null;
    this.p2 = null;
    ctx.clearOverlay();
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (this.p1 && this.p2) {
      const mid = scale3(add3(this.p1, this.p2), 0.5);
      const lineDir = normalize3(sub3(this.p2, this.p1));
      const delta = sub3(inf.point, mid);
      const offset = sub3(delta, scale3(lineDir, dot3(delta, lineDir)));
      const p1o = add3(this.p1, offset);
      const p2o = add3(this.p2, offset);
      ov.previewEdges.push(
        { a: this.p1, b: p1o, color: '#1E293B' },
        { a: p1o, b: p2o, color: '#1E293B' },
        { a: this.p2, b: p2o, color: '#1E293B' }
      );
      ctx.callbacks.onVCBChange('Longitud', formatLength(dist3(this.p1, this.p2), ctx.getUnits()));
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  cancel(ctx: ToolContext): void {
    this.p1 = null;
    this.p2 = null;
    ctx.clearOverlay();
  }
}

export class OrbitTool implements ModelingTool {
  id = 'orbit' as const;
  name = 'Orbitar';
  defaultStatus = 'Arrastra para orbitar la cámara alrededor del modelo. Shift: Desplazar.';
  vcbLabel = 'Medidas';

  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  onPointerDown(
    ctx: ToolContext,
    e: PointerEvent,
    _inf: InferenceResult,
    ndcX: number,
    ndcY: number
  ): void {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (!e.shiftKey) {
      const focus = pickOrbitFocusPoint(ctx, ndcX, ndcY);
      if (focus) ctx.viewport.cameraController.focusOrbitDepth(focus);
    }
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent): void {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (e.shiftKey) {
      ctx.viewport.cameraController.pan(dx, dy, ctx.viewport.container.clientHeight);
    } else {
      ctx.viewport.cameraController.orbit(dx, dy);
    }
  }

  onPointerUp(): void {
    this.dragging = false;
  }
}

export class PanTool implements ModelingTool {
  id = 'pan' as const;
  name = 'Desplazar';
  defaultStatus = 'Arrastra para desplazar la vista lateralmente.';
  vcbLabel = 'Medidas';

  private dragging = false;
  private lastX = 0;
  private lastY = 0;

  onPointerDown(_ctx: ToolContext, e: PointerEvent): void {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent): void {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    ctx.viewport.cameraController.pan(dx, dy, ctx.viewport.container.clientHeight);
  }

  onPointerUp(): void {
    this.dragging = false;
  }
}

export class ZoomTool implements ModelingTool {
  id = 'zoom' as const;
  name = 'Zoom';
  defaultStatus = 'Arrastra arriba/abajo para acercar o alejar la cámara.';
  vcbLabel = 'Medidas';

  private dragging = false;
  private lastY = 0;

  onPointerDown(_ctx: ToolContext, e: PointerEvent): void {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastY = e.clientY;
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent): void {
    if (!this.dragging) return;
    const dy = e.clientY - this.lastY;
    this.lastY = e.clientY;
    ctx.viewport.cameraController.zoom(dy * 2, 0, 0);
  }

  onPointerUp(): void {
    this.dragging = false;
  }
}
