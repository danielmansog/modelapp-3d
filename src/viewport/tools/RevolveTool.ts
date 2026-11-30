import { InferenceResult, Vec3 } from '../../engine/types';
import {
  add3,
  cross3,
  dist3,
  dot3,
  len3,
  normalize3,
  planeFromPointNormal,
  rayPlaneIntersect,
  scale3,
  sub3,
} from '../../engine/math';
import { clearSelection } from '../../engine/groups';
import { ScreenPoint } from '../../engine/screenCache';
import { rotatePointAroundAxis } from '../../engine/transforms';
import {
  RevolveProfile,
  buildRevolveMesh,
  profileFromFace,
  revolveAxisProblem,
  revolveProfiles,
} from '../../engine/revolve';
import {
  ModelingTool,
  ToolContext,
  createEmptyOverlay,
  pickEdgeNearScreen,
  pickFaceAtNDC,
} from './ToolContext';
import { OverlayState } from '../ViewportManager';

type Stage = 'profile' | 'axisStart' | 'axisEnd' | 'angle';

const DEFAULT_SEGMENTS = 32;
const PREVIEW_COLOR = '#2563EB';
const AXIS_COLOR = '#DC2626';

/**
 * Si el coseno entre la vista y el eje baja de este valor, el plano de giro se
 * ve casi de canto y el ángulo se calcula a partir del movimiento en pantalla.
 */
const EDGE_ON_COS = 0.3;
/** Velocidad mínima (px por radián) para que el arrastre no se dispare. */
const MIN_SCREEN_SPEED = 60;

/**
 * Inferencias de punto preciso: un clic sobre ellas fija un extremo del eje.
 * El punto medio no cuenta: hacer clic en mitad de una arista la elige como eje.
 */
const POINT_INFERENCES = new Set<InferenceResult['type']>([
  'origin',
  'endpoint',
  'intersection',
  'guide',
]);

export class RevolveTool implements ModelingTool {
  id = 'revolve' as const;
  name = 'Revolución';
  defaultStatus =
    'Usa la cara seleccionada o haz clic en una; después define el eje con dos puntos o sobre una arista.';
  vcbLabel = 'Ángulo';

  private stage: Stage = 'profile';
  private profile: RevolveProfile | null = null;
  private axisOrigin: Vec3 | null = null;
  private axisDir: Vec3 | null = null;
  private referenceDir: Vec3 | null = null;
  private referenceRadius = 1;
  private angleDeg = 360;
  private segments = DEFAULT_SEGMENTS;
  private angleDragging = false;
  private angleDragMoved = false;
  /** Ángulo acumulado sin redondear (Mayús redondea solo lo que se muestra). */
  private angleRaw = 360;
  private dragLastPlaneAngle: number | null = null;
  private dragLastScreen: { x: number; y: number } | null = null;
  private dragPointerId: number | null = null;

  activate(ctx: ToolContext): void {
    this.resetOperation();
    if (ctx.selection.faces.size === 1) {
      const faceId = ctx.selection.faces.values().next().value as string;
      const profile = ctx.model.isEntityHidden({ faceId })
        ? null
        : profileFromFace(ctx.model, faceId);
      if (profile) {
        this.profile = profile;
        this.stage = 'axisStart';
      }
    }
    ctx.setOverlay(createEmptyOverlay());
  }

  private resetOperation(): void {
    this.stage = 'profile';
    this.profile = null;
    this.axisOrigin = null;
    this.axisDir = null;
    this.referenceDir = null;
    this.referenceRadius = 1;
    this.angleDeg = 360;
    this.segments = DEFAULT_SEGMENTS;
    this.angleDragging = false;
    this.angleDragMoved = false;
    this.angleRaw = 360;
    this.dragLastPlaneAngle = null;
    this.dragLastScreen = null;
    this.dragPointerId = null;
  }

  private releasePointerCapture(ctx: ToolContext): void {
    if (this.dragPointerId === null) return;
    try {
      const el = ctx.viewport.renderer.domElement;
      if (el.hasPointerCapture(this.dragPointerId)) el.releasePointerCapture(this.dragPointerId);
    } catch {
      // La captura es opcional.
    }
    this.dragPointerId = null;
  }

  private pickProfileFace(
    ctx: ToolContext,
    ndcX: number,
    ndcY: number
  ): { faceId: string; point: Vec3; normal: Vec3 } | null {
    const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
    if (!hit || ctx.model.isEntityHidden({ faceId: hit.faceId })) return null;
    return hit;
  }

