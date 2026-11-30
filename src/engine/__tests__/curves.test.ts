import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { executePushPull } from '../pushPull';
import { moveEntities, rotateEntities, scaleEntities } from '../transforms';
import { attachCurve, curvePoints, getCurveLayout, setCurveSegments } from '../curves';
import { Curve, SelectionState, Vec3 } from '../types';
import { computePolygonNormal, dot3 } from '../math';

type CurveData = Omit<Curve, 'id'>;

const circleData = (center: Vec3, radius: number, segments: number): CurveData => ({
  kind: 'circle',
  center,
  normal: { x: 0, y: 0, z: 1 },
  startDir: { x: 1, y: 0, z: 0 },
  radius,
  sweep: Math.PI * 2,
  segments,
});

/** Dibuja la curva como lo hacen las herramientas (cadena de aristas + caras automáticas). */
function drawCurve(model: BRepModel, data: CurveData): Curve {
  const edges = model.addEdgeLoop(curvePoints(data), data.kind === 'circle', { autoFace: true });
  const curve = attachCurve(model, data, edges);
  expect(curve).not.toBeNull();
  return curve!;
}

function curveEdgeCount(model: BRepModel, curveId: string): number {
  return Array.from(model.edges.values()).filter((e) => e.curveId === curveId).length;
}

function totalArea(model: BRepModel): number {
  let a = 0;
  for (const f of model.faces.values()) a += model.computeFaceArea(f.id);
  return a;
}

