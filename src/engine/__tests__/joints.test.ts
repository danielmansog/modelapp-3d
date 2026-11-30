import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { EntityGroup, SelectionState, Vec3 } from '../types';
import { groupSolidVolume, isClosedSolid } from '../solidTools';
import {
  applyJoint,
  findJointContact,
  generateJointGeometry,
  jointSolidVolume,
  JointContact,
  JointOptions,
  JointType,
} from '../joints';

function emptySelection(): SelectionState {
  return {
    edges: new Set(),
    faces: new Set(),
    guides: new Set(),
    dimensions: new Set(),
    groups: new Set(),
  };
}

function addBoxFaces(
  model: BRepModel,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): string[] {
  const p = (x: number, y: number, z: number) => ({ x, y, z });
  const p000 = p(x0, y0, z0);
  const p100 = p(x1, y0, z0);
  const p110 = p(x1, y1, z0);
  const p010 = p(x0, y1, z0);
  const p001 = p(x0, y0, z1);
  const p101 = p(x1, y0, z1);
  const p111 = p(x1, y1, z1);
  const p011 = p(x0, y1, z1);

  return model.importRawFaces(
    [
      [p000, p010, p110, p100],
      [p001, p101, p111, p011],
      [p000, p100, p101, p001],
      [p010, p011, p111, p110],
      [p000, p001, p011, p010],
      [p100, p110, p111, p101],
    ].map((points) => ({ points })),
    { placeOnGround: false, softenCoplanar: false }
  ).faceIds;
}

function addBoxGroup(
  model: BRepModel,
  name: string,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): EntityGroup {
  const faces = addBoxFaces(model, x0, x1, y0, y1, z0, z1);
  const selection = emptySelection();
  for (const id of faces) selection.faces.add(id);
  const group = model.createGroup(selection, name);
  expect(group).not.toBeNull();
  return group!;
}

function faceWithNormal(
  model: BRepModel,
  group: EntityGroup,
  normal: Vec3,
  planeConstant: number
): string {
  for (const faceId of group.faceIds) {
    const face = model.faces.get(faceId);
    if (!face) continue;
    if (face.normal.x * normal.x + face.normal.y * normal.y + face.normal.z * normal.z < 0.999) {
      continue;
    }
    const p = model.vertices.get(face.outerLoop[0])?.p;
    if (!p) continue;
    const c =
      p.x * Math.abs(normal.x) + p.y * Math.abs(normal.y) + p.z * Math.abs(normal.z);
    if (Math.abs(c - planeConstant) < 1e-6) return faceId;
  }
  throw new Error('No se encontró la cara esperada');
}

interface Scene {
  model: BRepModel;
  a: EntityGroup;
  b: EntityGroup;
  contact: JointContact;
}

function makeScene(separation = 0): Scene {
  const model = new BRepModel();
  const a = addBoxGroup(model, 'Pieza A', 0, 0.02, 0, 0.02, 0, 0.01);
  const b = addBoxGroup(
    model,
    'Pieza B',
    0,
    0.02,
    0,
    0.02,
    0.01 + separation,
    0.02 + separation
  );
  const faceA = faceWithNormal(model, a, { x: 0, y: 0, z: 1 }, 0.01);
  const faceB = faceWithNormal(model, b, { x: 0, y: 0, z: -1 }, 0.01 + separation);
  const result = findJointContact(model, faceA, faceB);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return { model, a, b, contact: result.contact };
}

const BASE_OPTIONS: JointOptions = {
  type: 'dowel',
  size: 0.004,
  depth: 0.005,
  clearance: 0.0002,
  chamfer: 0.0005,
  segments: 24,
  angle: 0,
};

function localCoords(contact: JointContact, p: Vec3) {
  const rel = { x: p.x - contact.origin.x, y: p.y - contact.origin.y, z: p.z - contact.origin.z };
  return {
    u: rel.x * contact.u.x + rel.y * contact.u.y + rel.z * contact.u.z,
    v: rel.x * contact.v.x + rel.y * contact.v.y + rel.z * contact.v.z,
    w: rel.x * contact.normal.x + rel.y * contact.normal.y + rel.z * contact.normal.z,
  };
}

