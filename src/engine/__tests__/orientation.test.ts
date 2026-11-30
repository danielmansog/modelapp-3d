import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { executePushPull } from '../pushPull';
import { executeChamfer } from '../chamfer';
import { computePolygonNormal, dot3 } from '../math';

function rect(model: BRepModel, x1: number, y1: number, x2: number, y2: number, z = 0) {
  return model.addPolygonFace([
    { x: x1, y: y1, z },
    { x: x2, y: y1, z },
    { x: x2, y: y2, z },
    { x: x1, y: y2, z },
  ])!;
}

/**
 * Every face normal points out of the solid:
 *  - outer loops are CCW w.r.t. the stored normal,
 *  - neighbouring faces traverse each shared edge in opposite directions (consistent),
 *  - and V = 1/3 Σ (p·n) A is positive and matches the expected volume.
 */
function expectOutward(model: BRepModel, expectedVolume: number) {
  const directed = new Map<string, string>();
  for (const f of model.faces.values()) {
    const pts = f.outerLoop.map((id) => model.vertices.get(id)!.p);
    expect(dot3(computePolygonNormal(pts), f.normal)).toBeGreaterThan(0.99);
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const k = `${loop[i]}>${loop[(i + 1) % loop.length]}`;
        expect(directed.has(k), `arista recorrida dos veces en el mismo sentido (${f.id})`).toBe(false);
        directed.set(k, f.id);
      }
    }
  }
  for (const k of directed.keys()) {
    const [a, b] = k.split('>');
    expect(directed.has(`${b}>${a}`), 'sólido abierto').toBe(true);
  }
  let v = 0;
  for (const f of model.faces.values()) {
    const p = model.vertices.get(f.outerLoop[0])!.p;
    v += (dot3(p, f.normal) * model.computeFaceArea(f.id)) / 3;
  }
  expect(v).toBeCloseTo(expectedVolume, 6);
}

