import { BRepModel } from '../../engine/model';
import { runInference } from '../../engine/inference';
import {
  AxisLock,
  InferenceResult,
  SelectionState,
  ToolId,
  UnitType,
  ViewStyleState,
} from '../../engine/types';
import { ViewportManager, OverlayState } from '../ViewportManager';
import {
  ModelingTool,
  ToolCallbacks,
  ToolContext,
  createEmptyOverlay,
  pickDimensionNearScreen,
  pickEdgeNearScreen,
  pickFaceAtNDC,
  pickGuideNearScreen,
  pickOrbitFocusPoint,
} from './ToolContext';
import { SelectTool } from './SelectTool';
import { ArcTool, CircleTool, LineTool, RectangleTool } from './DrawTools';
import {
  EraserTool,
  MoveTool,
  OffsetTool,
  PaintTool,
  PushPullTool,
  RotateTool,
  ScaleTool,
} from './ModifyTools';
import {
  DimensionTool,
  OrbitTool,
  PanTool,
  ProtractorTool,
  TapeTool,
  ZoomTool,
} from './MeasureTools';
import { ChamferTool } from './ChamferTool';
import { RevolveTool } from './RevolveTool';
import { CutTool } from './CutTool';
import { JointTool } from './JointTool';
import type { JointSettings } from '../../engine/joints';
import { getToolCursor } from '../../ui/toolCursors';

export class ToolManager {
  private tools = new Map<ToolId, ModelingTool>();
  private activeTool: ModelingTool;
  private ctx: ToolContext;

  private middleDragging = false;
  private lastPointerMove: PointerEvent | null = null;
  private middleLastX = 0;
  private middleLastY = 0;
  /** Arrastre con botón derecho: desplaza la vista; si apenas se mueve, se abre el menú contextual. */
  private rightDragging = false;
  private rightStartX = 0;
  private rightStartY = 0;
  private rightLastX = 0;
  private rightLastY = 0;
  private rightPanned = false;
  private suppressContextMenu = false;
  private lastClickTime = 0;
  private clickCount = 0;

  constructor(
    model: BRepModel,
    selection: SelectionState,
    viewport: ViewportManager,
    style: ViewStyleState,
    getUnits: () => UnitType,
    callbacks: ToolCallbacks
  ) {
    const list: ModelingTool[] = [
      new SelectTool(),
      new EraserTool(),
      new LineTool(),
      new RectangleTool(),
      new PushPullTool(),
      new MoveTool(),
      new RotateTool(),
      new ScaleTool(),
      new PanTool(),
      new OrbitTool(),
      new PaintTool(),
      new TapeTool(),
      new CircleTool(24, 'circle', 'Círculo'),
      new CircleTool(6, 'polygon', 'Polígono'),
      new ZoomTool(),
      new ProtractorTool(),
      new ArcTool(),
      new OffsetTool(),
      new DimensionTool(),
      new ChamferTool('flat'),
      new ChamferTool('round'),
      new RevolveTool(),
      new CutTool(),
      new JointTool(),
    ];
    for (const t of list) this.tools.set(t.id, t);

    this.activeTool = this.tools.get('select')!;

    this.ctx = {
      model,
      selection,
      viewport,
      style,
      activeMaterialId: 'col_cream',
      axisLock: null,
      callbacks,
      getUnits,
      refreshModelView: (hoveredFaceId = null) => {
        viewport.rebuildModel(this.ctx.model, this.ctx.selection, this.ctx.style, hoveredFaceId);
      },
      refreshSelectionView: (hoveredFaceId = null) => {
        viewport.rebuildModel(this.ctx.model, this.ctx.selection, this.ctx.style, hoveredFaceId, {
          geometryUnchanged: true,
        });
      },
      setOverlay: (ov: OverlayState) => viewport.updateOverlay(ov),
      clearOverlay: () => viewport.updateOverlay(createEmptyOverlay()),
    };

    this.attachEvents();
    this.applyCursor();
  }

  private applyCursor(override?: ToolId): void {
    this.ctx.viewport.renderer.domElement.style.cursor = getToolCursor(override ?? this.activeTool.id);
  }

  getActiveToolId(): ToolId {
    return this.activeTool.id;
  }

  setTool(id: ToolId): void {
    const next = this.tools.get(id);
    if (!next) return;
    if (this.activeTool.deactivate) this.activeTool.deactivate(this.ctx);
    this.ctx.axisLock = null;
    this.ctx.clearOverlay();
    this.ctx.callbacks.onInferenceTooltip(null);
    this.activeTool = next;
    if (this.activeTool.activate) this.activeTool.activate(this.ctx);
    this.applyCursor();
    this.ctx.callbacks.onVCBChange(this.activeTool.vcbLabel, '');
    this.ctx.callbacks.onStatusChange(this.activeTool.defaultStatus);
  }

