import { Plane, UnitType, Vec2, Vec3 } from './types';

export const EPS = 1e-5;
export const EPS_SQ = EPS * EPS;

export function v3(x = 0, y = 0, z = 0): Vec3 {
  return { x, y, z };
}

export function cloneV3(a: Vec3): Vec3 {
  return { x: a.x, y: a.y, z: a.z };
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scale3(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

export function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lenSq3(a: Vec3): number {
  return a.x * a.x + a.y * a.y + a.z * a.z;
}

export function len3(a: Vec3): number {
  return Math.sqrt(lenSq3(a));
}

export function distSq3(a: Vec3, b: Vec3): number {
  return lenSq3(sub3(a, b));
}

export function dist3(a: Vec3, b: Vec3): number {
  return Math.sqrt(distSq3(a, b));
}

export function normalize3(a: Vec3): Vec3 {
  const l = len3(a);
  if (l < 1e-12) return { x: 0, y: 0, z: 0 };
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

export function equals3(a: Vec3, b: Vec3, tol = EPS): boolean {
  return distSq3(a, b) <= tol * tol;
}

export function planeFromPointNormal(point: Vec3, normal: Vec3): Plane {
  const n = normalize3(normal);
  return { normal: n, d: -dot3(n, point) };
}

export function planeFromThreePoints(a: Vec3, b: Vec3, c: Vec3): Plane | null {
  const n = cross3(sub3(b, a), sub3(c, a));
  const l = len3(n);
  if (l < 1e-8) return null;
  const normal = scale3(n, 1 / l);
  return { normal, d: -dot3(normal, a) };
}

export function signedDistToPlane(p: Vec3, plane: Plane): number {
  return dot3(plane.normal, p) + plane.d;
}

export function projectPointToPlane(p: Vec3, plane: Plane): Vec3 {
  const dist = signedDistToPlane(p, plane);
  return sub3(p, scale3(plane.normal, dist));
}

export function canonicalPlaneKey(plane: Plane): string {
  // Orient normal deterministically so coplanar planes with opposite normals share key
  let { x, y, z } = plane.normal;
  let d = plane.d;
  if (
    x < -1e-4 ||
    (Math.abs(x) <= 1e-4 && y < -1e-4) ||
    (Math.abs(x) <= 1e-4 && Math.abs(y) <= 1e-4 && z < -1e-4)
  ) {
    x = -x;
    y = -y;
    z = -z;
    d = -d;
  }
  const q = (v: number) => Math.round(v * 1000);
  return `${q(x)},${q(y)},${q(z)},${q(d)}`;
}

export function planeBasis(normal: Vec3): { origin: Vec3; u: Vec3; v: Vec3 } {
  const n = normalize3(normal);
  const ref = Math.abs(n.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const u = normalize3(cross3(ref, n));
  const v = normalize3(cross3(n, u));
  return { origin: { x: 0, y: 0, z: 0 }, u, v };
}

/**
 * Normal del plano de ejes (rojo-verde, rojo-azul o verde-azul) que se ve más de frente
 * mirando en la dirección `viewDir`. El suelo conserva siempre +Z; los planos verticales
 * miran hacia la cámara para que la cara frontal quede visible.
 */
export function viewAlignedAxisNormal(viewDir: Vec3): Vec3 {
  const ax = Math.abs(viewDir.x);
  const ay = Math.abs(viewDir.y);
  const az = Math.abs(viewDir.z);
  if (az >= ax && az >= ay) return { x: 0, y: 0, z: 1 };
  if (ax >= ay) return { x: viewDir.x > 0 ? -1 : 1, y: 0, z: 0 };
  return { x: 0, y: viewDir.y > 0 ? -1 : 1, z: 0 };
}

export function projectTo2D(p: Vec3, origin: Vec3, u: Vec3, v: Vec3): Vec2 {
  const rel = sub3(p, origin);
  return { x: dot3(rel, u), y: dot3(rel, v) };
}

export function unprojectFrom2D(p2: Vec2, origin: Vec3, u: Vec3, v: Vec3): Vec3 {
  return add3(origin, add3(scale3(u, p2.x), scale3(v, p2.y)));
}

export function rayPlaneIntersect(
  rayOrigin: Vec3,
  rayDir: Vec3,
  plane: Plane
): { point: Vec3; t: number } | null {
  const denom = dot3(plane.normal, rayDir);
  if (Math.abs(denom) < 1e-8) return null;
  const t = -(dot3(plane.normal, rayOrigin) + plane.d) / denom;
  if (t < 0) return null;
  return { point: add3(rayOrigin, scale3(rayDir, t)), t };
}

export function closestPointOnSegment3D(p: Vec3, a: Vec3, b: Vec3): { point: Vec3; t: number; dist: number } {
  const ab = sub3(b, a);
  const abLenSq = lenSq3(ab);
  if (abLenSq < 1e-14) {
    return { point: cloneV3(a), t: 0, dist: dist3(p, a) };
  }
  const t = Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / abLenSq));
  const point = add3(a, scale3(ab, t));
  return { point, t, dist: dist3(p, point) };
}

export function pointOnSegmentStrict(p: Vec3, a: Vec3, b: Vec3, tol = EPS): { on: boolean; t: number } {
  const ab = sub3(b, a);
  const abLen = len3(ab);
  if (abLen < tol) return { on: false, t: 0 };
  const t = dot3(sub3(p, a), ab) / (abLen * abLen);
  if (t <= tol / abLen || t >= 1 - tol / abLen) {
    return { on: false, t };
  }
  const proj = add3(a, scale3(ab, t));
  if (dist3(p, proj) <= tol) {
    return { on: true, t };
  }
  return { on: false, t };
}

/**
 * Computes intersection between two 3D line segments (a1-a2) and (b1-b2).
 * Returns intersection point and parameters (ta, tb in [0,1]) if closest distance <= tol.
 */
export function segmentSegmentIntersect3D(
  a1: Vec3,
  a2: Vec3,
  b1: Vec3,
  b2: Vec3,
  tol = EPS
): { point: Vec3; ta: number; tb: number } | null {
  const d1 = sub3(a2, a1);
  const d2 = sub3(b2, b1);
  const r = sub3(a1, b1);
  const a = dot3(d1, d1);
  const e = dot3(d2, d2);
  const f = dot3(d2, r);

  if (a < 1e-12 || e < 1e-12) return null;

  const b = dot3(d1, d2);
  const c = dot3(d1, r);
  const denom = a * e - b * b;

  // Parallel segments: handled separately via endpoint projection
  if (Math.abs(denom) < 1e-10 * a * e) {
    return null;
  }

  const ta = (b * f - c * e) / denom;
  const tb = (a * f - b * c) / denom;

  if (ta < -tol || ta > 1 + tol || tb < -tol || tb > 1 + tol) {
    return null;
  }

  const taClamped = Math.max(0, Math.min(1, ta));
  const tbClamped = Math.max(0, Math.min(1, tb));

  const pA = add3(a1, scale3(d1, taClamped));
  const pB = add3(b1, scale3(d2, tbClamped));
  if (dist3(pA, pB) > tol) return null;

  return { point: lerp3(pA, pB, 0.5), ta: taClamped, tb: tbClamped };
}

/**
 * Intersection between an infinite 3D line (lineOrigin, lineDir) and a segment (a-b).
 * Returns the midpoint of the closest points when their distance is <= tol.
 * Parallel lines return null.
 */
export function lineSegmentIntersect3D(
  lineOrigin: Vec3,
  lineDir: Vec3,
  a: Vec3,
  b: Vec3,
  tol = EPS
): { point: Vec3; lineT: number; segT: number } | null {
  const u = normalize3(lineDir);
  const v = sub3(b, a);
  const w = sub3(lineOrigin, a);
  const aDot = dot3(u, u);
  const bDot = dot3(u, v);
  const cDot = dot3(v, v);
  const dDot = dot3(u, w);
  const eDot = dot3(v, w);
  const denom = aDot * cDot - bDot * bDot;

  if (cDot < 1e-14 || denom < 1e-10 * cDot) return null;

  const lineT = (bDot * eDot - cDot * dDot) / denom;
  const segT = (aDot * eDot - bDot * dDot) / denom;
  if (segT < -tol || segT > 1 + tol) return null;

  const segClamped = Math.max(0, Math.min(1, segT));
  const pLine = add3(lineOrigin, scale3(u, lineT));
  const pSeg = add3(a, scale3(v, segClamped));
  if (dist3(pLine, pSeg) > tol) return null;

  return { point: lerp3(pLine, pSeg, 0.5), lineT, segT: segClamped };
}

/**
 * Closest point between a ray (rayOrigin, rayDir) and a 3D segment (a, b).
 */
export function closestRayToSegment(
  rayOrigin: Vec3,
  rayDir: Vec3,
  a: Vec3,
  b: Vec3
): { rayT: number; segT: number; segPoint: Vec3; rayPoint: Vec3; dist: number } {
  const u = normalize3(rayDir);
  const v = sub3(b, a);
  const w = sub3(rayOrigin, a);
  const aDot = dot3(u, u); // 1
  const bDot = dot3(u, v);
  const cDot = dot3(v, v);
  const dDot = dot3(u, w);
  const eDot = dot3(v, w);
  const denom = aDot * cDot - bDot * bDot;

  let sc = 0;
  let tc = 0;
  if (cDot < 1e-14) {
    sc = Math.max(0, -dDot);
    tc = 0;
  } else if (denom < 1e-10 * cDot) {
    tc = Math.max(0, Math.min(1, eDot / cDot));
    sc = Math.max(0, tc * bDot - dDot);
  } else {
    sc = (bDot * eDot - cDot * dDot) / denom;
    tc = (aDot * eDot - bDot * dDot) / denom;
    if (tc < 0) {
      tc = 0;
      sc = Math.max(0, -dDot);
    } else if (tc > 1) {
      tc = 1;
      sc = Math.max(0, bDot - dDot);
    }
    if (sc < 0) {
      sc = 0;
      tc = Math.max(0, Math.min(1, eDot / cDot));
    }
  }

  const rayPoint = add3(rayOrigin, scale3(u, sc));
  const segPoint = add3(a, scale3(v, tc));
  return { rayT: sc, segT: tc, segPoint, rayPoint, dist: dist3(rayPoint, segPoint) };
}

export function polygonSignedArea2D(pts: Vec2[]): number {
  let area = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

export function pointInPolygon2D(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;

    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-20) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointOnPolygonBoundary2D(p: Vec2, poly: Vec2[], tol = 1e-4): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abSq = abx * abx + aby * aby;
    if (abSq < 1e-14) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / abSq));
    const dx = p.x - (a.x + abx * t);
    const dy = p.y - (a.y + aby * t);
    if (dx * dx + dy * dy <= tol * tol) return true;
  }
  return false;
}