function maxRadiusAtDepth(
  contact: JointContact,
  polygons: Vec3[][],
  wTarget: number
): number {
  let radius = 0;
  for (const loop of polygons) {
    for (const p of loop) {
      const local = localCoords(contact, p);
      if (Math.abs(local.w - wTarget) < 1e-6) {
        radius = Math.max(radius, Math.hypot(local.u, local.v));
      }
    }
  }
  return radius;
}

describe('Uniones entre piezas', () => {
  it('encuentra el contacto entre dos caras enfrentadas y mide la separación', () => {
    const scene = makeScene(0);
    expect(scene.contact.separation).toBeCloseTo(0, 6);
    expect(scene.contact.normal.z).toBeCloseTo(1, 6);
    expect(scene.contact.groupAId).toBe(scene.a.id);
    expect(scene.contact.groupBId).toBe(scene.b.id);

    const separated = makeScene(0.002);
    expect(separated.contact.separation).toBeCloseTo(0.002, 6);
  });

  it('rechaza caras del mismo objeto, no paralelas o que se solapan', () => {
    const model = new BRepModel();
    const box = addBoxGroup(model, 'Caja', 0, 0.02, 0, 0.02, 0, 0.02);
    const faces = Array.from(box.faceIds);
    const first = faces[0];
    expect(findJointContact(model, first, first).ok).toBe(false);

    const side = faceWithNormal(model, box, { x: 1, y: 0, z: 0 }, 0.02);
    const top = faceWithNormal(model, box, { x: 0, y: 0, z: 1 }, 0.02);
    const res = findJointContact(model, top, side);
    expect(res.ok).toBe(false);
  });

  const types: JointType[] = ['dowel', 'rect', 'dovetail', 'loosePin'];
  for (const type of types) {
    it(`crea una unión de tipo ${type} en contacto con sólidos cerrados`, () => {
      const scene = makeScene(0);
      const volumeA = groupSolidVolume(scene.model, scene.a.id);
      const volumeB = groupSolidVolume(scene.model, scene.b.id);
      const options = { ...BASE_OPTIONS, type };
      const geometry = generateJointGeometry(scene.contact, options);
      expect(geometry).not.toBeNull();
      const femaleVolume = geometry!.expectedVolume;
      const maleVolume = jointSolidVolume(geometry!.male);
      expect(femaleVolume).toBeGreaterThan(0);
      expect(maleVolume).toBeGreaterThan(0);

      const res = applyJoint(scene.model, scene.contact, options);
      expect(res.ok).toBe(true);
      expect(res.groupIds.length).toBe(type === 'loosePin' ? 3 : 2);
      for (const id of res.groupIds) {
        expect(isClosedSolid(scene.model, id)).toBe(true);
      }

      const newA = res.groupIds[0];
      const newB = res.groupIds[1];
      const newAVolume = groupSolidVolume(scene.model, newA);
      const newBVolume = groupSolidVolume(scene.model, newB);
      expect(newBVolume).toBeLessThan(volumeB);
      expect(volumeB - newBVolume).toBeCloseTo(femaleVolume, 8);

      if (type === 'loosePin') {
        expect(newAVolume).toBeLessThan(volumeA);
        expect(volumeA - newAVolume).toBeCloseTo(geometry!.holeAExpectedVolume!, 9);
        expect(groupSolidVolume(scene.model, res.groupIds[2])).toBeCloseTo(maleVolume, 8);
        expect(scene.model.groups.get(res.groupIds[2])!.name).toBe('Clavija');
      } else {
        expect(newAVolume).toBeGreaterThan(volumeA);
        expect(scene.model.groups.get(newA)!.name).toBe('Pieza A');
        expect(scene.model.groups.get(newB)!.name).toBe('Pieza B');
      }
    });

    it(`crea una unión de tipo ${type} con las piezas separadas`, () => {
      const scene = makeScene(0.002);
      const options = { ...BASE_OPTIONS, type };
      const res = applyJoint(scene.model, scene.contact, options);
      expect(res.ok).toBe(true);
      for (const id of res.groupIds) {
        expect(isClosedSolid(scene.model, id)).toBe(true);
      }
    });
  }

  it('mide la holgura por lado en la hembra para 0,1, 0,2 y 0,3 mm', () => {
    const scene = makeScene(0);
    for (const clearance of [0.0001, 0.0002, 0.0003]) {
      const options = { ...BASE_OPTIONS, clearance, chamfer: 0 };
      const geometry = generateJointGeometry(scene.contact, options);
      expect(geometry).not.toBeNull();
      // El fondo del agujero está `clearance` más abajo que la punta del macho.
      const radius = maxRadiusAtDepth(
        scene.contact,
        geometry!.female,
        scene.contact.separation + options.depth + clearance
      );
      const expected = options.size / 2 + clearance;
      expect(Math.abs(radius - expected)).toBeLessThan(1e-4);
    }
  });

  it('mide la misma holgura por lado en todos los lados de los cuatro tipos de encaje', () => {
    const scene = makeScene(0);
    const clearance = 0.0002;
    for (const type of types) {
      const options = { ...BASE_OPTIONS, type, clearance, chamfer: 0 };
      const geometry = generateJointGeometry(scene.contact, options)!;
      // buildPrism devuelve la tapa superior (mayor w) en la posición 1, en sentido CCW.
      const male = geometry.male[1].map((p) => localCoords(scene.contact, p));
      const female = geometry.female[1].map((p) => localCoords(scene.contact, p));
      expect(female.length).toBe(male.length);
      for (let i = 0; i < male.length; i++) {
        const a = male[i];
        const b = male[(i + 1) % male.length];
        const len = Math.hypot(b.u - a.u, b.v - a.v);
        if (len < 1e-9) continue;
        const nu = (b.v - a.v) / len;
        const nv = -(b.u - a.u) / len;
        for (const f of [female[i], female[(i + 1) % female.length]]) {
          const dist = (f.u - a.u) * nu + (f.v - a.v) * nv;
          expect(dist).toBeCloseTo(clearance, 9);
        }
      }
    }
  });

  it('deja la holgura también en el fondo de los agujeros (sentido de la normal)', () => {
    const scene = makeScene(0);
    const clearance = 0.0002;
    const wRange = (polygons: Vec3[][]) => {
      let min = Infinity;
      let max = -Infinity;
      const { origin, normal } = scene.contact;
      for (const loop of polygons) {
        for (const p of loop) {
          const w =
            (p.x - origin.x) * normal.x + (p.y - origin.y) * normal.y + (p.z - origin.z) * normal.z;
          min = Math.min(min, w);
          max = Math.max(max, w);
        }
      }
      return { min, max };
    };
    for (const type of types) {
      const geometry = generateJointGeometry(scene.contact, { ...BASE_OPTIONS, type, clearance })!;
      const male = wRange(geometry.male);
      expect(wRange(geometry.female).max - male.max).toBeCloseTo(clearance, 9);
      if (type === 'loosePin') {
        expect(male.min - wRange(geometry.holeA!).min).toBeCloseTo(clearance, 9);
      }
    }
  });

  it('revierte y avisa si el agujero atraviesa la pieza', () => {
    const scene = makeScene(0);
    const beforeA = groupSolidVolume(scene.model, scene.a.id);
    const beforeB = groupSolidVolume(scene.model, scene.b.id);
    const res = applyJoint(scene.model, scene.contact, {
      ...BASE_OPTIONS,
      depth: 0.02,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('La unión atraviesa la pieza: reduce la profundidad');
    expect(scene.model.groups.size).toBe(2);
    expect(groupSolidVolume(scene.model, scene.a.id)).toBeCloseTo(beforeA, 9);
    expect(groupSolidVolume(scene.model, scene.b.id)).toBeCloseTo(beforeB, 9);
  });

  it('rechaza un punto de encaje fuera de las caras enfrentadas', () => {
    const scene = makeScene(0);
    const outside = { ...scene.contact, origin: { x: 0.05, y: 0.01, z: 0.01 } };
    const res = applyJoint(scene.model, outside, BASE_OPTIONS);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/dentro de las dos caras/i);
  });
});
