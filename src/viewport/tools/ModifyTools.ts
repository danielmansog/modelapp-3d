import { InferenceResult, Plane, SelectionState, Vec3 } from '../../engine/types';
import {
  add3,
  cross3,
  dist3,
  dot3,
  formatLength,
  len3,
  normalize3,
  parseSingleMeasurement,
  planeBasis,
  rayPlaneIntersect,
  scale3,
  sub3,
} from '../../engine/math';
import {
  analyzePushPullFace,
  computePushPullPreview,
  executePushPull,
  PushPullAnalysis,
} from '../../engine/pushPull';
import { computeOffsetLoop3D, executeOffset } from '../../engine/offset';
import {
  collectAffectedVertices,
  moveEntities,
  rotateEntities,
  rotatePointAroundAxis,
  scaleEntities,
} from '../../engine/transforms';
import { addGroupToSelection } from '../../engine/groups';
import { projectRayOntoLine } from '../../engine/inference';
import {
  ModelingTool,
  ToolContext,
  clearSelection,
  createEmptyOverlay,
  pickDimensionNearScreen,
  pickEdgeNearScreen,
  pickFaceAtNDC,
  pickGuideNearScreen,
  resolveRotationAxis,
  worldAxisColor,
} from './ToolContext';

export class EraserTool implements ModelingTool {
  id = 'eraser' as const;
  name = 'Borrar';
  defaultStatus = 'Haz clic o arrastra sobre aristas y líneas guía para borrarlas.';
  vcbLabel = 'Medidas';

  private sweeping = false;
  private mutated = false;

  private eraseAt(ctx: ToolContext, e: PointerEvent, ndcX: number, ndcY: number): void {
    const rect = ctx.viewport.container.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const edgeId = pickEdgeNearScreen(ctx, sx, sy, ndcX, ndcY, 10);
    if (edgeId) {
      ctx.model.deleteEdge(edgeId);
      this.mutated = true;
      ctx.refreshModelView();
      return;
    }
    const guideId = pickGuideNearScreen(ctx, sx, sy, ndcX, ndcY, 11);
    if (guideId) {
      ctx.model.guides.delete(guideId);
      this.mutated = true;
      ctx.refreshModelView();
      return;
    }
    const dimId = pickDimensionNearScreen(ctx, sx, sy, ndcX, ndcY, 10);
    if (dimId) {
      ctx.model.dimensions.delete(dimId);
      this.mutated = true;
      ctx.refreshModelView();
    }
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (e.button !== 0) return;
    this.sweeping = true;
    this.mutated = false;
    this.eraseAt(ctx, e, ndcX, ndcY);
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (this.sweeping) {
      this.eraseAt(ctx, e, ndcX, ndcY);
    }
  }

  onPointerUp(ctx: ToolContext): void {
    if (this.sweeping) {
      this.sweeping = false;
      if (this.mutated) {
        ctx.callbacks.onModelMutated(true);
        this.mutated = false;
      }
    }
  }

  cancel(): void {
    this.sweeping = false;
    this.mutated = false;
  }
}

export class PushPullTool implements ModelingTool {
  id = 'pushpull' as const;
  name = 'Empujar/Tirar';
  defaultStatus = 'Haz clic en una cara para extruir o perforar. Ctrl: crear copia. Doble clic: repetir distancia.';
  vcbLabel = 'Distancia';

  private activeFaceId: string | null = null;
  private startOrigin: Vec3 | null = null;
  private normal: Vec3 = { x: 0, y: 0, z: 1 };
  private currentDist = 0;
  private lastCommittedDist = 0;
  private copyMode = false;
  private hoveredFaceId: string | null = null;
  /** Análisis de la cara activa (paredes, deslizamiento), calculado una vez al elegirla. */
  private analysis: PushPullAnalysis | null = null;

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (e.button !== 0) return;
    if (!this.activeFaceId) {
      const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
      if (!hit) return;
      this.activeFaceId = hit.faceId;
      this.analysis = analyzePushPullFace(ctx.model, hit.faceId);
      this.startOrigin = { ...hit.point };
      this.normal = normalize3(hit.normal);
      this.currentDist = 0;
      this.copyMode = e.ctrlKey;
      ctx.callbacks.onStatusChange('Mueve el cursor para definir altura o escribe una distancia + Enter.');
      return;
    }

