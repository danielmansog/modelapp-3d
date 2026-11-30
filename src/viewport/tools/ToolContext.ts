import { BRepModel } from '../../engine/model';
import {
  AxisLock,
  InferenceResult,
  Plane,
  SelectionState,
  ToolId,
  UnitType,
  Vec3,
  ViewStyleState,
} from '../../engine/types';
import type { JointSettings } from '../../engine/joints';
import { ViewportManager, OverlayState } from '../ViewportManager';
import { add3, closestRayToSegment, dot3, normalize3, scale3, viewAlignedAxisNormal } from '../../engine/math';
import { clearSelection } from '../../engine/groups';
import { pickFaceAlongRay } from '../../engine/inference';
import { ScreenPoint, VertexScreenCache } from '../../engine/screenCache';

export { clearSelection };

/**
 * Eje de giro de Rotar y del Transportador: el bloqueado con las flechas (← verde, → rojo,
 * ↑ azul); si el cursor está en el interior de una cara, su normal (también en un punto de
 * una guía o en una intersección de guías que quede sobre esa cara); en cualquier otro caso
 * (vértice, arista, eje, vacío), la del plano de ejes que se ve más de frente.
 */
export function resolveRotationAxis(ctx: ToolContext, inf: InferenceResult): Vec3 {
  const lock = ctx.axisLock;
  if (lock === 'x') return { x: 1, y: 0, z: 0 };
  if (lock === 'y') return { x: 0, y: 1, z: 0 };
  if (lock === 'z') return { x: 0, y: 0, z: 1 };
  if (inf.type === 'on_face' && inf.normal) return normalize3(inf.normal);
  if ((inf.type === 'intersection' || inf.type === 'guide') && inf.faceId && inf.normal) {
    const face = ctx.model.faces.get(inf.faceId);
    const plane = face ? ctx.model.getFacePlane(face) : null;
    if (plane && Math.abs(dot3(plane.normal, inf.point) + plane.d) < 1e-3) {
      return normalize3(inf.normal);
    }
  }
  return viewAlignedAxisNormal(ctx.viewport.cameraController.rayFromNDC(0, 0).dir);
}

/**
 * Color del eje del mundo al que está alineada una dirección (la normal del plano de
 * giro), o null si el plano no coincide con ninguno de los ejes rojo, verde o azul.
 */
export function worldAxisColor(dir: Vec3): string | null {
  const d = normalize3(dir);
  if (Math.abs(d.x) > 0.999) return '#DC2626';
  if (Math.abs(d.y) > 0.999) return '#16A34A';
  if (Math.abs(d.z) > 0.999) return '#2563EB';
  return null;
}

export interface MarqueeRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  crossing: boolean;
}

export interface ToolCallbacks {
  onModelMutated: (pushUndo?: boolean) => void;
  onSelectionChanged: () => void;
  onVCBChange: (label: string, value: string) => void;
  onStatusChange: (text: string) => void;
  onInferenceTooltip: (info: { x: number; y: number; label: string; color: string } | null) => void;
  onMarqueeChange: (rect: MarqueeRect | null) => void;
  onMaterialPicked: (matId: string) => void;
  /** La herramienta Unión ha cambiado sus medidas (p. ej. desde el VCB). */
  onJointSettingsChanged: (settings: JointSettings) => void;
  onToolRequest: (toolId: ToolId) => void;
  onContextMenu: (info: {
    x: number;
    y: number;
    faceId?: string;
    edgeId?: string;
    guideId?: string;
    dimensionId?: string;
  }) => void;
}

export interface ToolContext {
  model: BRepModel;
  selection: SelectionState;
  viewport: ViewportManager;
  style: ViewStyleState;
  activeMaterialId: string;
  axisLock: AxisLock;
  callbacks: ToolCallbacks;
  getUnits(): UnitType;
  refreshModelView(hoveredFaceId?: string | null): void;
  /** Like refreshModelView, for changes that touch only selection/hover (never geometry). */
  refreshSelectionView(hoveredFaceId?: string | null): void;
  setOverlay(overlay: OverlayState): void;
  clearOverlay(): void;
}

