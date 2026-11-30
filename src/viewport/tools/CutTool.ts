import { InferenceResult, Vec3 } from '../../engine/types';
import {
  DEFAULT_CUT_GAP,
  cutGroupsByPlane,
} from '../../engine/planeCut';
import {
  add3,
  dot3,
  len3,
  normalize3,
  parseSingleMeasurement,
  planeBasis,
  projectTo2D,
  scale3,
  sub3,
} from '../../engine/math';
import { addGroupToSelection, clearSelection, getSelectedGroupIds } from '../../engine/groups';
import { ModelingTool, ToolContext, createEmptyOverlay, resolveRotationAxis } from './ToolContext';

type Stage = 'pick' | 'position';

const PLANE_COLOR = '#2563EB';
const PICKED_COLOR = '#F59E0B';

interface BBox3 {
  min: Vec3;
  max: Vec3;
}

/**
 * Corta objetos cerrados por un plano orientado como la cara bajo el cursor (o fijado a
 * X/Y/Z con las flechas). El primer clic fija el punto; el VCB permite desplazar el plano
 * a lo largo de la normal y elegir la separación entre las dos mitades.
 */
export class CutTool implements ModelingTool {
  id = 'cut' as const;
  name = 'Cortar por plano';
  defaultStatus =
    'Pasa el cursor por una cara para orientar el plano (flechas: X/Y/Z) y haz clic para fijarlo.';
  vcbLabel = 'Desplazamiento';

  private stage: Stage = 'pick';
  private basePoint: Vec3 | null = null;
  private normal: Vec3 = { x: 0, y: 0, z: 1 };
  private displacement = 0;
  private gap = DEFAULT_CUT_GAP;
  /** Objetos seleccionados al activar la herramienta; se vacía tras un corte. */
  private selectedIds: string[] = [];
  /** Objetos que se cortarán, fijados con el primer clic. */
  private targetIds: string[] = [];

  activate(ctx: ToolContext): void {
    this.stage = 'pick';
    this.basePoint = null;
    this.displacement = 0;
    this.selectedIds = Array.from(getSelectedGroupIds(ctx.model, ctx.selection));
    this.targetIds = [];
    ctx.clearOverlay();
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
    ctx.callbacks.onStatusChange(this.defaultStatus);
  }

  private groupBBox(model: ToolContext['model'], groupIds: string[]): BBox3 | null {
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    const seen = new Set<string>();
    for (const groupId of groupIds) {
      const group = model.groups.get(groupId);
      if (!group) continue;
      for (const faceId of group.faceIds) {
        const face = model.faces.get(faceId);
        if (!face) continue;
        for (const loop of [face.outerLoop, ...face.holes]) {
          for (const vid of loop) {
            if (seen.has(vid)) continue;
            seen.add(vid);
            const p = model.vertices.get(vid)?.p;
            if (!p) continue;
            if (p.x < min.x) min.x = p.x;
            if (p.y < min.y) min.y = p.y;
            if (p.z < min.z) min.z = p.z;
            if (p.x > max.x) max.x = p.x;
            if (p.y > max.y) max.y = p.y;
            if (p.z > max.z) max.z = p.z;
          }
        }
      }
    }
    return Number.isFinite(min.x) ? { min, max } : null;
  }

  /**
   * Con el plano fijado, los objetos elegidos en el primer clic. Antes: el objeto bajo el
   * cursor si no está en la selección (manda lo que se señala); si está o no hay ninguno,
   * los objetos seleccionados al activar la herramienta.
   */
  private targets(ctx: ToolContext, inf: InferenceResult): string[] {
    if (this.stage === 'position') return this.targetIds;
    const selected = this.selectedIds.filter((id) => ctx.model.groups.has(id));
    const hovered = inf.faceId ? ctx.model.getGroupForEntity({ faceId: inf.faceId }) : null;
    if (hovered && !selected.includes(hovered.id)) return [hovered.id];
    return selected;
  }

  private planePoint(): Vec3 | null {
    if (!this.basePoint) return null;
    return add3(this.basePoint, scale3(this.normal, this.displacement));
  }

  private planeBasisPoints(): { origin: Vec3; u: Vec3; v: Vec3 } | null {
    const origin = this.planePoint();
    if (!origin) return null;
    const basis = planeBasis(this.normal);
    return { origin, u: basis.u, v: basis.v };
  }