    this.commit(ctx);
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (!this.activeFaceId || !this.startOrigin) {
      const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
      const nextHover = hit ? hit.faceId : null;
      if (nextHover !== this.hoveredFaceId) {
        this.hoveredFaceId = nextHover;
        ctx.refreshSelectionView(this.hoveredFaceId);
      }
      return;
    }

    this.copyMode = e.ctrlKey || this.copyMode;
    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
    const axisPt = projectRayOntoLine(ray.origin, ray.dir, this.startOrigin, this.normal);
    // Allow snapping to external endpoint/edge inference along normal!
    const snapPt =
      inf.type === 'endpoint' || inf.type === 'midpoint' || inf.type === 'on_edge'
        ? inf.point
        : axisPt;
    this.currentDist = dot3(sub3(snapPt, this.startOrigin), this.normal);

    ctx.callbacks.onVCBChange('Distancia', formatLength(this.currentDist, ctx.getUnits()));

    const preview = computePushPullPreview(
      ctx.model,
      this.activeFaceId,
      this.currentDist,
      this.copyMode,
      this.analysis
    );
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (preview) {
      ov.previewQuads = preview.sideQuads;
      if (preview.capLoops[0]?.length >= 3) {
        ov.previewLoop = [...preview.capLoops[0], preview.capLoops[0][0]];
        ov.previewColor = preview.throughCut ? '#DC2626' : '#1A73E8';
      }
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  onDoubleClick(ctx: ToolContext, _e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (this.activeFaceId) {
      this.commit(ctx);
      return;
    }
    if (Math.abs(this.lastCommittedDist) < 1e-4) return;
    const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
    if (!hit) return;
    this.activeFaceId = null;
    this.startOrigin = null;
    this.analysis = null;
    executePushPull(ctx.model, hit.faceId, this.lastCommittedDist, false);
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    ctx.clearOverlay();
  }

  private commit(ctx: ToolContext): void {
    if (!this.activeFaceId) return;
    if (Math.abs(this.currentDist) > 1e-4) {
      executePushPull(ctx.model, this.activeFaceId, this.currentDist, this.copyMode);
      this.lastCommittedDist = this.currentDist;
      ctx.callbacks.onModelMutated(true);
      ctx.refreshModelView();
    }
    this.activeFaceId = null;
    this.startOrigin = null;
    this.analysis = null;
    this.copyMode = false;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const val = parseSingleMeasurement(raw, ctx.getUnits());
    if (val === null) return false;
    if (!this.activeFaceId) return false;
    // Preserve drag sign if user types positive distance while dragging in negative or positive direction
    const sign = this.currentDist < -1e-4 && val > 0 ? -1 : 1;
    this.currentDist = val * sign;
    this.commit(ctx);
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.activeFaceId = null;
    this.startOrigin = null;
    this.analysis = null;
    this.hoveredFaceId = null;
    ctx.clearOverlay();
    ctx.refreshModelView(null);
  }
}

export class OffsetTool implements ModelingTool {
  id = 'offset' as const;
  name = 'Equidistancia';
  defaultStatus = 'Haz clic en una cara y arrastra hacia dentro o fuera para crear un contorno equidistante.';
  vcbLabel = 'Distancia';

  private activeFaceId: string | null = null;
  private startPt: Vec3 | null = null;
  private faceCenter: Vec3 | null = null;
  private faceNormal: Vec3 = { x: 0, y: 0, z: 1 };
  private currentDist = 0;

