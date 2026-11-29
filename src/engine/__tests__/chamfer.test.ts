import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { executePushPull } from '../pushPull';
import { executeChamfer, planChamfer } from '../chamfer';
import { computeSmoothVertexNormals } from '../smoothing';
import { cross3, dot3 } from '../math';

function makeBox(sx: number, sy: number, sz: number): BRepModel {
  const model = new BRepModel();
  const base = model.addPolygonFace([
    { x: 0, y: 0, z: 0 },
    { x: sx, y: 0, z: 0 },
    { x: sx, y: sy, z: 0 },
    { x: 0, y: sy, z: 0 },
  ]);
  executePushPull(model, base!.id, sz);
  return model;
}

function findEdge(model: BRepModel, a: [number, number, number], b: [number, number, number]): string {
  const near = (p: { x: number; y: number; z: number }, q: [number, number, number]) =>
    Math.abs(p.x - q[0]) < 1e-6 && Math.abs(p.y - q[1]) < 1e-6 && Math.abs(p.z - q[2]) < 1e-6;
  for (const e of model.edges.values()) {
    const p1 = model.vertices.get(e.v1)!.p;
    const p2 = model.vertices.get(e.v2)!.p;
    if ((near(p1, a) && near(p2, b)) || (near(p1, b) && near(p2, a))) return e.id;
  }
  throw new Error('edge not found');
}

/** Closed 2-manifold: every face edge exists and is shared by exactly two faces. */
function expectClosed(model: BRepModel) {
  const count = new Map<string, number>();
  for (const f of model.faces.values()) {
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        expect(model.findEdgeBetween(a, b)).toBeDefined();
        const k = a < b ? `${a}:${b}` : `${b}:${a}`;
        count.set(k, (count.get(k) ?? 0) + 1);
      }
    }
  }
  for (const c of count.values()) expect(c).toBe(2);
  for (const e of model.edges.values()) {
    const k = e.v1 < e.v2 ? `${e.v1}:${e.v2}` : `${e.v2}:${e.v1}`;
    expect(count.get(k)).toBe(2);
  }
}

/**
 * Volume of a closed solid by the divergence theorem. Face orientation is propagated
 * across shared edges (loops traverse a shared edge in opposite directions), so it
 * does not depend on the stored face normals being outward.
 */
function volume(model: BRepModel): number {
  const faces = Array.from(model.faces.values());
  /** Directed edges of a face in its effective orientation. */
  const dirOf = (f: (typeof faces)[number], flip: boolean) => {
    const set = new Set<string>();
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const x = loop[i];
        const y = loop[(i + 1) % loop.length];
        set.add(flip ? `${y}>${x}` : `${x}>${y}`);
      }
    }
    return set;
  };
  const flips = new Map<string, boolean>([[faces[0].id, false]]);
  const queue = [faces[0]];
  while (queue.length) {
    const f = queue.shift()!;
    const dirs = dirOf(f, flips.get(f.id)!);
    for (const g of faces) {
      if (flips.has(g.id)) continue;
      for (const k of dirOf(g, false)) {
        const [x, y] = k.split('>');
        const same = dirs.has(`${x}>${y}`);
        const opposite = dirs.has(`${y}>${x}`);
        if (!same && !opposite) continue;
        // Consistent orientation: neighbours traverse a shared edge in opposite directions
        flips.set(g.id, same);
        queue.push(g);
        break;
      }
    }
  }
  let v = 0;
  for (const f of faces) {
    const sign = flips.get(f.id) ? -1 : 1;
    // Signed volume of the cone from the origin over the face, from loop winding only
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const a = model.vertices.get(loop[0])!.p;
        const b = model.vertices.get(loop[i])!.p;
        const c = model.vertices.get(loop[(i + 1) % loop.length])!.p;
        v += (sign * dot3(a, cross3(b, c))) / 6;
      }
    }
  }
  return Math.abs(v);
}