  private beginProfile(ctx: ToolContext, faceId: string): boolean {
    const profile = profileFromFace(ctx.model, faceId);
    if (!profile) {
      ctx.callbacks.onStatusChange('La cara seleccionada no sirve como perfil de revolución.');
      return false;
    }
    this.profile = profile;
    this.axisOrigin = null;
    this.axisDir = null;
    this.referenceDir = null;
    this.referenceRadius = 1;
    this.angleDeg = 360;
    this.stage = 'axisStart';
    ctx.refreshSelectionView(null);
    ctx.callbacks.onStatusChange(
      'Perfil elegido. Haz clic en el primer punto del eje (o sobre una arista para usarla como eje).'
    );
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    return true;
  }

  private setAxis(ctx: ToolContext, origin: Vec3, dir: Vec3): void {
    const problem = this.profile ? revolveAxisProblem(this.profile, origin, dir) : null;
    if (problem) {
      this.axisOrigin = null;
      this.axisDir = null;
      this.referenceDir = null;
      this.stage = 'axisStart';
      ctx.callbacks.onStatusChange(`${problem} Elige otro eje.`);
      return;
    }
    this.axisOrigin = { ...origin };
    this.axisDir = normalize3(dir);
    this.angleDeg = 360;
    this.stage = 'angle';
    this.computeReference();
    ctx.callbacks.onStatusChange(
      'Clic para crear 360°, arrastra alrededor del eje para otro ángulo o escribe grados + Enter.'
    );
    ctx.callbacks.onVCBChange(this.vcbLabel, '360°');
  }

  private computeReference(): void {
    this.referenceDir = null;
    this.referenceRadius = 0;
    if (!this.profile || !this.axisOrigin || !this.axisDir) return;
    for (const loop of [this.profile.outer, ...this.profile.holes]) {
      for (const p of loop) {
        const rel = sub3(p, this.axisOrigin);
        const radial = sub3(rel, scale3(this.axisDir, dot3(rel, this.axisDir)));
        const radius = len3(radial);
        if (radius > this.referenceRadius) {
          this.referenceRadius = radius;
          this.referenceDir = normalize3(radial);
        }
      }
    }
  }

  /**
   * Arista que se usará como eje al hacer clic. Si la inferencia engancha un
   * punto preciso (vértice, punto medio…) el clic fija un extremo del eje en
   * lugar de tomar la arista. Las aristas ocultas o suavizadas no cuentan.
   */
  private pickAxisEdge(
    ctx: ToolContext,
    e: PointerEvent,
    inf: InferenceResult,
    ndcX: number,
    ndcY: number
  ): { a: Vec3; b: Vec3 } | null {
    if (POINT_INFERENCES.has(inf.type)) return null;
    const rect = ctx.viewport.container.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const edgeId = pickEdgeNearScreen(ctx, sx, sy, ndcX, ndcY, 11);
    if (!edgeId) return null;
    const edge = ctx.model.edges.get(edgeId);
    if (!edge || edge.soft || ctx.model.isEntityHidden({ edgeId })) return null;
    const a = ctx.model.vertices.get(edge.v1)?.p;
    const b = ctx.model.vertices.get(edge.v2)?.p;
    if (!a || !b || dist3(a, b) <= 1e-5) return null;
    return { a, b };
  }

  private cursorAngleDeg(ctx: ToolContext, ndcX: number, ndcY: number): number | null {
    if (!this.axisOrigin || !this.axisDir || !this.referenceDir || this.referenceRadius < 1e-6) {
      return null;
    }
    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
    const plane = planeFromPointNormal(this.axisOrigin, this.axisDir);
    const hit = rayPlaneIntersect(ray.origin, ray.dir, plane);
    if (!hit) return null;

    const rel = sub3(hit.point, this.axisOrigin);
    const radial = sub3(rel, scale3(this.axisDir, dot3(rel, this.axisDir)));
    if (len3(radial) < Math.max(1e-4, this.referenceRadius * 0.08)) return null;

    const ortho = normalize3(cross3(this.axisDir, this.referenceDir));
    if (len3(ortho) < 0.5) return null;
    const current = normalize3(radial);
    return (Math.atan2(dot3(current, ortho), dot3(current, this.referenceDir)) * 180) / Math.PI;
  }

