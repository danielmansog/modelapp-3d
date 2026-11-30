import { Curve, InferenceResult, Plane, Vec3 } from '../../engine/types';
import { MAX_CURVE_SEGMENTS, attachCurve } from '../../engine/curves';
import {
  add3,
  cross3,
  dist3,
  dot3,
  formatLength,
  len3,
  normalize3,
  parsePairMeasurement,
  parseSingleMeasurement,
  planeBasis,
  scale3,
  sub3,
  viewAlignedAxisNormal,
} from '../../engine/math';
import { ModelingTool, ToolContext, createEmptyOverlay } from './ToolContext';

/** Plano de ejes que la cámara ve más de frente (dirección del centro de la vista). */
function viewPlaneNormal(ctx: ToolContext): Vec3 {
  return viewAlignedAxisNormal(ctx.viewport.cameraController.rayFromNDC(0, 0).dir);
}

/**
 * Plano de dibujo de las formas (rectángulo, círculo, arco): antes del primer clic, el
 * plano de ejes por el origen que se ve más de frente; después, el plano de la forma por
 * su primer punto. Las caras bajo el cursor siguen teniendo prioridad en la inferencia.
 */
function drawingPlane(ctx: ToolContext, start: Vec3 | null, normal: Vec3): Plane {
  if (!start) {
    const n = viewPlaneNormal(ctx);
    return { normal: n, d: 0 };
  }
  return { normal, d: -dot3(normal, start) };
}

/** Interpreta "Ns" (p. ej. "48s") del cuadro de medidas como número de segmentos. */
function parseSegmentsInput(raw: string, min: number): number | null {
  const m = raw.trim().toLowerCase().match(/^(\d+)\s*s$/);
  if (!m) return null;
  return Math.max(min, Math.min(MAX_CURVE_SEGMENTS, parseInt(m[1], 10)));
}

/** Normal del plano para el primer clic: la de la cara inferida o, si no hay, la de la vista. */
function startNormal(ctx: ToolContext, inf: InferenceResult): Vec3 {
  return inf.normal ? normalize3(inf.normal) : viewPlaneNormal(ctx);
}

export class LineTool implements ModelingTool {
  id = 'line' as const;
  name = 'Línea';
  defaultStatus = 'Haz clic en el punto inicial. Flechas bloquean eje (←Verde, →Rojo, ↑Azul). Escribe medida + Enter.';
  vcbLabel = 'Longitud';

  private startPt: Vec3 | null = null;
  private lastInf: InferenceResult | null = null;
  private lastDir: Vec3 | null = null;

  getAnchor(): Vec3 | null {
    return this.startPt;
  }

  getReferenceDir(): Vec3 | null {
    return this.lastDir;
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.startPt) {
      this.startPt = { ...inf.point };
      this.lastInf = inf;
      ctx.callbacks.onVCBChange('Longitud', formatLength(0, ctx.getUnits()));
      ctx.callbacks.onStatusChange('Haz clic en el punto final o escribe una longitud y pulsa Enter.');
      return;
    }

    const endPt = { ...inf.point };
    if (dist3(this.startPt, endPt) < 1e-4) return;

    const beforeFaces = ctx.model.faces.size;
    ctx.model.addEdge(this.startPt, endPt, { autoFace: true });
    this.lastDir = normalize3(sub3(endPt, this.startPt));
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();

    // If a face closed, end chain like SketchUp (unless user continues from endpoint)
    if (ctx.model.faces.size > beforeFaces) {
      this.startPt = null;
      ctx.clearOverlay();
      ctx.callbacks.onStatusChange(this.defaultStatus);
    } else {
      this.startPt = endPt;
    }
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult): void {
    this.lastInf = inf;
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (this.startPt) {
      const len = dist3(this.startPt, inf.point);
      ctx.callbacks.onVCBChange('Longitud', formatLength(len, ctx.getUnits()));
      ov.previewEdges.push({
        a: this.startPt,
        b: inf.point,
        color: inf.color !== '#111111' && inf.type.startsWith('axis') ? inf.color : '#111111',
      });
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.startPt || !this.lastInf) return false;
    const val = parseSingleMeasurement(raw, ctx.getUnits());
    if (val === null || Math.abs(val) < 1e-5) return false;

    const dir = normalize3(sub3(this.lastInf.point, this.startPt));
    if (len3(dir) < 0.5) return false;

    const endPt = add3(this.startPt, scale3(dir, val));
    const beforeFaces = ctx.model.faces.size;
    ctx.model.addEdge(this.startPt, endPt, { autoFace: true });
    this.lastDir = dir;
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    if (ctx.model.faces.size > beforeFaces) {
      this.startPt = null;
      ctx.clearOverlay();
    } else {
      this.startPt = endPt;
    }
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.startPt = null;
    this.lastInf = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }
}