/** Sólido cerrado, normales hacia fuera y volumen esperado (como en orientation.test.ts). */
function expectClosedOutward(model: BRepModel, expectedVolume: number) {
  const directed = new Set<string>();
  for (const f of model.faces.values()) {
    const pts = f.outerLoop.map((id) => model.vertices.get(id)!.p);
    expect(dot3(computePolygonNormal(pts), f.normal)).toBeGreaterThan(0.99);
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const k = `${loop[i]}>${loop[(i + 1) % loop.length]}`;
        expect(directed.has(k), 'arista recorrida dos veces en el mismo sentido').toBe(false);
        directed.add(k);
      }
    }
  }
  for (const k of directed) {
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

const polygonArea = (n: number, r: number) => 0.5 * n * r * r * Math.sin((2 * Math.PI) / n);

function selectAll(model: BRepModel): SelectionState {
  return { edges: new Set(model.edges.keys()), faces: new Set(model.faces.keys()), guides: new Set() };
}

describe('Curvas: cambiar el número de segmentos', () => {
  it('regenera un círculo con su cara', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    expect(model.faces.size).toBe(1);

    const res = setCurveSegments(model, c.id, 48);
    expect(res.ok).toBe(true);
    expect(curveEdgeCount(model, c.id)).toBe(48);
    expect(model.edges.size).toBe(48);
    expect(model.vertices.size).toBe(48);
    expect(model.faces.size).toBe(1);
    const face = Array.from(model.faces.values())[0];
    expect(face.outerLoop.length).toBe(48);
    expect(face.normal.z).toBeGreaterThan(0.99);
    // Área de un polígono regular de 48 lados inscrito en r = 1.
    expect(model.computeFaceArea(face.id)).toBeCloseTo(0.5 * 48 * Math.sin((2 * Math.PI) / 48), 6);
    expect(getCurveLayout(model, c.id)).not.toBeNull();

    expect(setCurveSegments(model, c.id, 6).ok).toBe(true);
    expect(model.edges.size).toBe(6);
    expect(model.computeFaceArea(face.id)).toBeCloseTo(0.5 * 6 * Math.sin(Math.PI / 3), 6);
  });

  it('actualiza el agujero de la cara exterior cuando el círculo está sobre otra cara', () => {
    const model = new BRepModel();
    model.addPolygonFace([
      { x: -3, y: -3, z: 0 },
      { x: 3, y: -3, z: 0 },
      { x: 3, y: 3, z: 0 },
      { x: -3, y: 3, z: 0 },
    ]);
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 8));
    expect(model.faces.size).toBe(2);
    const before = totalArea(model);

    expect(setCurveSegments(model, c.id, 32).ok).toBe(true);
    expect(model.faces.size).toBe(2);
    const faces = Array.from(model.faces.values());
    const ring = faces.find((f) => f.holes.length === 1)!;
    const disk = faces.find((f) => f.holes.length === 0)!;
    expect(ring.holes[0].length).toBe(32);
    expect(disk.outerLoop.length).toBe(32);
    // El total (anillo + disco) sigue siendo el cuadrado completo.
    expect(totalArea(model)).toBeCloseTo(before, 6);
    expect(totalArea(model)).toBeCloseTo(36, 6);
  });

  it('regenera un arco conservando sus extremos', () => {
    const model = new BRepModel();
    const data: CurveData = {
      kind: 'arc',
      center: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      startDir: { x: 1, y: 0, z: 0 },
      radius: 2,
      sweep: Math.PI,
      segments: 8,
    };
    const pts = curvePoints(data);
    const c = drawCurve(model, data);
    // Cerrar el arco con su cuerda para obtener una cara en forma de D.
    model.addEdge(pts[pts.length - 1], pts[0], { autoFace: true });
    expect(model.faces.size).toBe(1);
    const endIds = getCurveLayout(model, c.id)!.vertexIds;
    const [startId, endId] = [endIds[0], endIds[endIds.length - 1]];

    expect(setCurveSegments(model, c.id, 24).ok).toBe(true);
    const layout = getCurveLayout(model, c.id)!;
    expect(layout.vertexIds.length).toBe(25);
    expect(layout.vertexIds[0]).toBe(startId);
    expect(layout.vertexIds[24]).toBe(endId);
    expect(model.faces.size).toBe(1);
    const face = Array.from(model.faces.values())[0];
    expect(face.outerLoop.length).toBe(25);
    const segArea = (n: number) => 0.5 * 4 * n * Math.sin(Math.PI / n);
    expect(model.computeFaceArea(face.id)).toBeCloseTo(segArea(24), 6);
  });

  it('regenera un cilindro extruido: base, tapa y caras laterales', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    executePushPull(model, Array.from(model.faces.keys())[0], 2);
    expect(model.faces.size).toBe(14);
    expectClosedOutward(model, polygonArea(12, 1) * 2);

    const res = setCurveSegments(model, c.id, 32);
    expect(res.ok).toBe(true);
    expect(model.faces.size).toBe(34);
    expect(model.edges.size).toBe(32 * 3);
    expect(model.vertices.size).toBe(64);
    expectClosedOutward(model, polygonArea(32, 1) * 2);
    expect(getCurveLayout(model, c.id)).not.toBeNull();

    expect(setCurveSegments(model, c.id, 6).ok).toBe(true);
    expect(model.faces.size).toBe(8);
    expectClosedOutward(model, polygonArea(6, 1) * 2);
  });

  it('regenera un cilindro extruido hacia abajo', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 1, y: 2, z: 0 }, 0.5, 8));
    executePushPull(model, Array.from(model.faces.keys())[0], -1.5);
    expect(setCurveSegments(model, c.id, 20).ok).toBe(true);
    expect(model.faces.size).toBe(22);
    expectClosedOutward(model, polygonArea(20, 0.5) * 1.5);
  });

  it('regenera una pieza en D (arco con cuerda) extruida', () => {
    const model = new BRepModel();
    const data: CurveData = {
      kind: 'arc',
      center: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      startDir: { x: 1, y: 0, z: 0 },
      radius: 2,
      sweep: Math.PI,
      segments: 8,
    };
    const pts = curvePoints(data);
    const c = drawCurve(model, data);
    model.addEdge(pts[pts.length - 1], pts[0], { autoFace: true });
    executePushPull(model, Array.from(model.faces.keys())[0], 1);
    const segArea = (n: number) => 0.5 * 4 * n * Math.sin(Math.PI / n);
    expectClosedOutward(model, segArea(8));

    expect(setCurveSegments(model, c.id, 24).ok).toBe(true);
    // Base y tapa + 24 laterales curvos + el lateral plano de la cuerda.
    expect(model.faces.size).toBe(27);
    expectClosedOutward(model, segArea(24));
  });

  it('empujar la tapa otra vez alarga el cilindro y sigue siendo regenerable', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    const res1 = executePushPull(model, Array.from(model.faces.keys())[0], 1);
    executePushPull(model, res1.newFaceId!, 1);
    expect(setCurveSegments(model, c.id, 24).ok).toBe(true);
    expectClosedOutward(model, polygonArea(24, 1) * 2);
  });

  it('rechaza un cilindro con una línea unida a la tapa sin tocar el modelo', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    executePushPull(model, Array.from(model.faces.keys())[0], 1);
    model.addEdge({ x: 1, y: 0, z: 1 }, { x: 3, y: 0, z: 1 }, { autoFace: true });
    const snapshot = JSON.stringify(model.serialize());

    const res = setCurveSegments(model, c.id, 24);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/extrusión simple/);
    expect(JSON.stringify(model.serialize())).toBe(snapshot);
  });

  it('rechaza un círculo con una línea unida a un vértice', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    model.addEdge({ x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { autoFace: true });
    const snapshot = JSON.stringify(model.serialize());
    expect(setCurveSegments(model, c.id, 24).ok).toBe(false);
    expect(JSON.stringify(model.serialize())).toBe(snapshot);
  });

  it('rechaza valores fuera de rango', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    expect(setCurveSegments(model, c.id, 2).ok).toBe(false);
    expect(setCurveSegments(model, c.id, 1000).ok).toBe(false);
  });
});