  setActiveMaterial(matId: string): void {
    this.ctx.activeMaterialId = matId;
  }

  /** Actualiza las medidas de la herramienta Unión y refresca su previsualización. */
  setJointSettings(settings: JointSettings): void {
    const joint = this.tools.get('joint') as JointTool | undefined;
    if (!joint) return;
    joint.setSettings(settings);
    if (this.activeTool.id === 'joint') this.repeatLastPointerMove();
  }

  private repeatLastPointerMove(): void {
    const e = this.lastPointerMove;
    if (!e) return;
    const { ndcX, ndcY } = this.getNDC(e);
    this.activeTool.onPointerMove(this.ctx, e, this.computeInference(ndcX, ndcY), ndcX, ndcY);
  }

  setStyle(style: ViewStyleState): void {
    this.ctx.style = { ...style };
    this.ctx.refreshModelView();
  }

  submitVCB(raw: string): boolean {
    if (this.activeTool.onVCBSubmit) {
      return this.activeTool.onVCBSubmit(this.ctx, raw);
    }
    return false;
  }

  /** Enter sin medida escrita: la herramienta activa puede confirmar su operación. */
  confirmCurrent(): boolean {
    return this.activeTool.onEnter ? this.activeTool.onEnter(this.ctx) : false;
  }

  toggleAxisLock(axis: AxisLock): void {
    this.ctx.axisLock = this.ctx.axisLock === axis ? null : axis;
    const names = { x: 'Eje Rojo (X)', y: 'Eje Verde (Y)', z: 'Eje Azul (Z)' };
    if (this.ctx.axisLock) {
      this.ctx.callbacks.onStatusChange(`Bloqueado en ${names[this.ctx.axisLock]}`);
    } else {
      this.ctx.callbacks.onStatusChange(this.activeTool.defaultStatus);
    }
    // Repetir el último movimiento para que la previsualización refleje el bloqueo sin mover el ratón.
    this.repeatLastPointerMove();
  }

  /** Llamar antes de que deshacer/rehacer sustituya el modelo. */
  beforeModelReplace(): void {
    this.activeTool.beforeModelReplace?.(this.ctx);
  }

  /** Llamar después de sustituir el modelo y vaciar la selección. */
  afterModelReplace(): void {
    this.activeTool.afterModelReplace?.(this.ctx);
  }

  cancelCurrent(): void {
    this.ctx.axisLock = null;
    if (this.activeTool.cancel) this.activeTool.cancel(this.ctx);
    this.ctx.callbacks.onInferenceTooltip(null);
  }

  private getNDC(e: MouseEvent): { ndcX: number; ndcY: number; sx: number; sy: number } {
    const rect = this.ctx.viewport.container.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const ndcX = (sx / Math.max(1, rect.width)) * 2 - 1;
    const ndcY = -(sy / Math.max(1, rect.height)) * 2 + 1;
    return { ndcX, ndcY, sx, sy };
  }

  private computeInference(ndcX: number, ndcY: number): InferenceResult {
    const w = this.ctx.viewport.container.clientWidth;
    const h = this.ctx.viewport.container.clientHeight;
    const anchor = this.activeTool.getAnchor ? this.activeTool.getAnchor(this.ctx) : null;
    const refDir = this.activeTool.getReferenceDir ? this.activeTool.getReferenceDir(this.ctx) : null;
    const constraintPlane = this.activeTool.getConstraintPlane ? this.activeTool.getConstraintPlane(this.ctx) : null;
    return runInference(ndcX, ndcY, w, h, this.ctx.viewport.cameraController, this.ctx.model, {
      anchor,
      axisLock: this.ctx.axisLock,
      referenceDir: refDir,
      constraintPlane,
    });
  }