  onPointerDown(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (e.button !== 0) return;
    if (!this.activeFaceId) {
      const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
      if (!hit) return;
      this.activeFaceId = hit.faceId;
      this.startPt = { ...hit.point };
      this.faceCenter = ctx.model.getFaceCentroid(hit.faceId) || hit.point;
      this.faceNormal = normalize3(hit.normal);
      this.currentDist = 0;
      ctx.callbacks.onStatusChange('Arrastra o escribe la distancia de equidistancia + Enter.');
      return;
    }
    this.commit(ctx);
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (!this.activeFaceId || !this.startPt || !this.faceCenter) {
      const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
      ctx.refreshSelectionView(hit ? hit.faceId : null);
      return;
    }

    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
    const plane = { normal: this.faceNormal, d: -dot3(this.faceNormal, this.faceCenter) };
    const hit = rayPlaneIntersect(ray.origin, ray.dir, plane);
    if (!hit) return;

    const rStart = dist3(this.startPt, this.faceCenter);
    const rCur = dist3(hit.point, this.faceCenter);
    // Positive = inward (closer to center), Negative = outward
    this.currentDist = rStart - rCur;
    ctx.callbacks.onVCBChange('Distancia', formatLength(Math.abs(this.currentDist), ctx.getUnits()));

    const loop = computeOffsetLoop3D(ctx.model, this.activeFaceId, this.currentDist);
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (loop && loop.length >= 3) {
      ov.previewLoop = [...loop, loop[0]];
      ov.previewColor = '#1A73E8';
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  private commit(ctx: ToolContext): void {
    if (!this.activeFaceId) return;
    if (Math.abs(this.currentDist) > 1e-4) {
      const res = executeOffset(ctx.model, this.activeFaceId, this.currentDist);
      if (res.success) {
        ctx.callbacks.onModelMutated(true);
        ctx.refreshModelView();
      }
    }
    this.activeFaceId = null;
    this.startPt = null;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.activeFaceId) return false;
    const val = parseSingleMeasurement(raw, ctx.getUnits());
    if (val === null) return false;
    const sign = this.currentDist < 0 && val > 0 ? -1 : 1;
    this.currentDist = val * sign;
    this.commit(ctx);
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.activeFaceId = null;
    this.startPt = null;
    ctx.clearOverlay();
    ctx.refreshModelView(null);
  }
}

/**
 * Segmentos (posiciones originales) de las aristas seleccionadas y de los contornos de las caras
 * seleccionadas, para previsualizar Mover y Rotar. Se calcula una vez por operación: un mapa local
 * vértice-vértice → arista evita recorrer todo el modelo por cada cara (O(caras × aristas)).
 */
function collectPreviewSegments(ctx: ToolContext, selection: SelectionState): [Vec3, Vec3][] {
  const model = ctx.model;
  const edgeIds = new Set<string>(selection.edges);
  if (selection.faces.size > 0) {
    const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const edgeByKey = new Map<string, string>();
    for (const e of model.edges.values()) edgeByKey.set(key(e.v1, e.v2), e.id);
    for (const fId of selection.faces) {
      const f = model.faces.get(fId);
      if (!f) continue;
      for (const loop of [f.outerLoop, ...f.holes]) {
        for (let i = 0; i < loop.length; i++) {
          const eid = edgeByKey.get(key(loop[i], loop[(i + 1) % loop.length]));
          if (eid) edgeIds.add(eid);
        }
      }
    }
  }
  const segments: [Vec3, Vec3][] = [];
  for (const eid of edgeIds) {
    const edge = model.edges.get(eid);
    if (!edge) continue;
    const p1 = model.vertices.get(edge.v1)?.p;
    const p2 = model.vertices.get(edge.v2)?.p;
    if (p1 && p2) segments.push([{ ...p1 }, { ...p2 }]);
  }
  return segments;
}

export class MoveTool implements ModelingTool {
  id = 'move' as const;
  name = 'Mover';
  defaultStatus = 'Haz clic en punto base y luego destino. Pulsa Ctrl para copiar.';
  vcbLabel = 'Distancia';

  private basePt: Vec3 | null = null;
  private lastPt: Vec3 | null = null;
  private tempSel: SelectionState | null = null;
  private copyMode = false;
  /** Aristas a previsualizar, calculadas al fijar el punto base. */
  private previewSegments: [Vec3, Vec3][] = [];

  getAnchor(): Vec3 | null {
    return this.basePt;
  }