export class RectangleTool implements ModelingTool {
  id = 'rectangle' as const;
  name = 'Rectángulo';
  defaultStatus = 'Haz clic en la primera esquina. Escribe ancho, largo (ej. 4, 3) + Enter.';
  vcbLabel = 'Dimensiones';

  private corner1: Vec3 | null = null;
  private planeNormal: Vec3 = { x: 0, y: 0, z: 1 };
  private uAxis: Vec3 = { x: 1, y: 0, z: 0 };
  private vAxis: Vec3 = { x: 0, y: 1, z: 0 };
  private lastCorner2: Vec3 | null = null;

  private computeRectPoints(c1: Vec3, c2: Vec3): Vec3[] {
    const delta = sub3(c2, c1);
    const du = dot3(delta, this.uAxis);
    const dv = dot3(delta, this.vAxis);
    const p1 = c1;
    const p2 = add3(c1, scale3(this.uAxis, du));
    const p3 = add3(p2, scale3(this.vAxis, dv));
    const p4 = add3(c1, scale3(this.vAxis, dv));
    return [p1, p2, p3, p4];
  }

  getConstraintPlane(ctx: ToolContext): Plane | null {
    return drawingPlane(ctx, this.corner1, this.planeNormal);
  }

  private resolveBasis(ctx: ToolContext, inf: InferenceResult): void {
    const n = startNormal(ctx, inf);
    this.planeNormal = n;
    if (Math.abs(n.z) > 0.99) {
      this.uAxis = { x: 1, y: 0, z: 0 };
      this.vAxis = { x: 0, y: 1, z: 0 };
    } else if (Math.abs(n.y) > 0.99) {
      this.uAxis = { x: 1, y: 0, z: 0 };
      this.vAxis = { x: 0, y: 0, z: 1 };
    } else if (Math.abs(n.x) > 0.99) {
      this.uAxis = { x: 0, y: 1, z: 0 };
      this.vAxis = { x: 0, y: 0, z: 1 };
    } else {
      const b = planeBasis(n);
      this.uAxis = b.u;
      this.vAxis = b.v;
    }
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.corner1) {
      this.corner1 = { ...inf.point };
      this.resolveBasis(ctx, inf);
      ctx.callbacks.onStatusChange('Haz clic en la esquina opuesta o escribe ancho, largo y pulsa Enter.');
      return;
    }

    const pts = this.computeRectPoints(this.corner1, inf.point);
    const du = Math.abs(dot3(sub3(inf.point, this.corner1), this.uAxis));
    const dv = Math.abs(dot3(sub3(inf.point, this.corner1), this.vAxis));
    if (du < 1e-4 || dv < 1e-4) return;

    ctx.model.addEdgeLoop(pts, true, { autoFace: true });
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.corner1 = null;
    this.lastCorner2 = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (this.corner1) {
      this.lastCorner2 = { ...inf.point };
      const pts = this.computeRectPoints(this.corner1, inf.point);
      ov.previewLoop = [...pts, pts[0]];
      const du = Math.abs(dot3(sub3(inf.point, this.corner1), this.uAxis));
      const dv = Math.abs(dot3(sub3(inf.point, this.corner1), this.vAxis));
      const u = ctx.getUnits();
      ctx.callbacks.onVCBChange('Dimensiones', `${formatLength(du, u)}, ${formatLength(dv, u)}`);
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.corner1) return false;
    const pair = parsePairMeasurement(raw, ctx.getUnits());
    if (!pair) return false;
    const [w, h] = pair;
    if (Math.abs(w) < 1e-4 || Math.abs(h) < 1e-4) return false;

    const signU = this.lastCorner2 ? Math.sign(dot3(sub3(this.lastCorner2, this.corner1), this.uAxis)) || 1 : 1;
    const signV = this.lastCorner2 ? Math.sign(dot3(sub3(this.lastCorner2, this.corner1), this.vAxis)) || 1 : 1;