describe('Curvas: transformaciones y guardado', () => {
  it('sigue siendo curva tras mover, rotar y escalar de forma uniforme', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));

    moveEntities(model, selectAll(model), { x: 2, y: 1, z: 0.5 });
    expect(getCurveLayout(model, c.id)).not.toBeNull();
    rotateEntities(model, selectAll(model), { x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, Math.PI / 3);
    expect(getCurveLayout(model, c.id)).not.toBeNull();
    scaleEntities(model, selectAll(model), { x: 0, y: 0, z: 0 }, { x: 2, y: 2, z: 2 });
    const layout = getCurveLayout(model, c.id);
    expect(layout).not.toBeNull();
    expect(layout!.curve.radius).toBeCloseTo(2, 9);

    expect(setCurveSegments(model, c.id, 30).ok).toBe(true);
    expect(model.faces.size).toBe(1);
  });

  it('deja de ser curva con un escalado no uniforme en su plano', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    scaleEntities(model, selectAll(model), { x: 0, y: 0, z: 0 }, { x: 2, y: 1, z: 1 });
    expect(getCurveLayout(model, c.id)).toBeNull();
    expect(model.curves.size).toBe(0);
  });

  it('una copia con Ctrl tiene su propia curva', () => {
    const model = new BRepModel();
    drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    moveEntities(model, selectAll(model), { x: 5, y: 0, z: 0 }, true);
    expect(model.curves.size).toBe(2);
    for (const id of model.curves.keys()) expect(getCurveLayout(model, id)).not.toBeNull();
  });

  it('se conserva al guardar y abrir', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 1, y: 1, z: 0 }, 0.5, 16));
    const copy = new BRepModel();
    copy.deserialize(JSON.parse(JSON.stringify(model.serialize())));
    expect(getCurveLayout(copy, c.id)).not.toBeNull();
    expect(setCurveSegments(copy, c.id, 8).ok).toBe(true);
  });

  it('cortar el círculo con una línea lo convierte en aristas sueltas', () => {
    const model = new BRepModel();
    const c = drawCurve(model, circleData({ x: 0, y: 0, z: 0 }, 1, 12));
    model.addEdge({ x: -2, y: 0.1, z: 0 }, { x: 2, y: 0.1, z: 0 }, { autoFace: true });
    expect(getCurveLayout(model, c.id)).toBeNull();
    expect(setCurveSegments(model, c.id, 24).ok).toBe(false);
  });
});