  private resolveTargetSelection(ctx: ToolContext, e: PointerEvent, ndcX: number, ndcY: number): SelectionState | null {
    if (ctx.selection.edges.size > 0 || ctx.selection.faces.size > 0) {
      return ctx.selection;
    }
    const rect = ctx.viewport.container.getBoundingClientRect();
    const edgeId = pickEdgeNearScreen(ctx, e.clientX - rect.left, e.clientY - rect.top, ndcX, ndcY, 10);
    if (edgeId) {
      return { edges: new Set([edgeId]), faces: new Set(), guides: new Set() };
    }
    const faceHit = pickFaceAtNDC(ctx, ndcX, ndcY);
    if (faceHit) {
      return { edges: new Set(), faces: new Set([faceHit.faceId]), guides: new Set() };
    }
    return null;
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (e.button !== 0) return;
    if (!this.basePt) {
      const target = this.resolveTargetSelection(ctx, e, ndcX, ndcY);
      if (!target) return;
      this.tempSel = target;
      this.previewSegments = collectPreviewSegments(ctx, target);
      this.basePt = { ...inf.point };
      this.lastPt = { ...inf.point };
      this.copyMode = e.ctrlKey;
      ctx.callbacks.onStatusChange('Haz clic en el destino o escribe distancia + Enter. (Ctrl: copiar)');
      return;
    }

    this.commit(ctx, sub3(inf.point, this.basePt));
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    if (!this.basePt && ctx.axisLock) {
      // Eje bloqueado con las flechas antes del punto base: se muestra por dónde se moverá.
      const dir =
        ctx.axisLock === 'x' ? { x: 1, y: 0, z: 0 } : ctx.axisLock === 'y' ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 };
      const color = ctx.axisLock === 'x' ? '#DC2626' : ctx.axisLock === 'y' ? '#16A34A' : '#2563EB';
      ov.previewEdges.push({
        a: add3(inf.point, scale3(dir, -100)),
        b: add3(inf.point, scale3(dir, 100)),
        color,
        dashed: true,
      });
    }
    if (this.basePt && this.tempSel) {
      this.copyMode = e.ctrlKey || this.copyMode;
      this.lastPt = { ...inf.point };
      const delta = sub3(inf.point, this.basePt);
      ctx.callbacks.onVCBChange('Distancia', formatLength(len3(delta), ctx.getUnits()));
      ov.previewEdges.push({
        a: this.basePt,
        b: inf.point,
        color: inf.type.startsWith('axis') ? inf.color : '#2563EB',
        dashed: true,
      });

      // Preview moved edges
      for (const [p1, p2] of this.previewSegments) {
        ov.previewEdges.push({ a: add3(p1, delta), b: add3(p2, delta), color: '#1A73E8' });
      }
    }
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  private commit(ctx: ToolContext, delta: Vec3): void {
    if (!this.tempSel) return;
    if (len3(delta) > 1e-5) {
      moveEntities(ctx.model, this.tempSel, delta, this.copyMode);
      ctx.callbacks.onModelMutated(true);
      ctx.refreshModelView();
    }
    this.basePt = null;
    this.lastPt = null;
    this.tempSel = null;
    this.previewSegments = [];
    this.copyMode = false;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.basePt || !this.lastPt) return false;
    const val = parseSingleMeasurement(raw, ctx.getUnits());
    if (val === null) return false;
    const dir = normalize3(sub3(this.lastPt, this.basePt));
    if (len3(dir) < 0.5) return false;
    this.commit(ctx, scale3(dir, val));
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.basePt = null;
    this.lastPt = null;
    this.tempSel = null;
    this.previewSegments = [];
    ctx.clearOverlay();
  }
}

export class RotateTool implements ModelingTool {
  id = 'rotate' as const;
  name = 'Rotar';
  defaultStatus =
    'Clic en el centro de giro. Flechas fijan el eje de giro (← Verde, → Rojo, ↑ Azul, ↓ libre). Luego brazo y ángulo.';
  vcbLabel = 'Ángulo';

  /** Tras fijar el centro, el cursor se proyecta sobre el plano de giro. */
  getConstraintPlane(): Plane | null {
    if (!this.center) return null;
    return { normal: this.axis, d: -dot3(this.axis, this.center) };
  }

  private center: Vec3 | null = null;
  private axis: Vec3 = { x: 0, y: 0, z: 1 };
  private startDir: Vec3 | null = null;
  private currentAngleDeg = 0;
  private copyMode = false;
  /** Aristas a previsualizar, calculadas al fijar el brazo de referencia. */
  private previewSegments: [Vec3, Vec3][] = [];

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (ctx.selection.edges.size === 0 && ctx.selection.faces.size === 0) {
      if (inf.faceId) {
        const group = ctx.model.getGroupForEntity({ faceId: inf.faceId });
        if (group) {
          addGroupToSelection(ctx.model, group.id, ctx.selection);
        } else {
          ctx.selection.faces.add(inf.faceId);
          const f = ctx.model.faces.get(inf.faceId);
          if (f) {
            for (const eid of ctx.model.getFaceBoundingEdgeIds(f)) ctx.selection.edges.add(eid);
          }
        }
        ctx.callbacks.onSelectionChanged();
        ctx.refreshModelView();
      } else {
        return;
      }
    }

