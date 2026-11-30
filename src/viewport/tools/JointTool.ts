import { InferenceResult, Plane, Vec3 } from '../../engine/types';
import {
  add3,
  formatLength,
  len3,
  normalize3,
  parseSingleMeasurement,
  planeFromPointNormal,
  rayPlaneIntersect,
  scale3,
  sub3,
} from '../../engine/math';
import { clearSelection, addGroupToSelection } from '../../engine/groups';
import { isClosedSolid } from '../../engine/solidTools';
import {
  DEFAULT_JOINT_SETTINGS,
  JointContact,
  JointSettings,
  JOINT_TYPE_LABELS,
  applyJoint,
  findJointContact,
  generateJointGeometry,
} from '../../engine/joints';
import {
  ModelingTool,
  ToolContext,
  createEmptyOverlay,
  pickFaceAtNDC,
} from './ToolContext';
import { OverlayState } from '../ViewportManager';

type Stage = 'faceA' | 'faceB' | 'anchor' | 'orient';

const MALE_COLOR = '#1A73E8';
const FEMALE_COLOR = '#DC2626';
const PIN_COLOR = '#F59E0B';

function addPolygonEdges(
  overlay: OverlayState,
  polygons: Vec3[][],
  color: string,
  seen: Set<string>
): void {
  const q = (n: number) => Math.round(n * 100000);
  const pointKey = (p: Vec3) => `${q(p.x)},${q(p.y)},${q(p.z)}`;
  for (const loop of polygons) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const ka = pointKey(a);
      const kb = pointKey(b);
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      overlay.previewEdges.push({ a, b, color, dashed: true });
    }
  }
}

export class JointTool implements ModelingTool {
  id = 'joint' as const;
  name = 'Unión';
  defaultStatus =
    'Unión entre piezas: 1) cara de la pieza A, 2) cara enfrentada de B, 3) punto del encaje, 4) orienta y confirma.';
  vcbLabel = 'Medidas';

  private stage: Stage = 'faceA';
  private faceAId: string | null = null;
  private contact: JointContact | null = null;
  private origin: Vec3 | null = null;
  private angle = 0;
  private settings: JointSettings = { ...DEFAULT_JOINT_SETTINGS };
  private vcbShown = false;

  activate(ctx: ToolContext): void {
    this.reset();
    this.vcbShown = false;
    ctx.clearOverlay();
    ctx.callbacks.onStatusChange(this.defaultStatus);
    this.updateVCB(ctx);
  }

  setSettings(settings: JointSettings): void {
    this.settings = { ...settings };
  }

  getSettings(): JointSettings {
    return { ...this.settings };
  }

  private reset(): void {
    this.stage = 'faceA';
    this.faceAId = null;
    this.contact = null;
    this.origin = null;
    this.angle = 0;
  }

  private updateVCB(ctx: ToolContext): void {
    const units = ctx.getUnits();
    ctx.callbacks.onVCBChange(
      this.vcbLabel,
      `${formatLength(this.settings.size, units)};${formatLength(this.settings.depth, units)}`
    );
  }

  private pickFace(
    ctx: ToolContext,
    ndcX: number,
    ndcY: number
  ): { faceId: string; point: Vec3; normal: Vec3 } | null {
    const hit = pickFaceAtNDC(ctx, ndcX, ndcY);
    if (!hit || ctx.model.isEntityHidden({ faceId: hit.faceId })) return null;
    return hit;
  }

  private axisDirection(ctx: ToolContext): Vec3 | null {
    const axis = ctx.axisLock;
    if (axis === 'x') return { x: 1, y: 0, z: 0 };
    if (axis === 'y') return { x: 0, y: 1, z: 0 };
    if (axis === 'z') return { x: 0, y: 0, z: 1 };
    return null;
  }

  private angleForDirection(contact: JointContact, dir: Vec3): number {
    return Math.atan2(
      dir.x * contact.v.x + dir.y * contact.v.y + dir.z * contact.v.z,
      dir.x * contact.u.x + dir.y * contact.u.y + dir.z * contact.u.z
    );
  }

  private cursorAngle(ctx: ToolContext, ndcX: number, ndcY: number): number | null {
    const contact = this.contact;
    const origin = this.origin;
    if (!contact || !origin) return null;
    const ray = ctx.viewport.cameraController.rayFromNDC(ndcX, ndcY);
    const plane = planeFromPointNormal(origin, contact.normal);
    const hit = rayPlaneIntersect(ray.origin, ray.dir, plane);
    if (!hit) return null;
    const rel = sub3(hit.point, origin);
    const proj = sub3(rel, scale3(contact.normal, rel.x * contact.normal.x + rel.y * contact.normal.y + rel.z * contact.normal.z));
    if (len3(proj) < 1e-5) return null;
    return this.angleForDirection(contact, proj);
  }