/**
 * Finds a point strictly inside a 2D polygon (even if concave) by picking
 * a midpoint of an interior horizontal scanline chord.
 */
export function interiorPointOfPolygon2D(poly: Vec2[], holes: Vec2[][] = []): Vec2 {
  if (poly.length < 3) return poly[0] || { x: 0, y: 0 };

  const ys = Array.from(new Set(poly.map((p) => p.y))).sort((a, b) => a - b);
  for (let i = 0; i < ys.length - 1; i++) {
    const yMid = (ys[i] + ys[i + 1]) * 0.5;
    if (Math.abs(ys[i + 1] - ys[i]) < 1e-7) continue;

    const xs: number[] = [];
    const collectCrossings = (ring: Vec2[]) => {
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k];
        const b = ring[(k + 1) % ring.length];
        if ((a.y <= yMid && b.y > yMid) || (b.y <= yMid && a.y > yMid)) {
          const x = a.x + ((yMid - a.y) / (b.y - a.y)) * (b.x - a.x);
          xs.push(x);
        }
      }
    };
    collectCrossings(poly);
    for (const h of holes) collectCrossings(h);

    xs.sort((a, b) => a - b);
    for (let j = 0; j + 1 < xs.length; j += 2) {
      if (xs[j + 1] - xs[j] > 1e-6) {
        const candidate = { x: (xs[j] + xs[j + 1]) * 0.5, y: yMid };
        if (pointInPolygon2D(candidate, poly) && holes.every((h) => !pointInPolygon2D(candidate, h))) {
          return candidate;
        }
      }
    }
  }

  // Fallback centroid
  let cx = 0;
  let cy = 0;
  for (const p of poly) {
    cx += p.x;
    cy += p.y;
  }
  return { x: cx / poly.length, y: cy / poly.length };
}