    if (!this.center) {
      this.center = { ...inf.point };
      this.axis = resolveRotationAxis(ctx, inf);
      this.copyMode = e.ctrlKey;
      ctx.callbacks.onStatusChange('Haz clic para definir el brazo de referencia de rotación.');
      return;
    }

    if (!this.startDir) {
      const d = sub3(inf.point, this.center);
      const proj = sub3(d, scale3(this.axis, dot3(d, this.axis)));
      if (len3(proj) < 1e-4) return;
      this.startDir = normalize3(proj);
      this.previewSegments = collectPreviewSegments(ctx, ctx.selection);
      ctx.callbacks.onStatusChange('Mueve el cursor y haz clic para rotar, o escribe grados + Enter.');
      return;
    }

    this.commit(ctx);
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    // Hasta elegir el brazo de referencia, el eje puede cambiarse con las flechas.
    if (this.center && !this.startDir && ctx.axisLock) this.axis = resolveRotationAxis(ctx, inf);
    const normal = this.center ? this.axis : resolveRotationAxis(ctx, inf);
    const origin = this.center || inf.point;

    let currentDir: Vec3 | undefined;
    if (this.center && this.startDir) {
      this.copyMode = e.ctrlKey || this.copyMode;
      const d = sub3(inf.point, this.center);
      const proj = sub3(d, scale3(this.axis, dot3(d, this.axis)));
      if (len3(proj) > 1e-4) {
        currentDir = normalize3(proj);
        const ortho = normalize3(cross3(this.axis, this.startDir));
        const angRad = Math.atan2(dot3(currentDir, ortho), dot3(currentDir, this.startDir));
        this.currentAngleDeg = (angRad * 180) / Math.PI;
        ctx.callbacks.onVCBChange('Ángulo', `${this.currentAngleDeg.toFixed(1)}°`);
      }
    }

    // Previsualización de la pieza en su posición final, como en Mover.
    if (this.center && this.startDir && Math.abs(this.currentAngleDeg) > 1e-5) {
      const rad = (this.currentAngleDeg * Math.PI) / 180;
      for (const [p1, p2] of this.previewSegments) {
        ov.previewEdges.push({
          a: rotatePointAroundAxis(p1, this.center, this.axis, rad),
          b: rotatePointAroundAxis(p2, this.center, this.axis, rad),
          color: '#1A73E8',
        });
      }
    }

    // Línea discontinua del centro al cursor (sobre el plano de giro), como la de Medir.
    if (this.center) {
      const d = sub3(inf.point, this.center);
      const onPlane = add3(this.center, sub3(d, scale3(this.axis, dot3(d, this.axis))));
      if (dist3(onPlane, this.center) > 1e-4) {
        ov.previewEdges.push({ a: this.center, b: onPlane, color: '#404040', dashed: true });
      }
    }

    ov.protractorRing = {
      origin,
      normal,
      radius: 1.4,
      startDir: this.startDir || undefined,
      currentDir,
      color: worldAxisColor(normal) || undefined,
    };
    ctx.setOverlay(ov);
  }

  onPointerUp(): void {}

  private commit(ctx: ToolContext): void {
    if (!this.center) return;
    const rad = (this.currentAngleDeg * Math.PI) / 180;
    if (Math.abs(rad) > 1e-5) {
      rotateEntities(ctx.model, ctx.selection, this.center, this.axis, rad, this.copyMode);
      ctx.callbacks.onModelMutated(true);
      ctx.refreshModelView();
    }
    this.center = null;
    this.startDir = null;
    this.currentAngleDeg = 0;
    this.previewSegments = [];
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    if (!this.center || !this.startDir) return false;
    const deg = parseFloat(raw.trim().replace(',', '.'));
    if (!Number.isFinite(deg)) return false;
    this.currentAngleDeg = deg;
    this.commit(ctx);
    return true;
  }

  cancel(ctx: ToolContext): void {
    this.center = null;
    this.startDir = null;
    this.previewSegments = [];
    ctx.clearOverlay();
  }
}

export class ScaleTool implements ModelingTool {
  id = 'scale' as const;
  name = 'Escala';
  defaultStatus =
    'Selecciona entidades y arrastra los tiradores verdes para escalar desde el centro (Ctrl: desde el extremo opuesto). Escribe factor + Enter.';
  vcbLabel = 'Escala';