  /** Rectángulo del plano recortado al bbox de los objetos que se van a cortar. */
  private planeRectangle(ctx: ToolContext, targetIds: string[]): [Vec3, Vec3, Vec3, Vec3] | null {
    const basis = this.planeBasisPoints();
    if (!basis || len3(this.normal) < 0.5) return null;
    const bbox = this.groupBBox(ctx.model, targetIds);
    if (!bbox) return null;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const x of [bbox.min.x, bbox.max.x]) {
      for (const y of [bbox.min.y, bbox.max.y]) {
        for (const z of [bbox.min.z, bbox.max.z]) {
          const p2 = projectTo2D({ x, y, z }, basis.origin, basis.u, basis.v);
          if (p2.x < minU) minU = p2.x;
          if (p2.x > maxU) maxU = p2.x;
          if (p2.y < minV) minV = p2.y;
          if (p2.y > maxV) maxV = p2.y;
        }
      }
    }
    const at = (u: number, v: number) =>
      add3(basis.origin, add3(scale3(basis.u, u), scale3(basis.v, v)));
    return [at(minU, minV), at(maxU, minV), at(maxU, maxV), at(minU, maxV)];
  }

  private showPreview(ctx: ToolContext, inf: InferenceResult): void {
    const ov = createEmptyOverlay();
    ov.inference = inf;
    const targets = this.targets(ctx, inf);

    if (this.stage === 'pick') {
      // Plano provisional en el punto del cursor, orientado por la cara o por el bloqueo.
      const normal = resolveRotationAxis(ctx, inf);
      if (len3(normal) > 0.5) {
        const basis = planeBasis(normal);
        const bbox = this.groupBBox(ctx.model, targets);
        if (bbox) {
          let minU = Infinity;
          let maxU = -Infinity;
          let minV = Infinity;
          let maxV = -Infinity;
          for (const x of [bbox.min.x, bbox.max.x]) {
            for (const y of [bbox.min.y, bbox.max.y]) {
              for (const z of [bbox.min.z, bbox.max.z]) {
                const p2 = projectTo2D({ x, y, z }, inf.point, basis.u, basis.v);
                if (p2.x < minU) minU = p2.x;
                if (p2.x > maxU) maxU = p2.x;
                if (p2.y < minV) minV = p2.y;
                if (p2.y > maxV) maxV = p2.y;
              }
            }
          }
          const at = (u: number, v: number) =>
            add3(inf.point, add3(scale3(basis.u, u), scale3(basis.v, v)));
          const rect = [at(minU, minV), at(maxU, minV), at(maxU, maxV), at(minU, maxV)];
          for (let i = 0; i < 4; i++) {
            ov.previewEdges.push({
              a: rect[i],
              b: rect[(i + 1) % 4],
              color: PLANE_COLOR,
              dashed: true,
            });
          }
        }
        ov.previewEdges.push({
          a: inf.point,
          b: add3(inf.point, scale3(normal, 0.1)),
          color: PLANE_COLOR,
          dashed: true,
        });
      }
    } else {
      // El plano ya está fijado: si las flechas cambian su orientación, gira sobre el punto.
      if (ctx.axisLock) this.normal = resolveRotationAxis(ctx, inf);
      const rect = this.planeRectangle(ctx, targets);
      if (rect) {
        for (let i = 0; i < 4; i++) {
          ov.previewEdges.push({
            a: rect[i],
            b: rect[(i + 1) % 4],
            color: PLANE_COLOR,
          });
        }
      }
      if (this.basePoint) {
        ov.previewEdges.push({
          a: this.basePoint,
          b: this.planePoint()!,
          color: PICKED_COLOR,
          dashed: true,
        });
      }
      ctx.callbacks.onVCBChange(this.vcbLabel, '');
    }
    ctx.setOverlay(ov);
  }

  onPointerDown(
    ctx: ToolContext,
    e: PointerEvent,
    inf: InferenceResult,
    _ndcX: number,
    _ndcY: number
  ): void {
    if (e.button !== 0) return;

    if (this.stage === 'pick') {
      const targets = this.targets(ctx, inf);
      if (targets.length === 0) {
        ctx.callbacks.onStatusChange(
          'Selecciona uno o más objetos cerrados o haz clic sobre una de sus caras.'
        );
        return;
      }
      this.targetIds = targets;
      this.basePoint = { ...inf.point };
      this.normal = resolveRotationAxis(ctx, inf);
      this.displacement = 0;
      this.stage = 'position';
      ctx.callbacks.onStatusChange(
        'Punto fijado. Escribe el desplazamiento o «desplazamiento;separación» + Enter, o haz clic para cortar.'
      );
      this.showPreview(ctx, inf);
      return;
    }

    this.apply(ctx);
  }

  onPointerMove(
    ctx: ToolContext,
    _e: PointerEvent,
    inf: InferenceResult,
    _ndcX: number,
    _ndcY: number
  ): void {
    this.showPreview(ctx, inf);
  }

  onPointerUp(): void {}

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const parts = raw.trim().split(';');
    const displacementRaw = parts[0]?.trim() ?? '';
    const gapRaw = parts[1]?.trim() ?? '';

    if (gapRaw !== '') {
      const gap = parseSingleMeasurement(gapRaw, ctx.getUnits());
      if (gap === null || gap < 0) return false;
      this.gap = gap;
    }
    if (displacementRaw !== '') {
      const displacement = parseSingleMeasurement(displacementRaw, ctx.getUnits());
      if (displacement === null) return false;
      this.displacement = displacement;
    } else if (gapRaw === '') {
      return false;
    }

    if (this.stage === 'pick') {
      ctx.callbacks.onStatusChange(
        'Haz clic para fijar el plano antes de escribir el desplazamiento.'
      );
      return true;
    }
    this.apply(ctx);
    return true;
  }

  /** Enter sin medida escrita aplica el corte con el desplazamiento y la separación actuales. */
  onEnter(ctx: ToolContext): boolean {
    if (this.stage !== 'position') return false;
    this.apply(ctx);
    return true;
  }

  private apply(ctx: ToolContext): void {
    if (this.stage !== 'position' || !this.basePoint) return;
    const targets = this.targetIds.filter((id) => ctx.model.groups.has(id));
    if (targets.length === 0) {
      ctx.callbacks.onStatusChange('No hay objetos seleccionados que cortar.');
      return;
    }
    const normal = normalize3(this.normal);
    if (len3(normal) < 0.5) {
      ctx.callbacks.onStatusChange('El plano de corte no es válido.');
      return;
    }
    const point = this.planePoint()!;
    const plane = { normal, d: -dot3(normal, point) };
    const result = cutGroupsByPlane(ctx.model, targets, plane, this.gap);
    if (!result.ok) {
      ctx.callbacks.onStatusChange(result.error || 'No se pudo cortar por el plano.');
      return;
    }

    clearSelection(ctx.selection);
    for (const groupId of result.groupIds) {
      addGroupToSelection(ctx.model, groupId, ctx.selection);
    }
    ctx.callbacks.onModelMutated(true);
    ctx.callbacks.onSelectionChanged();
    ctx.refreshModelView();
    ctx.clearOverlay();

    const message = result.message || 'Corte por plano completado.';
    ctx.callbacks.onStatusChange(
      result.failures.length > 0 ? `${message} ${result.failures[0].error}` : message
    );
    // Deja la herramienta lista para el siguiente corte. Las mitades quedan seleccionadas
    // pero no se vuelven a cortar juntas: el siguiente corte es el de la pieza bajo el cursor.
    this.resetStage(ctx);
    this.selectedIds = [];
    if (result.failures.length === 0) {
      ctx.callbacks.onStatusChange(`${message} Pasa el cursor por una pieza para otro corte.`);
    }
  }

  private resetStage(ctx: ToolContext): void {
    this.stage = 'pick';
    this.basePoint = null;
    this.displacement = 0;
    this.targetIds = [];
    ctx.callbacks.onVCBChange(this.vcbLabel, '');
  }

  /** Escape: con el plano fijado vuelve a orientarlo; sin trabajo en curso, a Seleccionar. */
  cancel(ctx: ToolContext): void {
    const hadWork = this.stage !== 'pick';
    this.resetStage(ctx);
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
    if (!hadWork) ctx.callbacks.onToolRequest('select');
  }

  deactivate(ctx: ToolContext): void {
    this.resetStage(ctx);
    ctx.clearOverlay();
  }

  getAnchor(): Vec3 | null {
    return this.basePoint;
  }

  getReferenceDir(): Vec3 | null {
    return this.stage === 'position' ? this.normal : null;
  }

  /** Permite usar la normal de la cara bajo el cursor para orientar el plano. */
  getConstraintPlane(): null {
    return null;
  }
}
