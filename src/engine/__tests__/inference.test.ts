import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { CameraProjectionAdapter, runInference } from '../inference';
import { dot3 } from '../math';

const W = 100;
const H = 100;
const PX_PER_UNIT = 20;

/**
 * Cámara ortográfica que mira desde +X hacia el origen: las caras del plano
 * YZ (normal ±X) se ven de frente. Permite comprobar la normal devuelta por
 * las inferencias sin depender de Three.js.
 */
const camera: CameraProjectionAdapter = {
  projectToScreen(p) {
    return {
      x: W / 2 + p.y * PX_PER_UNIT,
      y: H / 2 - p.z * PX_PER_UNIT,
      visible: true,
    };
  },
  rayFromNDC(ndcX, ndcY) {
    const sx = ((ndcX + 1) * 0.5) * W;
    const sy = ((1 - ndcY) * 0.5) * H;
    return {
      origin: { x: 10, y: (sx - W / 2) / PX_PER_UNIT, z: (H / 2 - sy) / PX_PER_UNIT },
      dir: { x: -1, y: 0, z: 0 },
    };
  },
};

/** NDC del píxel (sx, sy). */
function ndcFromScreen(sx: number, sy: number): { ndcX: number; ndcY: number } {
  return {
    ndcX: (sx / W) * 2 - 1,
    ndcY: -(sy / H) * 2 + 1,
  };
}

/** Cara vertical en el plano YZ: y de -2 a 2, z de -2 a 2 (normal +X). */
function verticalFaceModel(): BRepModel {
  const model = new BRepModel();
  model.addPolygonFace([
    { x: 0, y: -2, z: -2 },
    { x: 0, y: 2, z: -2 },
    { x: 0, y: 2, z: 2 },
    { x: 0, y: -2, z: 2 },
  ]);
  return model;
}

function inferAt(model: BRepModel, sx: number, sy: number) {
  const { ndcX, ndcY } = ndcFromScreen(sx, sy);
  return runInference(ndcX, ndcY, W, H, camera, model);
}

function inferFromAnchorAt(model: BRepModel, sx: number, sy: number, anchor: { x: number; y: number; z: number }) {
  const { ndcX, ndcY } = ndcFromScreen(sx, sy);
  return runInference(ndcX, ndcY, W, H, camera, model, { anchor });
}

