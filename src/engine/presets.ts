import { BRepModel } from './model';
import { executePushPull } from './pushPull';
import { executeOffset } from './offset';
import { dot3 } from './math';

export type PresetId = 'empty' | 'house' | 'pavilion' | 'stairs';

export interface PresetInfo {
  id: PresetId;
  name: string;
  description: string;
}

export const PRESETS: PresetInfo[] = [
  { id: 'empty', name: 'Escena vacía', description: 'Lienzo limpio con ejes X, Y, Z' },
  { id: 'house', name: 'Casa Residencial', description: 'Vivienda con tejado a dos aguas, puerta y ventanas' },
  { id: 'pavilion', name: 'Pabellón Moderno', description: 'Volumen contemporáneo en voladizo con hormigón y vidrio' },
  { id: 'stairs', name: 'Escalinata y Terraza', description: 'Plataformas escalonadas para probar Empujar/Tirar' },
];

export function buildPresetModel(id: PresetId): BRepModel {
  const model = new BRepModel();
  if (id === 'empty') return model;

  if (id === 'house') {
    // Base footprint 6m x 5m
    const baseFace = model.addPolygonFace(
      [
        { x: 0, y: 0, z: 0 },
        { x: 6, y: 0, z: 0 },
        { x: 6, y: 5, z: 0 },
        { x: 0, y: 5, z: 0 },
      ],
      'surf_plaster'
    );
    if (baseFace) {
      executePushPull(model, baseFace.id, 3.0);
    }

    // Paint walls plaster and add front door rectangle on Y=0 wall (z=0..2.2, x=2.4..3.6)
    model.addEdgeLoop(
      [
        { x: 2.4, y: 0, z: 0 },
        { x: 3.6, y: 0, z: 0 },
        { x: 3.6, y: 0, z: 2.2 },
        { x: 2.4, y: 0, z: 2.2 },
      ],
      true
    );
    // Front window left
    model.addEdgeLoop(
      [
        { x: 0.7, y: 0, z: 1.0 },
        { x: 1.8, y: 0, z: 1.0 },
        { x: 1.8, y: 0, z: 2.1 },
        { x: 0.7, y: 0, z: 2.1 },
      ],
      true
    );
    // Front window right
    model.addEdgeLoop(
      [
        { x: 4.2, y: 0, z: 1.0 },
        { x: 5.3, y: 0, z: 1.0 },
        { x: 5.3, y: 0, z: 2.1 },
        { x: 4.2, y: 0, z: 2.1 },
      ],
      true
    );

    // Ridge line on top (Z=3.0, Y=2.5) and lift ridge to Z=4.6 for pitched roof
    model.addEdge({ x: 0, y: 2.5, z: 3.0 }, { x: 6, y: 2.5, z: 3.0 });
    for (const v of model.vertices.values()) {
      if (Math.abs(v.p.z - 3.0) < 1e-4 && Math.abs(v.p.y - 2.5) < 1e-4) {
        v.p.z = 4.6;
      }
    }
    model.weldAndCleanup();

    // Paint door, windows, and roof slopes
    for (const f of model.faces.values()) {
      const c = model.getFaceCentroid(f.id);
      if (!c) continue;
      if (f.normal.z > 0.35 && c.z > 3.2) {
        f.frontMaterial = 'roof_clay';
      } else if (
        Math.abs(c.y) < 0.01 &&
        Math.abs(c.x - 3.0) < 0.5 &&
        c.z < 2.2 &&
        model.computeFaceArea(f.id) < 4.0
      ) {
        f.frontMaterial = 'wood_oak';
      } else if (Math.abs(c.y) < 0.01 && c.z > 1.0 && c.z < 2.1 && (c.x < 2.0 || c.x > 4.0)) {
        f.frontMaterial = 'glass_clear';
      }
    }

    // Push door slightly inward for depth
    for (const f of Array.from(model.faces.values())) {
      const c = model.getFaceCentroid(f.id);
      if (
        c &&
        Math.abs(c.y) < 0.01 &&
        Math.abs(c.x - 3.0) < 0.5 &&
        c.z < 2.2 &&
        model.computeFaceArea(f.id) < 4.0
      ) {
        executePushPull(model, f.id, -0.15);
        break;
      }
    }
    return model;
  }

  if (id === 'pavilion') {
    // Ground plinth
    const plinth = model.addPolygonFace(
      [
        { x: -1, y: -1, z: 0 },
        { x: 9, y: -1, z: 0 },
        { x: 9, y: 7, z: 0 },
        { x: -1, y: 7, z: 0 },
      ],
      'concrete_raw'
    );
    if (plinth) executePushPull(model, plinth.id, 0.35);

    // Main ground floor volume
    const core = model.addPolygonFace(
      [
        { x: 0.5, y: 0.5, z: 0.35 },
        { x: 6.5, y: 0.5, z: 0.35 },
        { x: 6.5, y: 5.5, z: 0.35 },
        { x: 0.5, y: 5.5, z: 0.35 },
      ],
      'surf_plaster'
    );
    if (core) {
      const res = executePushPull(model, core.id, 2.8);
      if (res.newFaceId) {
        // Offset roof parapet
        executeOffset(model, res.newFaceId, 0.25);
        for (const f of Array.from(model.faces.values())) {
          if (f.normal.z > 0.99 && f.holes.length > 0 && Math.abs((model.getFaceCentroid(f.id)?.z ?? 0) - 3.15) < 0.05) {
            executePushPull(model, f.id, 0.35);
            break;
          }
        }
      }
    }

    // Front glass curtain opening
    model.addEdgeLoop(
      [
        { x: 1.2, y: 0.5, z: 0.55 },
        { x: 5.8, y: 0.5, z: 0.55 },
        { x: 5.8, y: 0.5, z: 2.85 },
        { x: 1.2, y: 0.5, z: 2.85 },
      ],
      true
    );

    for (const f of Array.from(model.faces.values())) {
      const c = model.getFaceCentroid(f.id);
      if (c && Math.abs(c.y - 0.5) < 0.02 && c.z > 0.5 && c.z < 2.9 && c.x > 1.1 && c.x < 5.9 && dot3(f.normal, { x: 0, y: -1, z: 0 }) > 0.9) {
        f.frontMaterial = 'glass_clear';
        executePushPull(model, f.id, -0.2);
        break;
      }
    }
    return model;
  }

  if (id === 'stairs') {
    const base = model.addPolygonFace(
      [
        { x: 0, y: 0, z: 0 },
        { x: 5, y: 0, z: 0 },
        { x: 5, y: 4, z: 0 },
        { x: 0, y: 4, z: 0 },
      ],
      'concrete_raw'
    );
    if (base) {
      const res = executePushPull(model, base.id, 0.3);
      if (res.newFaceId) {
        // Divide top face into 4 steps along X
        for (let i = 1; i <= 3; i++) {
          model.addEdge({ x: i * 1.0, y: 0, z: 0.3 }, { x: i * 1.0, y: 4, z: 0.3 });
        }
        const topFaces = Array.from(model.faces.values())
          .filter((f) => f.normal.z > 0.99 && Math.abs((model.getFaceCentroid(f.id)?.z ?? 0) - 0.3) < 0.05)
          .sort((a, b) => (model.getFaceCentroid(a.id)?.x ?? 0) - (model.getFaceCentroid(b.id)?.x ?? 0));

        const heights = [0.3, 0.6, 0.9, 1.2];
        topFaces.forEach((f, idx) => {
          if (idx > 0 && idx < heights.length) {
            executePushPull(model, f.id, heights[idx - 1]);
          }
        });
      }
    }
    return model;
  }

  return model;
}