export function pointInFace2D(p: Vec2, outer: Vec2[], holes: Vec2[][]): boolean {
  if (!pointInPolygon2D(p, outer) && !pointOnPolygonBoundary2D(p, outer)) return false;
  for (const hole of holes) {
    if (pointInPolygon2D(p, hole) && !pointOnPolygonBoundary2D(p, hole)) return false;
  }
  return true;
}

export function computePolygonNormal(pts: Vec3[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    nx += (curr.y - next.y) * (curr.z + next.z);
    ny += (curr.z - next.z) * (curr.x + next.x);
    nz += (curr.x - next.x) * (curr.y + next.y);
  }
  return normalize3({ x: nx, y: ny, z: nz });
}

export function computePolygonArea3D(outer: Vec3[], holes: Vec3[][] = []): number {
  if (outer.length < 3) return 0;
  const normal = computePolygonNormal(outer);
  if (lenSq3(normal) < 0.5) return 0;
  const { origin, u, v } = planeBasis(normal);
  const outer2D = outer.map((p) => projectTo2D(p, origin, u, v));
  let area = Math.abs(polygonSignedArea2D(outer2D));
  for (const h of holes) {
    const h2D = h.map((p) => projectTo2D(p, origin, u, v));
    area -= Math.abs(polygonSignedArea2D(h2D));
  }
  return Math.max(0, area);
}

