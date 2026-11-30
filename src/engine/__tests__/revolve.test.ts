import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { buildRevolveMesh, profilesFromFaces, revolveAxisProblem, revolveProfiles } from '../revolve';
import { computePolygonNormal, dot3 } from '../math';
import { Vec3 } from '../types';

function rectXZ(
  model: BRepModel,
  x1: number,
  x2: number,
  z1: number,
  z2: number,
  y = 0
) {
  return model.addPolygonFace([
    { x: x1, y, z: z1 },
    { x: x1, y, z: z2 },
    { x: x2, y, z: z2 },
    { x: x2, y, z: z1 },
  ])!;
}

/** Malla cerrada: cada arista se recorre una vez en cada sentido. */
function expectClosed(model: BRepModel): void {
  const directed = new Map<string, string>();
  for (const f of model.faces.values()) {
    for (const loop of [f.outerLoop, ...f.holes]) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        const key = `${a}>${b}`;
        expect(directed.has(key), `arista recorrida dos veces en el mismo sentido (${f.id})`).toBe(false);
        directed.set(key, f.id);
      }
    }
  }
  for (const key of directed.keys()) {
    const [a, b] = key.split('>');
    expect(directed.has(`${b}>${a}`), `borde abierto en ${key}`).toBe(true);
  }
}

function expectOutward(model: BRepModel): number {
  let volume = 0;
  for (const f of model.faces.values()) {
    const plane = f.outerLoop.map((id) => model.vertices.get(id)!.p);
    expect(dot3(computePolygonNormal(plane), f.normal)).toBeGreaterThan(0.99);
    for (const hole of f.holes) {
      const pts = hole.map((id) => model.vertices.get(id)!.p);
      expect(dot3(computePolygonNormal(pts), f.normal)).toBeLessThan(-0.99);
    }
    volume += (dot3(plane[0], f.normal) * model.computeFaceArea(f.id)) / 3;
  }
  expect(volume).toBeGreaterThan(0);
  return volume;
}

function expectSolid(model: BRepModel): number {
  expectClosed(model);
  return expectOutward(model);
}

function fullAnnulusVolume(segments: number, r1: number, r2: number, height: number): number {
  return segments * 0.5 * Math.sin((Math.PI * 2) / segments) * (r2 * r2 - r1 * r1) * height;
}

function sectorAnnulusVolume(
  segments: number,
  angle: number,
  r1: number,
  r2: number,
  height: number
): number {
  return segments * 0.5 * Math.sin(angle / segments) * (r2 * r2 - r1 * r1) * height;
}