    const c2 = add3(
      this.corner1,
      add3(scale3(this.uAxis, Math.abs(w) * signU), scale3(this.vAxis, Math.abs(h) * signV))
    );
    const pts = this.computeRectPoints(this.corner1, c2);
    ctx.model.addEdgeLoop(pts, true, { autoFace: true });
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.corner1 = null;
    this.lastCorner2 = null;
    ctx.clearOverlay();
    return true;
  }

  cancel(ctx: ToolContext): void {
    const wasTracing = this.corner1 !== null;
    this.corner1 = null;
    this.lastCorner2 = null;
    ctx.clearOverlay();
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    if (wasTracing) {
      // Escape con un rectángulo a medio trazar: se cancela y la herramienta sigue activa.
      ctx.callbacks.onStatusChange(this.defaultStatus);
    } else {
      // Escape sin ningún clic: se abandona la herramienta y se vuelve a Seleccionar.
      ctx.callbacks.onToolRequest('select');
    }
  }
}

export class CircleTool implements ModelingTool {
  id: 'circle' | 'polygon' = 'circle';
  name = 'Círculo';
  vcbLabel = 'Radio';

  get defaultStatus(): string {
    const what = this.id === 'polygon' ? 'del polígono' : 'del círculo';
    return `Haz clic en el centro ${what} (${this.sides} lados). Escribe el radio, o "Ns" (ej. 48s) para cambiar los lados.`;
  }

  protected center: Vec3 | null = null;
  protected normal: Vec3 = { x: 0, y: 0, z: 1 };
  protected sides = 24;
  protected lastRadius = 1;

  constructor(sides = 24, id: 'circle' | 'polygon' = 'circle', name = 'Círculo') {
    this.sides = sides;
    this.id = id;
    this.name = name;
  }

  getConstraintPlane(ctx: ToolContext): Plane | null {
    return drawingPlane(ctx, this.center, this.normal);
  }

  /** Dibuja el círculo/polígono y lo registra como curva para poder cambiar sus lados después. */
  private commitCircle(ctx: ToolContext, center: Vec3, radius: number): void {
    const pts = this.buildPoints(center, radius);
    const edges = ctx.model.addEdgeLoop(pts, true, { autoFace: true });
    const data: Omit<Curve, 'id'> = {
      kind: 'circle',
      center,
      normal: this.normal,
      startDir: planeBasis(this.normal).u,
      radius,
      sweep: Math.PI * 2,
      segments: this.sides,
    };
    attachCurve(ctx.model, data, edges);
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.center = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  private buildPoints(center: Vec3, radius: number): Vec3[] {
    const { u, v } = planeBasis(this.normal);
    const pts: Vec3[] = [];
    for (let i = 0; i < this.sides; i++) {
      const ang = (i / this.sides) * Math.PI * 2;
      pts.push(add3(center, add3(scale3(u, Math.cos(ang) * radius), scale3(v, Math.sin(ang) * radius))));
    }
    return pts;
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.center) {
      this.center = { ...inf.point };
      this.normal = startNormal(ctx, inf);
      ctx.callbacks.onStatusChange('Arrastra para definir el radio o escribe una medida y pulsa Enter.');
      return;
    }

    const r = dist3(this.center, inf.point);
    if (r < 1e-4) return;
    this.commitCircle(ctx, this.center, r);
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (this.center) {
      const r = Math.max(0.01, dist3(this.center, inf.point));
      this.lastRadius = r;
      const pts = this.buildPoints(this.center, r);
      ov.previewLoop = [...pts, pts[0]];
      ov.previewEdges.push({ a: this.center, b: inf.point, color: '#2563EB', dashed: true });
      ctx.callbacks.onVCBChange('Radio', formatLength(r, ctx.getUnits()));
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const n = parseSegmentsInput(raw, 3);
    if (n !== null) {
      this.sides = n;
      ctx.callbacks.onStatusChange(
        this.center ? `Lados: ${n}. Arrastra o escribe el radio y pulsa Enter.` : this.defaultStatus
      );
      return true;
    }
    if (!this.center) return false;
    const r = parseSingleMeasurement(raw, ctx.getUnits());
    if (r === null || r <= 1e-4) return false;
    this.commitCircle(ctx, this.center, r);
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.center = null;
    ctx.clearOverlay();
  }
}

export class ArcTool implements ModelingTool {
  id = 'arc' as const;
  name = 'Arco de 2 puntos';
  vcbLabel = 'Curvatura';