export interface ModelingTool {
  id: ToolId;
  name: string;
  defaultStatus: string;
  vcbLabel: string;
  activate?(ctx: ToolContext): void;
  deactivate?(ctx: ToolContext): void;
  onPointerDown(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void;
  onPointerMove(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void;
  onPointerUp(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void;
  onDoubleClick?(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void;
  onTripleClick?(ctx: ToolContext, e: PointerEvent, inf: InferenceResult, ndcX: number, ndcY: number): void;
  onKeyDown?(ctx: ToolContext, e: KeyboardEvent): boolean;
  onVCBSubmit?(ctx: ToolContext, raw: string): boolean;
  /** Enter sin una medida a medio escribir (aplicar la operación actual). */
  onEnter?(ctx: ToolContext): boolean;
  cancel?(ctx: ToolContext): void;
  /** Antes de que deshacer/rehacer sustituya el modelo: devolver la geometría previsualizada. */
  beforeModelReplace?(ctx: ToolContext): void;
  /** Tras sustituir el modelo (y vaciar la selección): rehacer el estado que depende de él. */
  afterModelReplace?(ctx: ToolContext): void;
  getAnchor?(ctx: ToolContext): Vec3 | null;
  getReferenceDir?(ctx: ToolContext): Vec3 | null;
  getConstraintPlane?(ctx: ToolContext): Plane | null;
}

export function pickEdgeNearScreen(
  ctx: ToolContext,
  screenX: number,
  screenY: number,
  ndcX: number,
  ndcY: number,
  maxPx = 10
): string | null {
  const cam = ctx.viewport.cameraController;
  const w = ctx.viewport.container.clientWidth;
  const h = ctx.viewport.container.clientHeight;
  const ray = cam.rayFromNDC(ndcX, ndcY);

  let bestId: string | null = null;
  let bestDist = maxPx;
  if (ctx.model.edges.size === 0) return null;

  const project = cam.createScreenProjector(w, h);
  const cache = new VertexScreenCache(ctx.model, project);
  const s: ScreenPoint = { x: 0, y: 0, visible: false };

  for (const edge of ctx.model.edges.values()) {
    if (!cache.segmentMayBeNear(edge.v1, edge.v2, screenX, screenY, maxPx)) continue;
    const p1 = ctx.model.vertices.get(edge.v1)?.p;
    const p2 = ctx.model.vertices.get(edge.v2)?.p;
    if (!p1 || !p2) continue;
    const c = closestRayToSegment(ray.origin, ray.dir, p1, p2);
    project(c.segPoint, s);
    if (!s.visible) continue;
    const d = Math.hypot(s.x - screenX, s.y - screenY);
    if (d <= bestDist) {
      bestDist = d;
      bestId = edge.id;
    }
  }
  return bestId;
}

export function pickGuideNearScreen(
  ctx: ToolContext,
  screenX: number,
  screenY: number,
  ndcX: number,
  ndcY: number,
  maxPx = 11
): string | null {
  const cam = ctx.viewport.cameraController;
  const w = ctx.viewport.container.clientWidth;
  const h = ctx.viewport.container.clientHeight;
  const ray = cam.rayFromNDC(ndcX, ndcY);

  let bestId: string | null = null;
  let bestDist = maxPx;

  for (const g of ctx.model.guides.values()) {
    const start = g.finiteEnd ? g.origin : add3(g.origin, scale3(g.dir, -800));
    const end = g.finiteEnd || add3(g.origin, scale3(g.dir, 800));
    const c = closestRayToSegment(ray.origin, ray.dir, start, end);
    const s = cam.projectToScreen(c.segPoint, w, h);
    if (s.visible) {
      const d = Math.hypot(s.x - screenX, s.y - screenY);
      if (d <= bestDist) {
        bestDist = d;
        bestId = g.id;
      }
    }
    if (g.finiteEnd) {
      const sEnd = cam.projectToScreen(g.finiteEnd, w, h);
      if (sEnd.visible) {
        const dEnd = Math.hypot(sEnd.x - screenX, sEnd.y - screenY);
        if (dEnd <= bestDist) {
          bestDist = dEnd;
          bestId = g.id;
        }
      }
    }
  }
  return bestId;
}

export function pickDimensionNearScreen(
  ctx: ToolContext,
  screenX: number,
  screenY: number,
  ndcX: number,
  ndcY: number,
  maxPx = 10
): string | null {
  const cam = ctx.viewport.cameraController;
  const w = ctx.viewport.container.clientWidth;
  const h = ctx.viewport.container.clientHeight;
  const ray = cam.rayFromNDC(ndcX, ndcY);

  let bestId: string | null = null;
  let bestDist = maxPx;

  for (const dim of ctx.model.dimensions.values()) {
    const p1o = add3(dim.p1, dim.offset);
    const p2o = add3(dim.p2, dim.offset);
    const segs: [Vec3, Vec3][] = [
      [dim.p1, p1o],
      [p1o, p2o],
      [dim.p2, p2o],
    ];
    for (const [a, b] of segs) {
      const c = closestRayToSegment(ray.origin, ray.dir, a, b);
      const s = cam.projectToScreen(c.segPoint, w, h);
      if (!s.visible) continue;
      const d = Math.hypot(s.x - screenX, s.y - screenY);
      if (d <= bestDist) {
        bestDist = d;
        bestId = dim.id;
      }
    }
  }
  return bestId;
}

export function pickFaceAtNDC(
  ctx: ToolContext,
  ndcX: number,
  ndcY: number
): { faceId: string; point: Vec3; normal: Vec3 } | null {
  const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
  const hit = pickFaceAlongRay(ray.origin, ray.dir, ctx.model);
  if (!hit) return null;
  return { faceId: hit.faceId, point: hit.point, normal: hit.normal };
}

/**
 * Punto de referencia para el pivote de órbita: la cara bajo el cursor si la hay;
 * si no, el centro del objeto seleccionado o, en su defecto, el de todo el modelo.
 * Así los objetos pequeños (o alejados del target) giran alrededor de su profundidad
 * real en lugar de hacerlo alrededor de un punto lejano que los saca de la vista.
 */
export function pickOrbitFocusPoint(
  ctx: ToolContext,
  ndcX: number,
  ndcY: number
): Vec3 | null {
  const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
  if (hit) return hit.point;

  const hasSelection =
    ctx.selection.edges.size > 0 || ctx.selection.faces.size > 0;
  const bbox = ctx.model.getBoundingBox(hasSelection ? ctx.selection : undefined);
  if (!bbox) return null;
  return {
    x: (bbox.min.x + bbox.max.x) * 0.5,
    y: (bbox.min.y + bbox.max.y) * 0.5,
    z: (bbox.min.z + bbox.max.z) * 0.5,
  };
}

export function createEmptyOverlay(): OverlayState {
  return {
    inference: null,
    previewEdges: [],
    previewQuads: [],
    previewLoop: null,
    previewColor: '#111111',
    hoveredFaceId: null,
    hoveredEdgeId: null,
  };
}