describe('Figuras de revolución', () => {
  it('un perfil rectangular barrido 360° crea un anillo cerrado con el volumen esperado', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);
    expect(profiles).toHaveLength(1);

    const result = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI * 2,
      24
    );

    expect(result).not.toBeNull();
    expect(model.faces.has(source.id)).toBe(false);
    expect(model.faces.size).toBe(4 * 24 * 2);
    expect(expectSolid(model)).toBeCloseTo(fullAnnulusVolume(24, 1, 2, 1), 6);
  });

  it('orienta las caras hacia fuera aunque el perfil esté invertido', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    model.reverseFace(source.id);
    const profiles = profilesFromFaces(model, [source.id]);

    const result = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI * 2,
      24
    );

    expect(result).not.toBeNull();
    expect(expectSolid(model)).toBeCloseTo(fullAnnulusVolume(24, 1, 2, 1), 6);
  });

  it('una revolución parcial de 90° añade tapas y deja un sólido cerrado', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);
    const angle = Math.PI / 2;

    const result = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      angle,
      8
    );

    expect(result).not.toBeNull();
    expect(model.faces.size).toBe(4 * 8 * 2 + 2);
    expect(expectSolid(model)).toBeCloseTo(sectorAnnulusVolume(8, angle, 1, 2, 1), 6);
  });

  it('un perfil que toca el eje se suelda en el eje y sigue siendo un sólido cerrado', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 0, 1, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);

    const result = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI * 2,
      24
    );

    expect(result).not.toBeNull();
    // Los tramos apoyados en el eje son degenerados y desaparecen.
    expect(model.faces.size).toBe(4 * 24);
    expect(expectSolid(model)).toBeCloseTo(fullAnnulusVolume(24, 0, 1, 1), 6);
  });

  it('un perfil con hueco genera las superficies interiores y tapas con hueco', () => {
    const model = new BRepModel();
    rectXZ(model, 1, 3, 0, 1);
    rectXZ(model, 1.5, 2.5, 0.25, 0.75);
    const ring = Array.from(model.faces.values()).find((f) => f.holes.length === 1)!;
    expect(ring).toBeDefined();
    expect(model.computeFaceArea(ring.id)).toBeCloseTo(1.5, 6);

    const profiles = profilesFromFaces(model, [ring.id]);
    const segments = 24;
    const scale = segments * 0.5 * Math.sin((Math.PI * 2) / segments);
    const expected = scale * 6; // Σ (r2² - r1²) * altura de cada banda

    const full = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI * 2,
      segments
    );

    expect(full).not.toBeNull();
    expect(expectSolid(model)).toBeCloseTo(expected, 6);

    // La misma figura en un cuarto de vuelta cierra con tapas que tienen hueco.
    const partialModel = new BRepModel();
    rectXZ(partialModel, 1, 3, 0, 1);
    rectXZ(partialModel, 1.5, 2.5, 0.25, 0.75);
    const partialRing = Array.from(partialModel.faces.values()).find((f) => f.holes.length === 1)!;
    const partialProfiles = profilesFromFaces(partialModel, [partialRing.id]);
    const angle = Math.PI / 2;
    const partial = revolveProfiles(
      partialModel,
      partialProfiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      angle,
      12
    );

    expect(partial).not.toBeNull();
    expect(expectSolid(partialModel)).toBeCloseTo(
      sectorAnnulusVolume(12, angle, 1, 3, 1) - sectorAnnulusVolume(12, angle, 1.5, 2.5, 0.5),
      6
    );
  });

  it('un ángulo negativo barre en sentido contrario con el mismo volumen', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);
    const angle = -Math.PI / 2;

    const result = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      angle,
      8
    );

    expect(result).not.toBeNull();
    expect(expectSolid(model)).toBeCloseTo(sectorAnnulusVolume(8, Math.abs(angle), 1, 2, 1), 6);
  });

  it('respeta el material y el objeto del perfil de origen', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    source.frontMaterial = 'col_red';
    source.backMaterial = 'col_blue';
    model.createGroup(
      {
        edges: new Set(model.getFaceBoundingEdgeIds(source)),
        faces: new Set([source.id]),
        guides: new Set(),
        dimensions: new Set(),
      },
      'Perfil'
    );

    const profiles = profilesFromFaces(model, [source.id]);
    const result = revolveProfiles(
      model,
      profiles,
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI,
      8
    );

    expect(result).not.toBeNull();
    const faces = result!.faceIds.map((id) => model.faces.get(id)!);
    expect(faces.every((f) => f.frontMaterial === 'col_red')).toBe(true);
    expect(faces.every((f) => f.backMaterial === 'col_blue')).toBe(true);
    const group = Array.from(model.groups.values())[0];
    expect(group).toBeDefined();
    expect(result!.faceIds.every((id) => group.faceIds.includes(id))).toBe(true);
  });

  it('una vuelta completa apoyada en el eje no deja aristas sueltas sobre el eje', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 0, 1, 0, 1);
    revolveProfiles(
      model,
      profilesFromFaces(model, [source.id]),
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI * 2,
      24
    );

    for (const edge of model.edges.values()) {
      expect(model.getFacesForEdge(edge.id).length, `arista suelta ${edge.id}`).toBeGreaterThan(0);
    }
    expect(expectSolid(model)).toBeCloseTo(fullAnnulusVolume(24, 0, 1, 1), 6);
  });

  it('rechaza un perfil que cruza el eje sin tocar el modelo', () => {
    const model = new BRepModel();
    const source = rectXZ(model, -1, 2, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);
    const origin = { x: 0, y: 0, z: 0 };
    const axis = { x: 0, y: 0, z: 1 };

    expect(revolveAxisProblem(profiles[0], origin, axis)).toMatch(/cruza el eje/);
    expect(revolveProfiles(model, profiles, origin, axis, Math.PI * 2, 16)).toBeNull();
    expect(model.faces.size).toBe(1);
    expect(model.faces.has(source.id)).toBe(true);
  });

  it('rechaza un eje perpendicular al plano del perfil', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);
    const origin = { x: 0, y: 0, z: 0 };
    const axis = { x: 0, y: 1, z: 0 };

    expect(revolveAxisProblem(profiles[0], origin, axis)).toMatch(/perpendicular/);
    expect(buildRevolveMesh(profiles[0], origin, axis, Math.PI * 2, 16)).toBeNull();
  });

  it('acepta un eje que no está en el plano del perfil si no lo atraviesa', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    const profiles = profilesFromFaces(model, [source.id]);
    const origin = { x: 0, y: 0.5, z: 0 };
    const axis = { x: 0, y: 0, z: 1 };

    expect(revolveAxisProblem(profiles[0], origin, axis)).toBeNull();
    expect(revolveProfiles(model, profiles, origin, axis, Math.PI / 2, 8)).not.toBeNull();
    expectSolid(model);
  });

  it('con pocos segmentos deja facetada la superficie lateral pero oculta las coronas planas', () => {
    const model = new BRepModel();
    const source = rectXZ(model, 1, 2, 0, 1);
    revolveProfiles(
      model,
      profilesFromFaces(model, [source.id]),
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 1 },
      Math.PI * 2,
      4
    );

    const meridians = Array.from(model.edges.values()).filter((e) => {
      const a = model.vertices.get(e.v1)!.p;
      const b = model.vertices.get(e.v2)!.p;
      // Uniones entre bandas: aristas del perfil girado, en un plano que contiene al eje.
      return Math.abs(a.x * b.y - a.y * b.x) < 1e-9 && (a.x * b.x + a.y * b.y) > 0;
    });
    const vertical = meridians.filter((e) => {
      const a = model.vertices.get(e.v1)!.p;
      const b = model.vertices.get(e.v2)!.p;
      return Math.abs(a.z - b.z) > 1e-9;
    });
    const flat = meridians.filter((e) => !vertical.includes(e));
    expect(vertical.length).toBe(8);
    expect(flat.length).toBe(8);
    expect(vertical.every((e) => !e.soft)).toBe(true);
    expect(flat.every((e) => e.soft)).toBe(true);
  });

  it('un perfil con un vértice en el eje deja las tapas con todas sus aristas visibles', () => {
    for (const reversed of [false, true]) {
      const model = new BRepModel();
      const source = model.addPolygonFace([
        { x: 0, y: 0, z: 0 },
        { x: 2, y: 0, z: 0 },
        { x: 2, y: 0, z: 3 },
      ])!;
      if (reversed) model.reverseFace(source.id);
      revolveProfiles(
        model,
        profilesFromFaces(model, [source.id]),
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        Math.PI * 1.5,
        24
      );

      expectSolid(model);
      const caps = Array.from(model.faces.values()).filter((f) => {
        const pts = f.outerLoop.map((id) => model.vertices.get(id)!.p);
        return (
          pts.every((p) => Math.abs(p.y) < 1e-9) || pts.every((p) => Math.abs(p.x) < 1e-9)
        );
      });
      expect(caps).toHaveLength(2);
      for (const cap of caps) {
        for (const edgeId of model.getFaceBoundingEdgeIds(cap)) {
          const edge = model.edges.get(edgeId)!;
          expect(edge.soft || edge.smooth, `arista de tapa oculta (invertido: ${reversed})`).toBeFalsy();
        }
      }
    }
  });
});