  get defaultStatus(): string {
    return `Haz clic en el punto inicial, luego en el final, y define la curvatura (${this.segments} segmentos; escribe "Ns", ej. 32s, para cambiarlos).`;
  }

  private p1: Vec3 | null = null;
  private p2: Vec3 | null = null;
  private normal: Vec3 = { x: 0, y: 0, z: 1 };
  private segments = 16;

  getConstraintPlane(ctx: ToolContext): Plane | null {
    return drawingPlane(ctx, this.p1, this.normal);
  }

  private buildArcPoints(p1: Vec3, p2: Vec3, bulgePt: Vec3): Vec3[] {
    return this.buildArc(p1, p2, bulgePt).pts;
  }

  /** Puntos del arco y, si es un arco válido, su definición como curva. */
  private buildArc(p1: Vec3, p2: Vec3, bulgePt: Vec3): { pts: Vec3[]; curve?: Omit<Curve, 'id'> } {
    const chord = sub3(p2, p1);
    const cLen = len3(chord);
    if (cLen < 1e-4) return { pts: [p1, p2] };
    const mid = scale3(add3(p1, p2), 0.5);
    const perpRaw = sub3(bulgePt, mid);
    const chordDir = normalize3(chord);
    const along = scale3(chordDir, dot3(perpRaw, chordDir));
    const perpVec = sub3(perpRaw, along);
    const h = len3(perpVec);
    if (h < 1e-4) return { pts: [p1, p2] };

    const perpDir = normalize3(perpVec);
    // Circle passing through p1, p2, and (mid + perpVec)
    const halfC = cLen * 0.5;
    const radius = (halfC * halfC + h * h) / (2 * h);
    const center = add3(mid, scale3(perpDir, h - radius));

    const v1 = normalize3(sub3(p1, center));
    const v2 = normalize3(sub3(p2, center));
    const vMid = perpDir;

    // Plane basis with u = v1, v = orthogonal in arc plane toward vMid
    const arcNormal = normalize3(cross3(v1, vMid));
    if (len3(arcNormal) < 0.5) return { pts: [p1, p2] };
    const ortho = normalize3(cross3(arcNormal, v1));
    const endAngleRaw = Math.atan2(dot3(v2, ortho), dot3(v2, v1));
    const totalAngle = endAngleRaw >= 0 ? endAngleRaw : endAngleRaw + Math.PI * 2;

    const pts: Vec3[] = [];
    for (let i = 0; i <= this.segments; i++) {
      const ang = (i / this.segments) * totalAngle;
      pts.push(add3(center, add3(scale3(v1, Math.cos(ang) * radius), scale3(ortho, Math.sin(ang) * radius))));
    }
    return {
      pts,
      curve: { kind: 'arc', center, normal: arcNormal, startDir: v1, radius, sweep: totalAngle, segments: this.segments },
    };
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.p1) {
      this.p1 = { ...inf.point };
      this.normal = startNormal(ctx, inf);
      ctx.callbacks.onStatusChange('Haz clic en el punto final del arco.');
      return;
    }
    if (!this.p2) {
      if (dist3(this.p1, inf.point) < 1e-4) return;
      this.p2 = { ...inf.point };
      ctx.callbacks.onStatusChange('Mueve el cursor y haz clic para definir la curvatura.');
      return;
    }

    const { pts, curve } = this.buildArc(this.p1, this.p2, inf.point);
    const edges = ctx.model.addEdgeLoop(pts, false, { autoFace: true });
    if (curve) attachCurve(ctx.model, curve, edges);
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.p1 = null;
    this.p2 = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const n = parseSegmentsInput(raw, 2);
    if (n === null) return false;
    this.segments = n;
    ctx.callbacks.onStatusChange(this.p1 ? `Segmentos: ${n}. Sigue dibujando el arco.` : this.defaultStatus);
    return true;
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (this.p1 && !this.p2) {
      ov.previewEdges.push({ a: this.p1, b: inf.point, color: '#111111' });
      ctx.callbacks.onVCBChange('Longitud', formatLength(dist3(this.p1, inf.point), ctx.getUnits()));
    } else if (this.p1 && this.p2) {
      const pts = this.buildArcPoints(this.p1, this.p2, inf.point);
      ov.previewLoop = pts;
      const mid = scale3(add3(this.p1, this.p2), 0.5);
      ctx.callbacks.onVCBChange('Curvatura', formatLength(dist3(mid, inf.point), ctx.getUnits()));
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