describe('Orientación de caras tras Empujar/Tirar', () => {
  it('una caja extruida hacia arriba tiene todas las normales hacia fuera', () => {
    const model = new BRepModel();
    executePushPull(model, rect(model, 0, 0, 3, 2).id, 1.5);
    expect(model.faces.size).toBe(6);
    expectOutward(model, 9);
  });

  it('extruir hacia abajo también deja las normales hacia fuera', () => {
    const model = new BRepModel();
    executePushPull(model, rect(model, 0, 0, 2, 2).id, -1);
    expect(model.faces.size).toBe(6);
    expectOutward(model, 4);
  });

  it('un bolsillo hundido en la cara superior orienta paredes y fondo hacia el hueco', () => {
    const model = new BRepModel();
    const top = executePushPull(model, rect(model, 0, 0, 4, 4).id, 2).newFaceId!;
    expect(top).toBeTruthy();
    model.addEdgeLoop(
      [
        { x: 1, y: 1, z: 2 },
        { x: 3, y: 1, z: 2 },
        { x: 3, y: 3, z: 2 },
        { x: 1, y: 3, z: 2 },
      ],
      true
    );
    const inner = Array.from(model.faces.values()).find(
      (f) => Math.abs(model.computeFaceArea(f.id) - 4) < 1e-6 && f.normal.z > 0.99
    )!;
    executePushPull(model, inner.id, -0.5);
    expectOutward(model, 32 - 2);
  });

  it('empujar media cara superior coplanar crea un escalón sin caras laterales extra', () => {
    const model = new BRepModel();
    const top = executePushPull(model, rect(model, 0, 0, 4, 2).id, 2).newFaceId!;
    expect(top).toBeTruthy();
    // Línea diagonal sobre la cara superior: dos triángulos coplanares.
    model.addEdge({ x: 0, y: 0, z: 2 }, { x: 4, y: 2, z: 2 }, { autoFace: true });
    const left = Array.from(model.faces.values()).find(
      (f) => f.normal.z > 0.99 && model.getFaceCentroid(f.id)!.x < 2
    )!;
    expect(left).toBeDefined();

    executePushPull(model, left.id, -0.5);

    // Sólo aparece la pared del escalón: las caras laterales se recortan, no se duplican.
    expect(model.faces.size).toBe(8);
    expectOutward(model, 14);
    const topFaces = Array.from(model.faces.values()).filter((f) => f.normal.z > 0.99);
    expect(topFaces.some((f) => Math.abs(model.getFaceCentroid(f.id)!.z - 1.5) < 1e-6)).toBe(true);
    expect(topFaces.some((f) => Math.abs(model.getFaceCentroid(f.id)!.z - 2) < 1e-6)).toBe(true);
  });

  it('empujar una franja superior que toca el borde recorta las caras laterales', () => {
    const model = new BRepModel();
    const top = executePushPull(model, rect(model, 0, 0, 4, 4).id, 2).newFaceId!;
    expect(top).toBeTruthy();
    // Franja delantera (y = 0..1) separada por una línea recta.
    model.addEdge({ x: 0, y: 1, z: 2 }, { x: 4, y: 1, z: 2 }, { autoFace: true });
    const strip = Array.from(model.faces.values()).find(
      (f) => f.normal.z > 0.99 && Math.abs(model.getFaceCentroid(f.id)!.y - 0.5) < 1e-6
    )!;
    expect(strip).toBeDefined();

    executePushPull(model, strip.id, -0.5);

    expect(model.faces.size).toBe(8);
    expectOutward(model, 30);
  });

  it.each([-0.3, 0.4])('empujar/tirar (%s) media tapa de un tronco con laterales inclinados no cambia su pendiente', (dist) => {
    const model = new BRepModel();
    const p = (x: number, y: number, z: number) => ({ x, y, z });
    // Tronco: base 2x2 y tapa 1x2 (x = 0,5..1,5); los laterales izquierdo y derecho son inclinados.
    const b0 = p(0, 0, 0), b1 = p(2, 0, 0), b2 = p(2, 2, 0), b3 = p(0, 2, 0);
    const t0 = p(0.5, 0, 1), t1 = p(1.5, 0, 1), t2 = p(1.5, 2, 1), t3 = p(0.5, 2, 1);
    model.importRawFaces(
      [
        [b0, b3, b2, b1],
        [t0, t1, t2, t3],
        [b0, b1, t1, t0],
        [b2, b3, t3, t2],
        [b3, b0, t0, t3],
        [b1, b2, t2, t1],
      ].map((points) => ({ points })),
      { placeOnGround: false, softenCoplanar: false }
    );
    model.addEdge(p(1, 0, 1), p(1, 2, 1));
    const left = Array.from(model.faces.values()).find(
      (f) => f.normal.z > 0.99 && model.getFaceCentroid(f.id)!.x < 1
    )!;
    expect(left).toBeDefined();
    const slopedNormal = Array.from(model.faces.values()).find((f) => f.normal.x < -0.5)!.normal;

    executePushPull(model, left.id, dist);

    // El lateral inclinado conserva su plano (x = z / 2): ningún vértice se sale de él.
    const sloped = Array.from(model.faces.values()).filter(
      (f) => dot3(f.normal, slopedNormal) > 0.999
    );
    expect(sloped.length).toBeGreaterThan(0);
    for (const f of sloped) {
      for (const id of f.outerLoop) {
        const q = model.vertices.get(id)!.p;
        expect(q.x).toBeCloseTo(q.z / 2, 6);
      }
    }
    expectOutward(model, 3 + 0.5 * 2 * dist);
  });

  it('una cara con hueco extruida da paredes interiores hacia el hueco', () => {
    const model = new BRepModel();
    rect(model, 0, 0, 4, 4);
    rect(model, 1, 1, 3, 3);
    const ring = Array.from(model.faces.values()).find((f) => f.holes.length === 1)!;
    // Remove the inner face so only the ring is extruded
    for (const f of Array.from(model.faces.values())) if (f.id !== ring.id) model.faces.delete(f.id);
    executePushPull(model, ring.id, 1);
    expectOutward(model, 16 - 4);
  });

  it('subir una tapa existente y luego achaflanar mantiene todo hacia fuera', () => {
    const model = new BRepModel();
    const top = executePushPull(model, rect(model, 0, 0, 2, 2).id, 1).newFaceId!;
    executePushPull(model, top, 1); // pure slide -> 2x2x2
    expectOutward(model, 8);
    const edge = Array.from(model.edges.values()).find((e) => {
      const a = model.vertices.get(e.v1)!.p;
      const b = model.vertices.get(e.v2)!.p;
      return a.z === 2 && b.z === 2 && a.y === 0 && b.y === 0;
    })!;
    expect(executeChamfer(model, edge.id, { mode: 'flat', size: 0.5 }).success).toBe(true);
    expectOutward(model, 8 - 0.25);
  });
});