  private activeHandleIdx = -1;
  private hoveredHandleIdx = -1;
  private pivot: Vec3 | null = null;
  private startHandlePos: Vec3 | null = null;
  private bbox: { min: Vec3; max: Vec3 } | null = null;
  private handles: Vec3[] = [];
  private currentFactor = 1;
  /** Ctrl pulsado: el pivote es el punto opuesto al tirador en vez del centro. */
  private fromOpposite = false;
  /** Posiciones originales de los vértices afectados mientras se previsualiza el escalado. */
  private originalPositions: Map<string, Vec3> | null = null;
  private dragBox: { min: Vec3; max: Vec3 } | null = null;

  private rebuildBox(ctx: ToolContext): void {
    const sel =
      ctx.selection.edges.size > 0 || ctx.selection.faces.size > 0
        ? ctx.selection
        : undefined;
    this.bbox = sel ? ctx.model.getBoundingBox(sel) : null;
    this.handles = this.bbox ? ScaleTool.handlesFor(this.bbox) : [];
  }

  private static handlesFor(box: { min: Vec3; max: Vec3 }): Vec3[] {
    const { min, max } = box;
    const xs = [min.x, (min.x + max.x) * 0.5, max.x];
    const ys = [min.y, (min.y + max.y) * 0.5, max.y];
    const zs = [min.z, (min.z + max.z) * 0.5, max.z];
    const handles: Vec3[] = [];
    // 8 corners + 6 face centers
    for (const ix of [0, 2]) {
      for (const iy of [0, 2]) {
        for (const iz of [0, 2]) {
          handles.push({ x: xs[ix], y: ys[iy], z: zs[iz] });
        }
      }
    }
    handles.push(
      { x: xs[0], y: ys[1], z: zs[1] },
      { x: xs[2], y: ys[1], z: zs[1] },
      { x: xs[1], y: ys[0], z: zs[1] },
      { x: xs[1], y: ys[2], z: zs[1] },
      { x: xs[1], y: ys[1], z: zs[0] },
      { x: xs[1], y: ys[1], z: zs[2] }
    );
    return handles;
  }

  activate(ctx: ToolContext): void {
    this.rebuildBox(ctx);
    this.updateOverlay(ctx);
  }

  private updateOverlay(ctx: ToolContext): void {
    const ov = createEmptyOverlay();
    const box = this.dragBox ?? this.bbox;
    if (box) {
      ov.scaleBox = {
        min: box.min,
        max: box.max,
        handles: this.dragBox ? ScaleTool.handlesFor(this.dragBox) : this.handles,
        hoveredHandleIdx: this.activeHandleIdx >= 0 ? this.activeHandleIdx : this.hoveredHandleIdx,
      };
    }
    ctx.setOverlay(ov);
  }

  private boxCenter(): Vec3 | null {
    if (!this.bbox) return null;
    return {
      x: (this.bbox.min.x + this.bbox.max.x) * 0.5,
      y: (this.bbox.min.y + this.bbox.max.y) * 0.5,
      z: (this.bbox.min.z + this.bbox.max.z) * 0.5,
    };
  }

  /** Centro de la caja o, con Ctrl, el punto opuesto al tirador activo. */
  private computePivot(): Vec3 | null {
    const center = this.boxCenter();
    if (!center || !this.startHandlePos) return center;
    if (!this.fromOpposite) return center;
    const h = this.startHandlePos;
    return { x: 2 * center.x - h.x, y: 2 * center.y - h.y, z: 2 * center.z - h.z };
  }

  /** Factores por eje: uniformes en las esquinas, solo el eje del tirador en las caras. */
  private computeFactors(): Vec3 {
    const f = this.currentFactor;
    if (this.activeHandleIdx < 8 || !this.startHandlePos || !this.pivot) return { x: f, y: f, z: f };
    return {
      x: Math.abs(this.startHandlePos.x - this.pivot.x) > 1e-4 ? f : 1,
      y: Math.abs(this.startHandlePos.y - this.pivot.y) > 1e-4 ? f : 1,
      z: Math.abs(this.startHandlePos.z - this.pivot.z) > 1e-4 ? f : 1,
    };
  }

