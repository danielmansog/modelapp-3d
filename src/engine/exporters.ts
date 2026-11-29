import earcut from 'earcut';
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { BRepModel } from './model';
import { Face, Vec3 } from './types';
import { planeBasis, projectTo2D } from './math';
import { getMaterialDef } from './materials';

export interface TriangulatedFace {
  positions: Vec3[];
  indices: number[];
  normal: Vec3;
}

export function triangulateFace(model: BRepModel, face: Face): TriangulatedFace | null {
  const outerPts = face.outerLoop.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
  if (outerPts.length < 3) return null;

  const { origin, u, v } = planeBasis(face.normal);
  const flatCoords: number[] = [];
  const positions: Vec3[] = [];
  const holeIndices: number[] = [];

  for (const p of outerPts) {
    const p2 = projectTo2D(p, origin, u, v);
    flatCoords.push(p2.x, p2.y);
    positions.push(p);
  }

  for (const hole of face.holes) {
    const holePts = hole.map((id) => model.vertices.get(id)?.p).filter(Boolean) as Vec3[];
    if (holePts.length < 3) continue;
    holeIndices.push(positions.length);
    for (const p of holePts) {
      const p2 = projectTo2D(p, origin, u, v);
      flatCoords.push(p2.x, p2.y);
      positions.push(p);
    }
  }

  const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  if (indices.length < 3) return null;

  return { positions, indices, normal: face.normal };
}

export function exportOBJ(model: BRepModel): string {
  const lines: string[] = [
    '# Exportado por ModelApp 3D',
    `# Vértices: ${model.vertices.size}, Caras: ${model.faces.size}`,
    'o Modelo3D',
  ];

  let vertexOffset = 1;
  let normalOffset = 1;

  for (const face of model.faces.values()) {
    const tri = triangulateFace(model, face);
    if (!tri) continue;

    lines.push(`usemtl ${face.frontMaterial}`);
    for (const p of tri.positions) {
      lines.push(`v ${p.x.toFixed(6)} ${p.y.toFixed(6)} ${p.z.toFixed(6)}`);
    }
    lines.push(
      `vn ${tri.normal.x.toFixed(6)} ${tri.normal.y.toFixed(6)} ${tri.normal.z.toFixed(6)}`
    );

    for (let i = 0; i < tri.indices.length; i += 3) {
      const a = tri.indices[i] + vertexOffset;
      const b = tri.indices[i + 1] + vertexOffset;
      const c = tri.indices[i + 2] + vertexOffset;
      lines.push(`f ${a}//${normalOffset} ${b}//${normalOffset} ${c}//${normalOffset}`);
    }

    vertexOffset += tri.positions.length;
    normalOffset += 1;
  }

  return lines.join('\n') + '\n';
}

export function exportSTL(model: BRepModel): string {
  const lines: string[] = ['solid ModelApp3D'];

  for (const face of model.faces.values()) {
    const tri = triangulateFace(model, face);
    if (!tri) continue;
    const n = tri.normal;

    for (let i = 0; i < tri.indices.length; i += 3) {
      const a = tri.positions[tri.indices[i]];
      const b = tri.positions[tri.indices[i + 1]];
      const c = tri.positions[tri.indices[i + 2]];
      lines.push(`  facet normal ${n.x.toFixed(6)} ${n.y.toFixed(6)} ${n.z.toFixed(6)}`);
      lines.push('    outer loop');
      lines.push(`      vertex ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)}`);
      lines.push(`      vertex ${b.x.toFixed(6)} ${b.y.toFixed(6)} ${b.z.toFixed(6)}`);
      lines.push(`      vertex ${c.x.toFixed(6)} ${c.y.toFixed(6)} ${c.z.toFixed(6)}`);
      lines.push('    endloop');
      lines.push('  endfacet');
    }
  }

  lines.push('endsolid ModelApp3D');
  return lines.join('\n') + '\n';
}

export async function exportGLBBase64(model: BRepModel): Promise<string> {
  const group = new THREE.Group();
  group.name = 'ModelApp3D';

  for (const face of model.faces.values()) {
    const tri = triangulateFace(model, face);
    if (!tri) continue;

    const geom = new THREE.BufferGeometry();
    const posArr = new Float32Array(tri.positions.length * 3);
    const normArr = new Float32Array(tri.positions.length * 3);

    for (let i = 0; i < tri.positions.length; i++) {
      // Convert Z-up to glTF Y-up (x, z, -y)
      posArr[i * 3] = tri.positions[i].x;
      posArr[i * 3 + 1] = tri.positions[i].z;
      posArr[i * 3 + 2] = -tri.positions[i].y;

      normArr[i * 3] = tri.normal.x;
      normArr[i * 3 + 1] = tri.normal.z;
      normArr[i * 3 + 2] = -tri.normal.y;
    }

    geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    geom.setIndex(tri.indices);

    const matDef = getMaterialDef(face.frontMaterial, model.customMaterials);
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(matDef.color),
      roughness: matDef.roughness ?? 0.75,
      metalness: matDef.metalness ?? 0.05,
      transparent: (matDef.opacity ?? 1) < 1,
      opacity: matDef.opacity ?? 1,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geom, mat);
    group.add(mesh);
  }

  const exporter = new GLTFExporter();
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      group,
      (res) => resolve(res as ArrayBuffer),
      (err) => reject(err),
      { binary: true }
    );
  });

  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