  private screenPos(ctx: ToolContext, e: PointerEvent): { x: number; y: number } {
    const rect = ctx.viewport.container.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  /** El plano perpendicular al eje se ve lo bastante abierto para cortar el rayo con él. */
  private planeAngleUsable(ctx: ToolContext, ndcX: number, ndcY: number): boolean {
    if (!this.axisDir) return false;
    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
    return Math.abs(dot3(normalize3(ray.dir), this.axisDir)) >= EDGE_ON_COS;
  }

  /**
   * Incremento de ángulo para un desplazamiento del ratón en pantalla cuando el
   * plano de giro se ve de canto: equivale a arrastrar el punto del borde del
   * giro más cercano a la cámara, que es el que se mueve de lado en pantalla.
   */
  private screenDeltaAngleDeg(
    ctx: ToolContext,
    ndcX: number,
    ndcY: number,
    dx: number,
    dy: number
  ): number | null {
    if (!this.axisOrigin || !this.axisDir) return null;
    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
    const toCamera = scale3(normalize3(ray.dir), -1);
    const radial = normalize3(sub3(toCamera, scale3(this.axisDir, dot3(toCamera, this.axisDir))));
    if (len3(radial) < 0.5) return null;

    const radius = Math.max(this.referenceRadius, 1e-3);
    const near = add3(this.axisOrigin, scale3(radial, radius));
    const step = 0.01;
    const moved = rotatePointAroundAxis(near, this.axisOrigin, this.axisDir, step);
    const w = ctx.viewport.container.clientWidth;
    const h = ctx.viewport.container.clientHeight;
    const project = ctx.viewport.cameraController.createScreenProjector(w, h);
    const s0: ScreenPoint = { x: 0, y: 0, visible: false };
    const s1: ScreenPoint = { x: 0, y: 0, visible: false };
    project(near, s0);
    project(moved, s1);
    if (!s0.visible || !s1.visible) return null;

    // Velocidad en pantalla (px por radián) del punto cercano al girar.
    const vx = (s1.x - s0.x) / step;
    const vy = (s1.y - s0.y) / step;
    const speed = Math.hypot(vx, vy);
    if (speed < 1e-6) return null;
    const along = (dx * vx + dy * vy) / speed;
    return ((along / Math.max(speed, MIN_SCREEN_SPEED)) * 180) / Math.PI;
  }

  private wrapDelta(delta: number): number {
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    return delta;
  }

  private axisExtent(): number {
    return Math.max(4, this.referenceRadius * 8);
  }

  private addAxisLine(overlay: OverlayState, origin: Vec3, dir: Vec3, dashed: boolean): void {
    const ext = this.axisExtent();
    overlay.previewEdges.push({
      a: add3(origin, scale3(dir, -ext)),
      b: add3(origin, scale3(dir, ext)),
      color: AXIS_COLOR,
      dashed,
    });
  }

  private addProfilePreview(overlay: OverlayState): void {
    if (!this.profile) return;
    for (const loop of [this.profile.outer, ...this.profile.holes]) {
      for (let i = 0; i < loop.length; i++) {
        overlay.previewEdges.push({
          a: loop[i],
          b: loop[(i + 1) % loop.length],
          color: PREVIEW_COLOR,
        });
      }
    }
  }

  private addMeshPreview(overlay: OverlayState, profile: RevolveProfile): void {
    if (!this.axisOrigin || !this.axisDir) return;
    const mesh = buildRevolveMesh(
      profile,
      this.axisOrigin,
      this.axisDir,
      (this.angleDeg * Math.PI) / 180,
      this.segments
    );
    if (!mesh) return;

    const q = (n: number) => Math.round(n * 10000);
    const pointKey = (p: Vec3) => `${q(p.x)},${q(p.y)},${q(p.z)}`;
    const seen = new Set<string>();
    const add = (a: Vec3, b: Vec3) => {
      const ka = pointKey(a);
      const kb = pointKey(b);
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) return;
      seen.add(key);
      overlay.previewEdges.push({ a, b, color: PREVIEW_COLOR });
    };

    for (const face of mesh.faces) {
      for (const loop of [face.outer, ...face.holes]) {
        for (let i = 0; i < loop.length; i++) {
          add(loop[i], loop[(i + 1) % loop.length]);
        }
      }
    }
  }