  /** Coloca los vértices en su posición escalada (sin soldar) para ver el resultado en vivo. */
  private applyPreview(ctx: ToolContext): void {
    if (!this.pivot || !this.bbox) return;
    if (!this.originalPositions) {
      this.originalPositions = new Map();
      for (const vid of collectAffectedVertices(ctx.model, ctx.selection)) {
        const v = ctx.model.vertices.get(vid);
        if (v) this.originalPositions.set(vid, { ...v.p });
      }
    }
    const pivot = this.pivot;
    const k = this.computeFactors();
    const sc = (p: Vec3): Vec3 => ({
      x: pivot.x + (p.x - pivot.x) * k.x,
      y: pivot.y + (p.y - pivot.y) * k.y,
      z: pivot.z + (p.z - pivot.z) * k.z,
    });
    for (const [vid, p] of this.originalPositions) {
      const v = ctx.model.vertices.get(vid);
      if (v) v.p = sc(p);
    }
    const a = sc(this.bbox.min);
    const b = sc(this.bbox.max);
    this.dragBox = {
      min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), z: Math.min(a.z, b.z) },
      max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), z: Math.max(a.z, b.z) },
    };
    ctx.refreshModelView();
  }

  /** Devuelve los vértices a su sitio tras la previsualización. */
  private restorePreview(ctx: ToolContext): void {
    if (this.originalPositions) {
      for (const [vid, p] of this.originalPositions) {
        const v = ctx.model.vertices.get(vid);
        if (v) v.p = { ...p };
      }
    }
    this.originalPositions = null;
    this.dragBox = null;
  }

  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult): void {
    if (e.button !== 0) return;
    if (!this.bbox) {
      if (inf.faceId) {
        const conn = ctx.model.getConnectedGeometry({ faceId: inf.faceId });
        ctx.selection.edges = conn.edges;
        ctx.selection.faces = conn.faces;
        ctx.callbacks.onSelectionChanged();
        ctx.refreshModelView();
        this.rebuildBox(ctx);
        this.updateOverlay(ctx);
      }
      return;
    }

    if (this.activeHandleIdx < 0 && this.hoveredHandleIdx >= 0) {
      this.activeHandleIdx = this.hoveredHandleIdx;
      this.startHandlePos = { ...this.handles[this.activeHandleIdx] };
      this.fromOpposite = e.ctrlKey;
      this.pivot = this.computePivot();
      this.currentFactor = 1;
      ctx.callbacks.onStatusChange(
        'Mueve el ratón para escalar y haz clic (o suelta) para terminar. Ctrl: desde el extremo opuesto. Esc: cancelar.'
      );
    } else if (this.activeHandleIdx >= 0) {
      this.commit(ctx);
    }
  }

  onPointerMove(ctx: ToolContext, e: PointerEvent): void {
    if (!this.bbox) {
      this.rebuildBox(ctx);
    }
    const rect = ctx.viewport.container.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const cam = ctx.viewport.cameraController;
    const w = ctx.viewport.container.clientWidth;
    const h = ctx.viewport.container.clientHeight;

    if (this.activeHandleIdx < 0) {
      let best = -1;
      let bestD = 14;
      this.handles.forEach((pt, idx) => {
        const sc = cam.projectToScreen(pt, w, h);
        if (!sc.visible) return;
        const d = Math.hypot(sc.x - sx, sc.y - sy);
        if (d < bestD) {
          bestD = d;
          best = idx;
        }
      });
      this.hoveredHandleIdx = best;
      this.updateOverlay(ctx);
      return;
    }

    if (e.ctrlKey !== this.fromOpposite) {
      this.fromOpposite = e.ctrlKey;
      this.pivot = this.computePivot();
    }

    if (this.pivot && this.startHandlePos) {
      const dir = sub3(this.startHandlePos, this.pivot);
      const baseLen = len3(dir);
      if (baseLen < 1e-4) return;
      const axisDir = normalize3(dir);
      const ndcX = (sx / Math.max(1, w)) * 2 - 1;
      const ndcY = -(sy / Math.max(1, h)) * 2 + 1;
      const ray = cam.rayFromNDC(ndcX, ndcY);
      const pt = projectRayOntoLine(ray.origin, ray.dir, this.pivot, axisDir);
      const curLen = dot3(sub3(pt, this.pivot), axisDir);
      this.currentFactor = Math.max(0.05, curLen / baseLen);
      ctx.callbacks.onVCBChange('Escala', this.currentFactor.toFixed(2));
      this.applyPreview(ctx);
      this.updateOverlay(ctx);
    }
  }

  onPointerUp(ctx: ToolContext): void {
    if (this.activeHandleIdx >= 0 && Math.abs(this.currentFactor - 1) > 0.01) {
      this.commit(ctx);
    }
  }

  private commit(ctx: ToolContext): void {
    if (!this.pivot || !this.startHandlePos) return;
    const factors = this.computeFactors();
    this.restorePreview(ctx);
    if (Math.abs(this.currentFactor - 1) > 1e-6) {
      scaleEntities(ctx.model, ctx.selection, this.pivot, factors);
      ctx.callbacks.onModelMutated(true);
    }
    ctx.refreshModelView();
    this.activeHandleIdx = -1;
    this.pivot = null;
    this.startHandlePos = null;
    this.rebuildBox(ctx);
    this.updateOverlay(ctx);
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const f = parseFloat(raw.trim().replace(',', '.'));
    if (!Number.isFinite(f) || f <= 0.01) return false;
    this.currentFactor = f;
    if (this.pivot) {
      this.commit(ctx);
      return true;
    }
    const sel =
      ctx.selection.edges.size > 0 || ctx.selection.faces.size > 0 ? ctx.selection : undefined;
    const box = ctx.model.getBoundingBox(sel);
    if (!box) return false;
    const center = {
      x: (box.min.x + box.max.x) * 0.5,
      y: (box.min.y + box.max.y) * 0.5,
      z: (box.min.z + box.max.z) * 0.5,
    };
    scaleEntities(ctx.model, sel || { edges: new Set(), faces: new Set(ctx.model.faces.keys()), guides: new Set() }, center, { x: f, y: f, z: f });
    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
    this.rebuildBox(ctx);
    this.updateOverlay(ctx);
    return true;
  }

  cancel(ctx: ToolContext): void {
    const wasDragging = this.activeHandleIdx >= 0;
    const wasPreviewing = this.originalPositions !== null;
    this.restorePreview(ctx);
    if (wasPreviewing) ctx.refreshModelView();
    this.activeHandleIdx = -1;
    this.pivot = null;
    this.startHandlePos = null;
    this.currentFactor = 1;
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    ctx.callbacks.onStatusChange(this.defaultStatus);
    // Esc a mitad de escalado: se deshace la previsualización y los tiradores siguen visibles.
    if (wasDragging) this.updateOverlay(ctx);
    else ctx.clearOverlay();
  }

  beforeModelReplace(ctx: ToolContext): void {
    // Un escalado a medias no debe quedar guardado en la pila de rehacer.
    this.restorePreview(ctx);
    this.activeHandleIdx = -1;
    this.hoveredHandleIdx = -1;
    this.pivot = null;
    this.startHandlePos = null;
    this.currentFactor = 1;
  }

  afterModelReplace(ctx: ToolContext): void {
    // La selección se ha vaciado: los tiradores se recalculan (y desaparecen si no queda nada).
    this.rebuildBox(ctx);
    this.updateOverlay(ctx);
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  deactivate(ctx: ToolContext): void {
    const wasPreviewing = this.originalPositions !== null;
    this.restorePreview(ctx);
    if (wasPreviewing) ctx.refreshModelView();
    this.activeHandleIdx = -1;
    this.pivot = null;
    this.startHandlePos = null;
    ctx.clearOverlay();
  }
}