  private updateAngle(ctx: ToolContext, ndcX: number, ndcY: number, shift: boolean): void {
    const contact = this.contact;
    if (!contact) return;
    const axis = this.axisDirection(ctx);
    let angle: number | null = null;
    if (axis) {
      const proj = sub3(
        axis,
        scale3(contact.normal, axis.x * contact.normal.x + axis.y * contact.normal.y + axis.z * contact.normal.z)
      );
      if (len3(proj) > 0.5) angle = this.angleForDirection(contact, proj);
    } else {
      angle = this.cursorAngle(ctx, ndcX, ndcY);
    }
    if (angle === null) return;
    this.angle = shift ? Math.round((angle * 180) / Math.PI / 15) * (Math.PI / 12) : angle;
  }

  private projectedPoint(contact: JointContact, p: Vec3): Vec3 {
    const rel = sub3(p, contact.origin);
    const w = rel.x * contact.normal.x + rel.y * contact.normal.y + rel.z * contact.normal.z;
    return sub3(p, scale3(contact.normal, w));
  }

  private showGhost(
    ctx: ToolContext,
    origin: Vec3,
    inf: InferenceResult | null,
    previewOrigin = false
  ): void {
    const contact = this.contact;
    const overlay = createEmptyOverlay();
    if (inf) overlay.inference = inf;
    if (!contact) {
      ctx.setOverlay(overlay);
      return;
    }
    const base = previewOrigin ? origin : this.origin || origin;
    const geometry = generateJointGeometry(
      { ...contact, origin: base },
      { ...this.settings, angle: this.angle }
    );
    if (geometry) {
      const seen = new Set<string>();
      addPolygonEdges(overlay, geometry.male, MALE_COLOR, seen);
      addPolygonEdges(overlay, geometry.female, FEMALE_COLOR, seen);
      if (geometry.holeA) addPolygonEdges(overlay, geometry.holeA, PIN_COLOR, seen);
    }
    ctx.setOverlay(overlay);
  }

  onPointerDown(
    ctx: ToolContext,
    e: PointerEvent,
    inf: InferenceResult,
    ndcX: number,
    ndcY: number
  ): void {
    if (e.button !== 0) return;

    if (this.stage === 'faceA') {
      const hit = this.pickFace(ctx, ndcX, ndcY);
      if (!hit) {
        ctx.callbacks.onStatusChange('Haz clic sobre una cara de la pieza A.');
        return;
      }
      const group = ctx.model.getGroupForEntity({ faceId: hit.faceId });
      if (!group) {
        ctx.callbacks.onStatusChange(
          'La cara debe pertenecer a un objeto. Crea un objeto con la geometría de la pieza A.'
        );
        return;
      }
      if (!isClosedSolid(ctx.model, group.id)) {
        ctx.callbacks.onStatusChange(`«${group.name}» no es un sólido cerrado.`);
        return;
      }
      this.faceAId = hit.faceId;
      this.stage = 'faceB';
      ctx.callbacks.onStatusChange(
        `Pieza A: «${group.name}». Haz clic en la cara enfrentada de la pieza B.`
      );
      ctx.refreshSelectionView(null);
      return;
    }

    if (this.stage === 'faceB') {
      const hit = this.pickFace(ctx, ndcX, ndcY);
      if (!hit || !this.faceAId) {
        ctx.callbacks.onStatusChange('Haz clic sobre la cara enfrentada de la pieza B.');
        return;
      }
      const result = findJointContact(ctx.model, this.faceAId, hit.faceId);
      if (!result.ok) {
        ctx.callbacks.onStatusChange(result.error);
        return;
      }
      this.contact = result.contact;
      this.origin = result.contact.origin;
      this.stage = 'anchor';
      this.angle = 0;
      ctx.callbacks.onStatusChange(
        'Contacto válido. Haz clic en el punto del encaje sobre la cara A (usa las inferencias).'
      );
      this.showGhost(ctx, inf.point, inf);
      return;
    }

    if (this.stage === 'anchor' && this.contact) {
      const point = this.projectedPoint(this.contact, inf.point);
      this.origin = point;
      this.stage = 'orient';
      this.updateAngle(ctx, ndcX, ndcY, e.shiftKey);
      ctx.callbacks.onStatusChange(
        'Mueve el ratón o usa las flechas para orientar el encaje. Enter o clic para aplicar.'
      );
      this.showGhost(ctx, point, inf);
      return;
    }

    if (this.stage === 'orient') {
      this.apply(ctx);
    }
  }