  onPointerDown(
    ctx: ToolContext,
    e: PointerEvent,
    inf: InferenceResult,
    ndcX: number,
    ndcY: number
  ): void {
    if (e.button !== 0) return;

    if (this.stage === 'profile' || !this.profile) {
      const hit = this.pickProfileFace(ctx, ndcX, ndcY);
      if (!hit) {
        ctx.callbacks.onStatusChange('Haz clic sobre una cara para usarla como perfil de revolución.');
        return;
      }
      this.beginProfile(ctx, hit.faceId);
      return;
    }

    if (this.stage === 'axisStart') {
      const axisEdge = this.pickAxisEdge(ctx, e, inf, ndcX, ndcY);
      if (axisEdge) {
        this.setAxis(ctx, axisEdge.a, sub3(axisEdge.b, axisEdge.a));
        return;
      }
      this.axisOrigin = { ...inf.point };
      this.axisDir = null;
      this.referenceDir = null;
      this.stage = 'axisEnd';
      ctx.callbacks.onStatusChange('Haz clic en el segundo punto del eje de giro.');
      return;
    }

    if (this.stage === 'axisEnd') {
      if (!this.axisOrigin) return;
      if (dist3(this.axisOrigin, inf.point) < 1e-5) return;
      this.setAxis(ctx, this.axisOrigin, sub3(inf.point, this.axisOrigin));
      return;
    }

    // Etapa de ángulo: pulsar y arrastrar alrededor del eje. Un clic sin
    // arrastre mantiene el ángulo por defecto de 360°.
    this.angleDragging = true;
    this.angleDragMoved = false;
    this.angleRaw = this.angleDeg;
    this.dragLastPlaneAngle = this.planeAngleUsable(ctx, ndcX, ndcY)
      ? this.cursorAngleDeg(ctx, ndcX, ndcY)
      : null;
    this.dragLastScreen = this.screenPos(ctx, e);
    this.dragPointerId = e.pointerId;
    try {
      ctx.viewport.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // La captura es opcional (por ejemplo, con eventos sintéticos).
    }
    ctx.callbacks.onStatusChange(
      'Arrastra alrededor del eje para ajustar el ángulo; suelta para crear. Clic sin arrastrar: 360°.'
    );
  }

  onPointerMove(
    ctx: ToolContext,
    e: PointerEvent,
    inf: InferenceResult,
    ndcX: number,
    ndcY: number
  ): void {
    const overlay = createEmptyOverlay();
    overlay.inference = inf;

    if (this.stage === 'profile' || !this.profile) {
      const hit = this.pickProfileFace(ctx, ndcX, ndcY);
      ctx.refreshSelectionView(hit?.faceId ?? null);
      ctx.setOverlay(overlay);
      return;
    }

    this.addProfilePreview(overlay);

    if (this.stage === 'axisStart') {
      const axisEdge = this.pickAxisEdge(ctx, e, inf, ndcX, ndcY);
      if (axisEdge) {
        this.addAxisLine(overlay, axisEdge.a, normalize3(sub3(axisEdge.b, axisEdge.a)), true);
      }
    } else if (this.stage === 'axisEnd' && this.axisOrigin) {
      const dir = normalize3(sub3(inf.point, this.axisOrigin));
      if (len3(dir) > 0.5) {
        this.addAxisLine(overlay, this.axisOrigin, dir, true);
      }
    } else if (this.stage === 'angle' && this.axisDir) {
      if (this.angleDragging) {
        // Con el plano de giro bien visible se usa el ángulo real del cursor
        // alrededor del eje; si se ve de canto, el desplazamiento en pantalla.
        // Ambos aportan incrementos, así que se puede pasar de uno a otro.
        const pos = this.screenPos(ctx, e);
        let delta: number | null = null;
        if (this.planeAngleUsable(ctx, ndcX, ndcY)) {
          const next = this.cursorAngleDeg(ctx, ndcX, ndcY);
          if (next !== null && this.dragLastPlaneAngle !== null) {
            delta = this.wrapDelta(next - this.dragLastPlaneAngle);
          }
          this.dragLastPlaneAngle = next;
        } else {
          this.dragLastPlaneAngle = null;
          if (this.dragLastScreen) {
            delta = this.screenDeltaAngleDeg(
              ctx,
              ndcX,
              ndcY,
              pos.x - this.dragLastScreen.x,
              pos.y - this.dragLastScreen.y
            );
          }
        }
        this.dragLastScreen = pos;

        if (delta !== null && delta !== 0) {
          if (!this.angleDragMoved) {
            this.angleDragMoved = true;
            this.angleRaw = 0;
          }
          this.angleRaw = Math.max(-360, Math.min(360, this.angleRaw + delta));
        }
        if (this.angleDragMoved) {
          const snapped = e.shiftKey ? Math.round(this.angleRaw / 15) * 15 : this.angleRaw;
          this.angleDeg = Math.max(-360, Math.min(360, snapped));
        }
      }
      if (this.axisOrigin) this.addAxisLine(overlay, this.axisOrigin, this.axisDir, true);
      if (Math.abs(this.angleDeg) > 0.05) this.addMeshPreview(overlay, this.profile);
      ctx.callbacks.onVCBChange(this.vcbLabel, `${this.angleDeg.toFixed(0)}°`);
    }

    ctx.setOverlay(overlay);
  }