/**
 * Offsets a CCW 2D polygon inward (if dist > 0) or outward (if dist < 0).
 * Uses clamped miter joins so sharp corners don't explode.
 */
export function offsetPolygon2D(poly: Vec2[], dist: number): Vec2[] {
  const n = poly.length;
  if (n < 3) return [];

  // Ensure CCW winding for calculation
  const isCCW = polygonSignedArea2D(poly) >= 0;
  const pts = isCCW ? poly : [...poly].reverse();

  const result: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const l1 = Math.hypot(e1x, e1y);

    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l2 = Math.hypot(e2x, e2y);

    if (l1 < 1e-8 || l2 < 1e-8) continue;

    // Inward normals for CCW polygon: (-dy, dx)
    const n1x = -e1y / l1;
    const n1y = e1x / l1;
    const n2x = -e2y / l2;
    const n2y = e2x / l2;

    const bx = n1x + n2x;
    const by = n1y + n2y;
    const bLenSq = bx * bx + by * by;

    if (bLenSq < 1e-8) {
      result.push({ x: curr.x + n1x * dist, y: curr.y + n1y * dist });
    } else {
      // Miter length along bisector: dist / dot(bisector_unit, n1)
      const bLen = Math.sqrt(bLenSq);
      const ux = bx / bLen;
      const uy = by / bLen;
      const cosHalf = ux * n1x + uy * n1y;
      let miterLen = Math.abs(cosHalf) > 0.15 ? dist / cosHalf : dist * 4;
      const maxMiter = Math.abs(dist) * 4;
      if (Math.abs(miterLen) > maxMiter) {
        miterLen = Math.sign(miterLen) * maxMiter;
      }
      result.push({ x: curr.x + ux * miterLen, y: curr.y + uy * miterLen });
    }
  }

  if (result.length < 3) return [];
  // Ensure resulting polygon didn't invert completely when offsetting inward
  const newArea = polygonSignedArea2D(result);
  if (newArea <= 1e-7) return [];

  return isCCW ? result : result.reverse();
}

export function formatLength(meters: number, unit: UnitType): string {
  switch (unit) {
    case 'mm':
      return `${(meters * 1000).toFixed(1).replace(/\.0$/, '')} mm`;
    case 'cm':
      return `${(meters * 100).toFixed(2).replace(/\.?0+$/, '')} cm`;
    case 'm':
    default:
      return `${meters.toFixed(2).replace(/\.?0+$/, '')} m`;
  }
}

export function formatArea(sqMeters: number, unit: UnitType): string {
  switch (unit) {
    case 'mm':
      return `${(sqMeters * 1_000_000).toFixed(0)} mm²`;
    case 'cm':
      return `${(sqMeters * 10_000).toFixed(1).replace(/\.0$/, '')} cm²`;
    case 'm':
    default:
      return `${sqMeters.toFixed(2).replace(/\.?0+$/, '')} m²`;
  }
}

export function parseSingleMeasurement(raw: string, defaultUnit: UnitType): number | null {
  const s = raw.trim().toLowerCase().replace(',', '.');
  if (!s) return null;
  const match = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*(mm|cm|m|ft|in|'|")?$/);
  if (!match) return null;
  const val = parseFloat(match[1]);
  if (!Number.isFinite(val)) return null;
  const unit = match[2];
  if (unit === 'mm') return val / 1000;
  if (unit === 'cm') return val / 100;
  if (unit === 'm') return val;
  if (unit === 'ft' || unit === "'") return val * 0.3048;
  if (unit === 'in' || unit === '"') return val * 0.0254;

  // No explicit unit -> use model default unit
  if (defaultUnit === 'mm') return val / 1000;
  if (defaultUnit === 'cm') return val / 100;
  return val;
}

export function parsePairMeasurement(raw: string, defaultUnit: UnitType): [number, number] | null {
  const trimmed = raw.trim();
  const sep = trimmed.includes(';') ? ';' : trimmed.includes(',') ? ',' : null;
  if (!sep) return null;
  const parts = trimmed.split(sep);
  if (parts.length !== 2) return null;
  const a = parseSingleMeasurement(parts[0], defaultUnit);
  const b = parseSingleMeasurement(parts[1], defaultUnit);
  if (a === null || b === null) return null;
  return [a, b];
}