export class PaintTool implements ModelingTool {
  id = 'paint' as const;
  name = 'Pintar';
  defaultStatus = 'Haz clic en una cara para aplicar el material activo. Alt+Clic: cuentagotas. Shift: pintar caras iguales.';
  vcbLabel = 'Medidas';

  onPointerDown(ctx: ToolContext, e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    if (e.button !== 0) return;
    const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
    if (!hit) return;
    const face = ctx.model.faces.get(hit.faceId);
    if (!face) return;

    if (e.altKey) {
      ctx.callbacks.onMaterialPicked(face.frontMaterial);
      return;
    }

    if (e.shiftKey) {
      const oldMat = face.frontMaterial;
      for (const f of ctx.model.faces.values()) {
        if (f.frontMaterial === oldMat) {
          f.frontMaterial = ctx.activeMaterialId;
        }
      }
    } else {
      face.frontMaterial = ctx.activeMaterialId;
    }

    ctx.callbacks.onModelMutated(true);
    ctx.refreshModelView();
  }

  onPointerMove(ctx: ToolContext, _e: PointerEvent, _inf: InferenceResult, ndcX: number, ndcY: number): void {
    const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
    ctx.refreshSelectionView(hit ? hit.faceId : null);
  }

  onPointerUp(): void {}

  deactivate(ctx: ToolContext): void {
    ctx.refreshModelView(null);
  }
}