describe('Inferencias sobre una cara vertical (plano verde-azul)', () => {
  it('un enganche al vértice conserva la normal de la cara', () => {
    const model = verticalFaceModel();
    // Vértice (0, 2, 2) en pantalla (90, 10); se hace clic fuera de la cara.
    const inf = inferAt(model, 94, 6);
    expect(inf.type).toBe('endpoint');
    expect(inf.normal).toBeDefined();
    expect(dot3(inf.normal!, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
  });

  it('un enganche a la arista conserva la normal de la cara', () => {
    const model = verticalFaceModel();
    // Punto (0, 1, 2,2): fuera de la cara, a 4 px de su arista superior.
    const inf = inferAt(model, 70, 6);
    expect(inf.type).toBe('on_edge');
    expect(inf.normal).toBeDefined();
    expect(dot3(inf.normal!, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
  });

  it('el interior de la cara sigue devolviendo su normal', () => {
    const model = verticalFaceModel();
    const inf = inferAt(model, 70, 30);
    expect(inf.type).toBe('on_face');
    expect(dot3(inf.normal!, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
  });

  it('al dibujar desde un vértice engancha la continuación de una arista aunque esté sobre la cara', () => {
    const model = verticalFaceModel();
    const center = model.getOrCreateVertex({ x: 0, y: 0, z: 0 });
    const corner = model.getOrCreateVertex({ x: 0, y: 2, z: 2 });
    model.ensureEdgeBetween(center.id, corner.id);

    // (0,-1,-1) está al otro lado del anclaje, sobre la cara y sobre la
    // prolongación de la arista diagonal (0,0,0)-(0,2,2).
    const inf = inferFromAnchorAt(model, 30, 70, { x: 0, y: 0, z: 0 });
    expect(inf.type).toBe('edge_extension');
    expect(inf.label).toBe('Continuación de arista');
    expect(inf.point.y).toBeCloseTo(-1, 6);
    expect(inf.point.z).toBeCloseTo(-1, 6);
    expect(inf.axisOrigin).toEqual({ x: 0, y: 0, z: 0 });
    expect(inf.axisDir!.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(inf.axisDir!.z).toBeCloseTo(Math.SQRT1_2, 6);
    expect(dot3(inf.normal!, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
  });

  it('engancha la continuación de una arista en espacio libre, sin cara bajo el cursor', () => {
    const model = new BRepModel();
    const start = model.createVertex({ x: 0, y: 0, z: 0 });
    const end = model.createVertex({ x: 0, y: 2, z: 2 });
    model.ensureEdgeBetween(start.id, end.id);

    const inf = inferFromAnchorAt(model, 30, 70, { x: 0, y: 0, z: 0 });
    expect(inf.type).toBe('edge_extension');
    expect(inf.point.y).toBeCloseTo(-1, 6);
    expect(inf.point.z).toBeCloseTo(-1, 6);
    expect(inf.axisOrigin).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('también ofrece la continuación de una guía finita que termina en el anclaje', () => {
    const model = verticalFaceModel();
    model.addGuide(
      { x: 0, y: 2, z: 2 },
      { x: 0, y: -Math.SQRT1_2, z: -Math.SQRT1_2 },
      { x: 0, y: 0, z: 0 }
    );

    const inf = inferFromAnchorAt(model, 30, 70, { x: 0, y: 0, z: 0 });
    expect(inf.type).toBe('guide_extension');
    expect(inf.label).toBe('Continuación de guía');
    expect(inf.point.y).toBeCloseTo(-1, 6);
    expect(inf.point.z).toBeCloseTo(-1, 6);
    expect(inf.axisOrigin).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('ofrece la perpendicular a una arista en el plano de la cara', () => {
    const model = verticalFaceModel();
    const center = model.getOrCreateVertex({ x: 0, y: 0, z: 0 });
    const corner = model.getOrCreateVertex({ x: 0, y: 2, z: 2 });
    model.ensureEdgeBetween(center.id, corner.id);

    // La arista va en (0,1,1); su perpendicular en el plano x=0 es (0,-1,1).
    const inf = inferFromAnchorAt(model, 30, 30, { x: 0, y: 0, z: 0 });
    expect(inf.type).toBe('perpendicular');
    expect(inf.label).toBe('Perpendicular a arista');
    expect(inf.point.y).toBeCloseTo(-1, 6);
    expect(inf.point.z).toBeCloseTo(1, 6);
    expect(inf.axisOrigin).toEqual({ x: 0, y: 0, z: 0 });
    expect(inf.axisDir!.y).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(inf.axisDir!.z).toBeCloseTo(Math.SQRT1_2, 6);
    expect(dot3(inf.normal!, { x: 1, y: 0, z: 0 })).toBeCloseTo(1, 6);
  });

  it('ofrece la perpendicular a una guía en el plano de la cara', () => {
    const model = verticalFaceModel();
    model.addGuide(
      { x: 0, y: 2, z: 2 },
      { x: 0, y: -Math.SQRT1_2, z: -Math.SQRT1_2 },
      { x: 0, y: 0, z: 0 }
    );

    const inf = inferFromAnchorAt(model, 30, 30, { x: 0, y: 0, z: 0 });
    expect(inf.type).toBe('perpendicular');
    expect(inf.label).toBe('Perpendicular a guía');
    expect(inf.point.y).toBeCloseTo(-1, 6);
    expect(inf.point.z).toBeCloseTo(1, 6);
    expect(Math.abs(inf.axisDir!.y)).toBeCloseTo(Math.SQRT1_2, 6);
    expect(Math.abs(inf.axisDir!.z)).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('ofrece la perpendicular en espacio libre usando la cara de la arista del anclaje', () => {
    const model = verticalFaceModel();
    // Diagonal de la cara: divide el cuadrado en dos triángulos y pasa por el anclaje.
    model.addEdge({ x: 0, y: -2, z: -2 }, { x: 0, y: 2, z: 2 });

    // (0,-2.5,2.5) cae fuera de la cara, sobre la otra diagonal (perpendicular).
    const inf = inferFromAnchorAt(model, 0, 0, { x: 0, y: 0, z: 0 });
    expect(inf.type).toBe('perpendicular');
    expect(inf.label).toBe('Perpendicular a arista');
    expect(inf.point.y).toBeCloseTo(-2.5, 6);
    expect(inf.point.z).toBeCloseTo(2.5, 6);
    expect(inf.axisDir!.y).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(inf.axisDir!.z).toBeCloseTo(Math.SQRT1_2, 6);
  });
});

describe('Intersecciones entre guías y ejes del mundo', () => {
  it('marca como punto clave el cruce de una guía con el eje verde', () => {
    const model = new BRepModel();
    // Guía vertical en y = 2: cruza el eje verde (x = 0, z = 0) en (0, 2, 0).
    model.addGuide({ x: 0, y: 2, z: 0 }, { x: 0, y: 0, z: 1 });

    const inf = inferAt(model, 90, 50);
    expect(inf.type).toBe('intersection');
    expect(inf.label).toBe('Intersección');
    expect(inf.point.x).toBeCloseTo(0, 6);
    expect(inf.point.y).toBeCloseTo(2, 6);
    expect(inf.point.z).toBeCloseTo(0, 6);
  });

  it('marca como punto clave el cruce de una guía con el eje azul', () => {
    const model = new BRepModel();
    // Guía horizontal en z = 2: cruza el eje azul (x = 0, y = 0) en (0, 0, 2).
    model.addGuide({ x: 0, y: 0, z: 2 }, { x: 1, y: 0, z: 0 });

    const inf = inferAt(model, 50, 10);
    expect(inf.type).toBe('intersection');
    expect(inf.point.x).toBeCloseTo(0, 6);
    expect(inf.point.y).toBeCloseTo(0, 6);
    expect(inf.point.z).toBeCloseTo(2, 6);
  });

  it('no inventa una intersección cuando la guía es paralela al eje', () => {
    const model = new BRepModel();
    // Guía paralela al eje rojo en y = 2, z = 2: nunca lo corta.
    model.addGuide({ x: 0, y: 2, z: 2 }, { x: 1, y: 0, z: 0 });

    const inf = inferAt(model, 90, 10);
    expect(inf.type).toBe('guide');
    expect(inf.point.y).toBeCloseTo(2, 6);
    expect(inf.point.z).toBeCloseTo(2, 6);
  });
});