  private attachEvents(): void {
    const el = this.ctx.viewport.renderer.domElement;

    el.addEventListener('pointerdown', (e) => {
      if (document.activeElement instanceof HTMLElement && document.activeElement !== el) {
        document.activeElement.blur();
      }
      if (e.button === 1) {
        e.preventDefault();
        this.middleDragging = true;
        this.middleLastX = e.clientX;
        this.middleLastY = e.clientY;
        el.setPointerCapture(e.pointerId);
        this.applyCursor(e.shiftKey ? 'pan' : 'orbit');
        if (!e.shiftKey) {
          const { ndcX, ndcY } = this.getNDC(e);
          const focus = pickOrbitFocusPoint(this.ctx, ndcX, ndcY);
          if (focus) this.ctx.viewport.cameraController.focusOrbitDepth(focus);
        }
        return;
      }
      if (e.button === 2) {
        this.rightDragging = true;
        this.rightPanned = false;
        this.suppressContextMenu = false;
        this.rightStartX = this.rightLastX = e.clientX;
        this.rightStartY = this.rightLastY = e.clientY;
        el.setPointerCapture(e.pointerId);
        return;
      }

      const { ndcX, ndcY } = this.getNDC(e);
      const inf = this.computeInference(ndcX, ndcY);

      const now = performance.now();
      if (now - this.lastClickTime < 340) {
        this.clickCount += 1;
      } else {
        this.clickCount = 1;
      }
      this.lastClickTime = now;

      if (this.clickCount === 3 && this.activeTool.onTripleClick) {
        this.activeTool.onTripleClick(this.ctx, e, inf, ndcX, ndcY);
        return;
      }
      if (this.clickCount === 2 && this.activeTool.onDoubleClick) {
        this.activeTool.onDoubleClick(this.ctx, e, inf, ndcX, ndcY);
        return;
      }

      this.activeTool.onPointerDown(this.ctx, e, inf, ndcX, ndcY);
    });

    el.addEventListener('pointermove', (e) => {
      if (this.middleDragging) {
        const dx = e.clientX - this.middleLastX;
        const dy = e.clientY - this.middleLastY;
        this.middleLastX = e.clientX;
        this.middleLastY = e.clientY;
        if (e.shiftKey) {
          this.ctx.viewport.cameraController.pan(dx, dy, this.ctx.viewport.container.clientHeight);
        } else {
          this.ctx.viewport.cameraController.orbit(dx, dy);
        }
        return;
      }
      if (this.rightDragging) {
        if (!this.rightPanned) {
          const tx = e.clientX - this.rightStartX;
          const ty = e.clientY - this.rightStartY;
          if (tx * tx + ty * ty < 16) return; // umbral de 4 px antes de empezar a desplazar
          this.rightPanned = true;
          this.applyCursor('pan');
        }
        const dx = e.clientX - this.rightLastX;
        const dy = e.clientY - this.rightLastY;
        this.rightLastX = e.clientX;
        this.rightLastY = e.clientY;
        this.ctx.viewport.cameraController.pan(dx, dy, this.ctx.viewport.container.clientHeight);
        return;
      }

      this.lastPointerMove = e;
      const { ndcX, ndcY, sx, sy } = this.getNDC(e);
      const inf = this.computeInference(ndcX, ndcY);

      if (
        inf.label &&
        this.activeTool.id !== 'select' &&
        this.activeTool.id !== 'orbit' &&
        this.activeTool.id !== 'pan' &&
        this.activeTool.id !== 'zoom'
      ) {
        this.ctx.callbacks.onInferenceTooltip({ x: sx, y: sy, label: inf.label, color: inf.color });
      } else {
        this.ctx.callbacks.onInferenceTooltip(null);
      }

      this.activeTool.onPointerMove(this.ctx, e, inf, ndcX, ndcY);
    });

    el.addEventListener('pointerup', (e) => {
      if (e.button === 1 && this.middleDragging) {
        this.middleDragging = false;
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        this.applyCursor();
        return;
      }
      if (e.button === 2 && this.rightDragging) {
        this.rightDragging = false;
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        if (this.rightPanned) {
          this.suppressContextMenu = true; // el contextmenu llega justo después del pointerup
          this.applyCursor();
        }
        return;
      }
      const { ndcX, ndcY } = this.getNDC(e);
      const inf = this.computeInference(ndcX, ndcY);
      this.activeTool.onPointerUp(this.ctx, e, inf, ndcX, ndcY);
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const { ndcX, ndcY } = this.getNDC(e);
        const hit = pickFaceAtNDC(this.ctx, ndcX, ndcY);
        this.ctx.viewport.cameraController.zoom(e.deltaY, ndcX, ndcY, hit?.point ?? null);
      },
      { passive: false }
    );

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.suppressContextMenu) {
        this.suppressContextMenu = false;
        return;
      }
      const { ndcX, ndcY, sx, sy } = this.getNDC(e);
      const edgeId = pickEdgeNearScreen(this.ctx, sx, sy, ndcX, ndcY, 10) || undefined;
      const guideId = edgeId ? undefined : pickGuideNearScreen(this.ctx, sx, sy, ndcX, ndcY, 11) || undefined;
      const dimensionId =
        edgeId || guideId ? undefined : pickDimensionNearScreen(this.ctx, sx, sy, ndcX, ndcY, 10) || undefined;
      const faceHit = edgeId || guideId || dimensionId ? null : pickFaceAtNDC(this.ctx, ndcX, ndcY);
      this.ctx.callbacks.onContextMenu({
        x: e.clientX,
        y: e.clientY,
        edgeId,
        guideId,
        dimensionId,
        faceId: faceHit?.faceId,
      });
    });
  }
}