  onPointerMove(
    ctx: ToolContext,
    e: PointerEvent,
    inf: InferenceResult,
    ndcX: number,
    ndcY: number
  ): void {
    if (!this.vcbShown) {
      this.vcbShown = true;
      this.updateVCB(ctx);
    }
    if (this.stage === 'faceA' || this.stage === 'faceB') {
      const hit = this.pickFace(ctx, ndcX, ndcY);
      ctx.refreshSelectionView(hit?.faceId ?? null);
      const overlay = createEmptyOverlay();
      overlay.inference = inf;
      ctx.setOverlay(overlay);
      return;
    }

    const contact = this.contact;
    if (!contact) return;

    if (this.stage === 'anchor') {
      const previewOrigin = this.projectedPoint(contact, inf.point);
      this.showGhost(ctx, previewOrigin, inf, true);
      return;
    }

    // Etapa orientar: el ratón gira alrededor de la normal; las flechas alinean con X/Y/Z.
    this.updateAngle(ctx, ndcX, ndcY, e.shiftKey);
    this.showGhost(ctx, this.origin || contact.origin, inf);
  }

  onPointerUp(): void {}

  onVCBSubmit(ctx: ToolContext, raw: string): boolean {
    const parts = raw.trim().split(';');
    const sizeRaw = parts[0]?.trim() ?? '';
    const depthRaw = parts[1]?.trim() ?? '';
    if (!sizeRaw && !depthRaw) return false;

    const next = { ...this.settings };
    if (sizeRaw) {
      const size = parseSingleMeasurement(sizeRaw, ctx.getUnits());
      if (size === null || size <= 0) return false;
      next.size = size;
    }
    if (depthRaw) {
      const depth = parseSingleMeasurement(depthRaw, ctx.getUnits());
      if (depth === null || depth <= 0) return false;
      next.depth = depth;
    }
    this.settings = next;
    ctx.callbacks.onJointSettingsChanged(this.getSettings());
    this.updateVCB(ctx);
    ctx.callbacks.onStatusChange(
      `Medidas: ${formatLength(next.size, ctx.getUnits())} de tamaño y ${formatLength(
        next.depth,
        ctx.getUnits()
      )} de profundidad.`
    );
    if (this.contact) this.showGhost(ctx, this.origin || this.contact.origin, null);
    return true;
  }

  onEnter(ctx: ToolContext): boolean {
    if (this.stage !== 'orient' || !this.contact || !this.origin) return false;
    this.apply(ctx);
    return true;
  }

  private apply(ctx: ToolContext): void {
    const contact = this.contact;
    const origin = this.origin;
    if (!contact || !origin) return;
    const result = applyJoint(
      ctx.model,
      { ...contact, origin },
      { ...this.settings, angle: this.angle }
    );
    if (!result.ok) {
      ctx.callbacks.onStatusChange(result.error || 'No se pudo crear la unión.');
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

    const message = result.message || 'Unión creada.';
    this.reset();
    ctx.callbacks.onStatusChange(`${message} Haz clic en la cara de la pieza A para otra unión.`);
    this.updateVCB(ctx);
  }

  cancel(ctx: ToolContext): void {
    const hadWork = this.stage !== 'faceA' || this.contact !== null;
    this.reset();
    ctx.clearOverlay();
    this.updateVCB(ctx);
    ctx.callbacks.onStatusChange(this.defaultStatus);
    if (!hadWork) ctx.callbacks.onToolRequest('select');
  }

  deactivate(ctx: ToolContext): void {
    this.reset();
    ctx.clearOverlay();
  }

  getAnchor(): Vec3 | null {
    return this.origin;
  }

  getReferenceDir(): Vec3 | null {
    return this.contact ? this.contact.normal : null;
  }

  /** El punto del encaje se elige sobre el plano de la cara A. */
  getConstraintPlane(): Plane | null {
    if (!this.contact) return null;
    const n = normalize3(this.contact.normal);
    return { normal: n, d: -n.x * this.contact.origin.x - n.y * this.contact.origin.y - n.z * this.contact.origin.z };
  }
}