describe('Chaflán y redondeo de aristas', () => {
  it('chaflán recto en la arista superior de un cubo deja un sólido cerrado con el volumen esperado', () => {
    const model = makeBox(2, 2, 2);
    expect(volume(model)).toBeCloseTo(8, 6);
    const edgeId = findEdge(model, [0, 0, 2], [2, 0, 2]);

    const res = executeChamfer(model, edgeId, { mode: 'flat', size: 0.5 });
    expect(res.success).toBe(true);
    expect(res.faceIds.length).toBe(1);
    expect(model.faces.size).toBe(7);
    expect(model.vertices.size).toBe(10);
    expect(model.edges.size).toBe(15);
    expectClosed(model);
    expect(volume(model)).toBeCloseTo(8 - 0.5 * 0.5 * 0.5 * 2, 6);

    const bevel = model.faces.get(res.faceIds[0])!;
    expect(Math.abs(bevel.normal.x)).toBeCloseTo(0, 5);
    expect(bevel.normal.y).toBeCloseTo(-Math.SQRT1_2, 5);
    expect(bevel.normal.z).toBeCloseTo(Math.SQRT1_2, 5);
    expect(model.computeFaceArea(bevel.id)).toBeCloseTo(2 * 0.5 * Math.SQRT2, 6);
  });

  it('redondeo de una arista crea una banda de N caras tangentes y suaviza las aristas interiores', () => {
    const model = makeBox(2, 2, 2);
    const edgeId = findEdge(model, [0, 0, 2], [2, 0, 2]);
    const r = 0.5;
    const n = 8;

    const res = executeChamfer(model, edgeId, { mode: 'round', size: r, segments: n });
    expect(res.success).toBe(true);
    expect(res.faceIds.length).toBe(n);
    expect(model.faces.size).toBe(6 + n);
    expectClosed(model);

    // Inscribed polygon of a quarter circle: removed area = r² − (n/2)·r²·sin(π/2n)… computed exactly
    const sector = 0.5 * r * r * n * Math.sin(Math.PI / 2 / n);
    const removed = r * r - sector;
    expect(volume(model)).toBeCloseTo(8 - removed * 2, 6);

    // All arc points stay at distance r from the fillet axis (y=r, z=2−r)
    for (const fid of res.faceIds) {
      for (const vid of model.faces.get(fid)!.outerLoop) {
        const p = model.vertices.get(vid)!.p;
        expect(Math.hypot(p.y - r, p.z - (2 - r))).toBeCloseTo(r, 6);
      }
    }

    const soft = Array.from(model.edges.values()).filter((e) => e.soft);
    const smooth = soft.filter((e) => e.smooth);
    expect(soft.length).toBe(n + 1);
    expect(smooth.length).toBe(n - 1);
    expect(computeSmoothVertexNormals(model).size).toBe(n);
  });

  it('permite redondear aristas contiguas una tras otra', () => {
    const model = makeBox(2, 2, 2);
    const first = executeChamfer(model, findEdge(model, [0, 0, 2], [2, 0, 2]), { mode: 'flat', size: 0.3 });
    expect(first.success).toBe(true);
    // Vertical edge at x=2,y=2 does not touch the first chamfer; top edge x=2 now ends at the chamfer
    const second = executeChamfer(model, findEdge(model, [2, 0.3, 2], [2, 2, 2]), { mode: 'round', size: 0.2, segments: 4 });
    expect(second.success).toBe(true);
    expectClosed(model);
    expect(volume(model)).toBeLessThan(8 - 0.3 * 0.3 * 2 / 2);
  });

  it('rechaza medidas demasiado grandes y aristas que no separan dos caras', () => {
    const model = makeBox(2, 2, 2);
    const edgeId = findEdge(model, [0, 0, 2], [2, 0, 2]);
    expect(planChamfer(model, edgeId, { mode: 'flat', size: 2.5 }).ok).toBe(false);
    expect(planChamfer(model, edgeId, { mode: 'flat', size: 0 }).ok).toBe(false);

    const flat = new BRepModel();
    flat.addPolygonFace([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 1, z: 0 },
      { x: 0, y: 1, z: 0 },
    ]);
    const anyEdge = Array.from(flat.edges.keys())[0];
    const res = planChamfer(flat, anyEdge, { mode: 'flat', size: 0.1 });
    expect(res.ok).toBe(false);
  });

  it('funciona en aristas cóncavas (esquina interior de una L)', () => {
    // L-shaped profile extruded along Y
    const model = new BRepModel();
    const base = model.addPolygonFace([
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
      { x: 2, y: 0, z: 1 },
      { x: 1, y: 0, z: 1 },
      { x: 1, y: 0, z: 2 },
      { x: 0, y: 0, z: 2 },
    ]);
    // Make sure we extrude towards +Y
    const sign = base!.normal.y > 0 ? 1 : -1;
    executePushPull(model, base!.id, 2 * sign);
    const v0 = volume(model);
    expect(v0).toBeCloseTo(6, 6);

    const inner = findEdge(model, [1, 0, 1], [1, 2, 1]);
    const res = executeChamfer(model, inner, { mode: 'flat', size: 0.25 });
    expect(res.success).toBe(true);
    expectClosed(model);
    // Concave chamfer adds material: 0.25²/2 · 2
    expect(volume(model)).toBeCloseTo(6 + 0.0625, 6);
  });

  describe('esquinas con un bisel previo (unión en inglete)', () => {
    /** Volume from stored normals; equals volume() only when every face points outward. */
    const outwardVolume = (model: BRepModel) => {
      let v = 0;
      for (const f of model.faces.values()) {
        const p = model.vertices.get(f.outerLoop[0])!.p;
        v += (dot3(p, f.normal) * model.computeFaceArea(f.id)) / 3;
      }
      return v;
    };
    const expectSound = (model: BRepModel) => {
      expectClosed(model);
      expect(outwardVolume(model)).toBeCloseTo(volume(model), 6);
    };

    it('redondea la arista de la base que llega a un redondeo existente (mismo radio)', () => {
      const model = makeBox(2, 2, 2);
      expect(executeChamfer(model, findEdge(model, [0, 0, 0], [2, 0, 0]), { mode: 'round', size: 0.4 }).success).toBe(true);
      const res = executeChamfer(model, findEdge(model, [0, 0.4, 0], [0, 2, 0]), { mode: 'round', size: 0.4 });
      expect(res.success).toBe(true);
      // Same radius and segments: the two fillets meet exactly, no patch face
      expect(res.faceIds.length).toBe(8);
      expect(model.faces.size).toBe(6 + 8 + 8);
      expectSound(model);
      // Miter: shared profile lies on the diagonal plane x = y through the corner
      for (const fid of res.faceIds) {
        for (const vid of model.faces.get(fid)!.outerLoop) {
          const p = model.vertices.get(vid)!.p;
          if (p.y < 0.4 + 1e-9 && p.x < 0.4 + 1e-9) expect(p.x).toBeCloseTo(p.y, 6);
        }
      }
    });

    it('dos chaflanes iguales en aristas contiguas dan el volumen exacto', () => {
      const model = makeBox(2, 2, 2);
      executeChamfer(model, findEdge(model, [0, 0, 2], [2, 0, 2]), { mode: 'flat', size: 0.5 });
      const res = executeChamfer(model, findEdge(model, [0, 0.5, 2], [0, 2, 2]), { mode: 'flat', size: 0.5 });
      expect(res.success).toBe(true);
      expectSound(model);
      // 8 − 2·(0.5²/2·2) + overlap (0.5³/3)
      expect(volume(model)).toBeCloseTo(8 - 0.5 + 0.125 / 3, 6);
    });

    it('cierra el hueco con una cara de inglete cuando las medidas son distintas', () => {
      for (const [mode, size] of [
        ['round', 0.2],
        ['round', 0.6],
        ['flat', 0.6],
      ] as const) {
        const model = makeBox(2, 2, 2);
        executeChamfer(model, findEdge(model, [0, 0, 0], [2, 0, 0]), { mode: 'round', size: 0.4 });
        const res = executeChamfer(model, findEdge(model, [0, 0.4, 0], [0, 2, 0]), { mode, size });
        expect(res.success, `${mode} ${size}`).toBe(true);
        expectSound(model);
      }
    });

    it('redondea las cuatro aristas de la base, cada esquina con dos biseles en inglete', () => {
      const model = makeBox(2, 2, 2);
      const r = 0.3;
      expect(executeChamfer(model, findEdge(model, [0, 0, 0], [2, 0, 0]), { mode: 'round', size: r }).success).toBe(true);
      expect(executeChamfer(model, findEdge(model, [2, r, 0], [2, 2, 0]), { mode: 'round', size: r }).success).toBe(true);
      expect(executeChamfer(model, findEdge(model, [0, r, 0], [0, 2, 0]), { mode: 'round', size: r }).success).toBe(true);
      expect(executeChamfer(model, findEdge(model, [r, 2, 0], [2 - r, 2, 0]), { mode: 'round', size: r }).success).toBe(true);
      expectSound(model);
    });

    it('una arista vertical sobre un redondeo de la base también se une en inglete', () => {
      const model = makeBox(2, 2, 2);
      executeChamfer(model, findEdge(model, [0, 0, 0], [2, 0, 0]), { mode: 'round', size: 0.4 });
      const res = executeChamfer(model, findEdge(model, [0, 0, 0.4], [0, 0, 2]), { mode: 'round', size: 0.4 });
      expect(res.success).toBe(true);
      expectSound(model);
    });

    it('rechaza combinaciones cuyos perfiles se cruzarían en la esquina', () => {
      const model = makeBox(2, 2, 2);
      executeChamfer(model, findEdge(model, [0, 0, 0], [2, 0, 0]), { mode: 'round', size: 0.4 });
      const res = planChamfer(model, findEdge(model, [0, 0.4, 0], [0, 2, 0]), { mode: 'flat', size: 0.3 });
      expect(res.ok).toBe(false);
    });

    describe('tercera arista de una esquina (remate de esquina)', () => {
      const cornerBox = (mode: 'round' | 'flat', r: number) => {
        const model = makeBox(3, 2, 1);
        executeChamfer(model, findEdge(model, [0, 0, 1], [3, 0, 1]), { mode, size: r });
        executeChamfer(model, findEdge(model, [0, r, 1], [0, 2, 1]), { mode, size: r });
        return model;
      };

      it('redondea la arista vertical que llega a la esquina de dos redondeos (caso del usuario)', () => {
        const r = 0.3;
        const model = cornerBox('round', r);
        expect(model.faces.size).toBe(22);
        // The requested radius differs: the corner forces the existing radius and segments
        const res = executeChamfer(model, findEdge(model, [0, 0, 0], [0, 0, 1 - r]), { mode: 'round', size: 0.15, segments: 5 });
        expect(res.success).toBe(true);
        expect(res.adjusted).toEqual({ mode: 'round', size: expect.closeTo(r, 9), segments: 8 });
        // 8 strips for the new fillet + 8² triangles for the spherical corner
        expect(res.faceIds.length).toBe(8 + 64);
        expectSound(model);
        // Corner patch lies on the sphere of radius r centred at (r, r, 1 − r)
        for (const fid of res.faceIds.slice(8)) {
          for (const vid of model.faces.get(fid)!.outerLoop) {
            const p = model.vertices.get(vid)!.p;
            expect(Math.hypot(p.x - r, p.y - r, p.z - (1 - r))).toBeCloseTo(r, 6);
          }
        }
      });

      it('con tres chaflanes la esquina se cierra con un triángulo', () => {
        const model = cornerBox('flat', 0.3);
        const res = executeChamfer(model, findEdge(model, [0, 0, 0], [0, 0, 0.7]), { mode: 'flat', size: 0.3 });
        expect(res.success).toBe(true);
        expect(res.faceIds.length).toBe(2);
        expectSound(model);
      });

      it('redondea las 12 aristas de una caja con un volumen próximo al analítico', () => {
        const model = makeBox(3, 2, 1);
        const r = 0.25;
        const o = { mode: 'round' as const, size: r };
        const seq: [[number, number, number], [number, number, number]][] = [
          [[0, 0, 1], [3, 0, 1]],
          [[3, r, 1], [3, 2, 1]],
          [[3 - r, 2, 1], [0, 2, 1]],
          [[0, 2 - r, 1], [0, r, 1]],
          [[0, 0, 0], [3, 0, 0]],
          [[3, r, 0], [3, 2, 0]],
          [[3 - r, 2, 0], [0, 2, 0]],
          [[0, 2 - r, 0], [0, r, 0]],
          [[0, 0, r], [0, 0, 1 - r]],
          [[3, 0, r], [3, 0, 1 - r]],
          [[3, 2, r], [3, 2, 1 - r]],
          [[0, 2, r], [0, 2, 1 - r]],
        ];
        for (const [a, b] of seq) {
          const res = executeChamfer(model, findEdge(model, a, b), o);
          expect(res.success, `${a} → ${b}: ${res.reason ?? ''}`).toBe(true);
        }
        expect(model.faces.size).toBe(6 + 12 * 8 + 8 * 64);
        expectSound(model);
        // Exact rounded box: inner box + slabs + quarter cylinders + sphere
        const [a, b, c] = [3 - 2 * r, 2 - 2 * r, 1 - 2 * r];
        const exact = a * b * c + 2 * r * (a * b + b * c + a * c) + Math.PI * r * r * (a + b + c) + (4 / 3) * Math.PI * r ** 3;
        expect(volume(model)).toBeLessThan(exact);
        expect(volume(model)).toBeGreaterThan(exact - 0.02);
      });
    });
  });
});