  onPointerUp(ctx: ToolContext, e: PointerEvent): void {
    if (!this.angleDragging) return;
    this.angleDragging = false;
    this.dragLastPlaneAngle = null;
    this.dragLastScreen = null;
    if (this.dragPointerId === null) this.dragPointerId = e.pointerId;
    this.releasePointerCapture(ctx);
    if (!this.angleDragMoved || Math.abs(this.angleDeg) < 3) {
      this.angleDeg = 360;
    }
    this.commit(ctx);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.profile || !this.axisOrigin || !this.axisDir) return false;

    // "ángulo" o "ángulo;lados". La coma se acepta como separador decimal.
    // ";lados" cambia solo los lados y deja la operación abierta.
    const [rawAngle, rawSegments] = raw.trim().split(';');
    if (rawSegments !== undefined) {
      const n = parseInt(rawSegments.trim(), 10);
      if (Number.isFinite(n)) {
        this.segments = Math.max(3, Math.min(256, n));
      } else if (rawAngle.trim() === '') {
        return false;
      }
    }
    if (rawAngle.trim() === '' && rawSegments !== undefined) {
      this.showAnglePreview(ctx);
      ctx.callbacks.onStatusChange(
        `${this.segments} lados. Clic o arrastra para el ángulo, o escribe grados + Enter.`
      );
      return true;
    }

    const angle = parseFloat(rawAngle.trim().replace(',', '.'));
    if (!Number.isFinite(angle) || Math.abs(angle) < 1e-4) return false;

    this.angleDeg = Math.max(-360, Math.min(360, angle));
    this.releasePointerCapture(ctx);
    this.commit(ctx);
    return true;
  }

  private showAnglePreview(ctx: ToolContext): void {
    if (!this.profile || !this.axisOrigin || !this.axisDir) return;
    const overlay = createEmptyOverlay();
    this.addProfilePreview(overlay);
    this.addAxisLine(overlay, this.axisOrigin, this.axisDir, true);
    if (Math.abs(this.angleDeg) > 0.05) this.addMeshPreview(overlay, this.profile);
    ctx.setOverlay(overlay);
  }

  private commit(ctx: ToolContext): void {
    if (!this.profile || !this.axisOrigin || !this.axisDir) return;
    if (!Number.isFinite(this.angleDeg) || Math.abs(this.angleDeg) < 0.05) {
      ctx.callbacks.onStatusChange('El ángulo debe ser distinto de 0°. Escribe otro valor o pulsa Escape.');
      return;
    }

    const result = revolveProfiles(
      ctx.model,
      [this.profile],
      this.axisOrigin,
      this.axisDir,
      (this.angleDeg * Math.PI) / 180,
      this.segments
    );

    if (!result || result.faceIds.length === 0) {
      ctx.callbacks.onStatusChange('No se pudo crear la revolución con este perfil y eje.');
      return;
    }

    clearSelection(ctx.selection);
    ctx.callbacks.onModelMutated(true);
    ctx.callbacks.onSelectionChanged();
    ctx.refreshModelView();
    ctx.clearOverlay();

    const createdAngle = this.angleDeg;
    this.resetOperation();
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    ctx.callbacks.onStatusChange(
      `Revolución creada (${createdAngle.toFixed(0)}°). Haz clic en otra cara para crear otra.`
    );
  }

  cancel(ctx: ToolContext): void {
    const hadOperation = this.stage !== 'profile' || this.profile !== null;
    this.releasePointerCapture(ctx);
    this.resetOperation();
    ctx.clearOverlay();
    ctx.refreshSelectionView(null);
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    ctx.callbacks.onStatusChange(this.defaultStatus);
    if (!hadOperation) {
      ctx.callbacks.onToolRequest('select');
    }
  }

  deactivate(ctx: ToolContext): void {
    this.releasePointerCapture(ctx);
    this.resetOperation();
    ctx.clearOverlay();
    ctx.refreshSelectionView(null);
  }

  getAnchor(): Vec3 | null {
    return this.axisOrigin;
  }

  getReferenceDir(): Vec3 | null {
    return this.axisDir;
  }
}
