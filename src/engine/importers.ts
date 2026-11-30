import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BRepModel } from './model';
import { BUILTIN_MATERIALS } from './materials';
import { ModelSnapshot, Vec3 } from './types';

export interface ImportFilePayload {
  name: string;
  extension: string;
  content: string | ArrayBuffer;
}

export interface ImportResult {
  faceIds: string[];
  edgeIds: string[];
  faceCount: number;
  bbox: { min: Vec3; max: Vec3 } | null;
  /** Objeto (grupo) creado automáticamente para la geometría importada. */
  groupId: string | null;
}

/** Mesh formats: drop to ground and soften edges under 20° (SketchUp-like). */
const MESH_IMPORT_OPTIONS = { placeOnGround: true, softenCoplanar: true, softenAngleDeg: 20 };

/**
 * STL y OBJ no guardan unidades. Los archivos de impresión 3D (y los que exporta
 * esta aplicación) están en milímetros, mientras que el modelo trabaja en metros.
 */
const METERS_PER_MM = 0.001;

/**
 * Todo lo importado entra como un objeto: agrupa sus caras y aristas (con
 * aislamiento de vértices si toca geometría existente) y usa el nombre del archivo.
 */
function wrapImportedAsObject(
  model: BRepModel,
  fileName: string,
  res: { edgeIds: string[]; faceIds: string[]; bbox: { min: Vec3; max: Vec3 } | null }
): ImportResult {
  const name = fileName.replace(/\.[^.]+$/, '').trim() || 'Objeto importado';
  const group = model.createGroup(
    {
      edges: new Set(res.edgeIds),
      faces: new Set(res.faceIds),
      guides: new Set(),
      dimensions: new Set(),
    },
    name
  );
  return {
    edgeIds: group ? [...group.edgeIds] : res.edgeIds,
    faceIds: group ? [...group.faceIds] : res.faceIds,
    faceCount: res.faceIds.length,
    bbox: res.bbox,
    groupId: group?.id ?? null,
  };
}

type RawPoly = {
  points: Vec3[];
  holes?: Vec3[][];
  frontMaterial?: string;
  backMaterial?: string;
};

function resolveKnownMaterialId(model: BRepModel, rawName: string): string {
  const clean = rawName.trim();
  if (!clean) return 'default_front';
  if (model.customMaterials.has(clean)) return clean;
  const byId = BUILTIN_MATERIALS.find((m) => m.id === clean);
  if (byId) return byId.id;
  const byName = BUILTIN_MATERIALS.find((m) => m.name.toLowerCase() === clean.toLowerCase());
  if (byName) return byName.id;
  return 'default_front';
}

function parseOBJPolygons(model: BRepModel, text: string): RawPoly[] {
  const vertices: Vec3[] = [];
  const polygons: RawPoly[] = [];
  let currentMaterial = 'default_front';

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const parts = line.split(/\s+/);
    const cmd = parts[0];

    if (cmd === 'v' && parts.length >= 4) {
      const x = parseFloat(parts[1]);
      const y = parseFloat(parts[2]);
      const z = parseFloat(parts[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        vertices.push({
          x: x * METERS_PER_MM,
          y: y * METERS_PER_MM,
          z: z * METERS_PER_MM,
        });
      }
    } else if (cmd === 'usemtl' && parts.length >= 2) {
      currentMaterial = resolveKnownMaterialId(model, parts.slice(1).join(' '));
    } else if (cmd === 'f' && parts.length >= 4) {
      const pts: Vec3[] = [];
      for (let i = 1; i < parts.length; i++) {
        const token = parts[i].split('/')[0];
        const rawIdx = parseInt(token, 10);
        if (!Number.isFinite(rawIdx) || rawIdx === 0) continue;
        const idx = rawIdx > 0 ? rawIdx - 1 : vertices.length + rawIdx;
        if (idx >= 0 && idx < vertices.length) {
          pts.push(vertices[idx]);
        }
      }
      if (pts.length >= 3) {
        polygons.push({ points: pts, frontMaterial: currentMaterial });
      }
    }
  }

  return polygons;
}

function extractTrianglesFromBufferGeometry(
  geom: THREE.BufferGeometry,
  worldMatrix: THREE.Matrix4 | null,
  convertYUpToZUp: boolean,
  frontMaterial: string,
  metersPerUnit = 1
): RawPoly[] {
  const posAttr = geom.getAttribute('position');
  if (!posAttr) return [];

  const indexAttr = geom.getIndex();
  const polys: RawPoly[] = [];
  const temp = new THREE.Vector3();

  const readVert = (idx: number): Vec3 => {
    temp.fromBufferAttribute(posAttr, idx);
    if (worldMatrix) temp.applyMatrix4(worldMatrix);
    if (convertYUpToZUp) {
      // glTF Y-up (x, y, z) -> SketchUp Z-up (x, -z, y)
      return {
        x: temp.x * metersPerUnit,
        y: -temp.z * metersPerUnit,
        z: temp.y * metersPerUnit,
      };
    }
    return {
      x: temp.x * metersPerUnit,
      y: temp.y * metersPerUnit,
      z: temp.z * metersPerUnit,
    };
  };

  if (indexAttr) {
    for (let i = 0; i + 2 < indexAttr.count; i += 3) {
      polys.push({
        points: [
          readVert(indexAttr.getX(i)),
          readVert(indexAttr.getX(i + 1)),
          readVert(indexAttr.getX(i + 2)),
        ],
        frontMaterial,
      });
    }
  } else {
    for (let i = 0; i + 2 < posAttr.count; i += 3) {
      polys.push({
        points: [readVert(i), readVert(i + 1), readVert(i + 2)],
        frontMaterial,
      });
    }
  }

  return polys;
}

function registerThreeMaterial(model: BRepModel, mat: THREE.Material | THREE.Material[]): string {
  const m = Array.isArray(mat) ? mat[0] : mat;
  if (!m) return 'default_front';
  const std = m as THREE.MeshStandardMaterial;
  if (!std.color) return 'default_front';

  const hex = `#${std.color.getHexString()}`;
  const opacity = typeof std.opacity === 'number' && std.transparent ? std.opacity : 1;
  const id = `imp_${hex.replace('#', '')}_${Math.round(opacity * 100)}`;
  if (!model.customMaterials.has(id)) {
    model.customMaterials.set(id, {
      id,
      name: m.name || `Importado ${hex.toUpperCase()}`,
      category: 'Personalizado',
      color: hex,
      opacity,
      roughness: typeof std.roughness === 'number' ? std.roughness : 0.75,
      metalness: typeof std.metalness === 'number' ? std.metalness : 0.05,
      textureType: 'none',
    });
  }
  return id;
}

export async function importObjectIntoModel(
  model: BRepModel,
  file: ImportFilePayload
): Promise<ImportResult> {
  const ext = file.extension.toLowerCase().replace(/^\./, '');

  if (ext === 'obj') {
    const text =
      typeof file.content === 'string' ? file.content : new TextDecoder().decode(file.content);
    const polygons = parseOBJPolygons(model, text);
    if (polygons.length === 0) {
      throw new Error('El archivo OBJ no contiene caras válidas.');
    }
    const res = model.importRawFaces(polygons, MESH_IMPORT_OPTIONS);
    return wrapImportedAsObject(model, file.name, res);
  }

  if (ext === 'stl') {
    const loader = new STLLoader();
    const geom = loader.parse(file.content);
    const polygons = extractTrianglesFromBufferGeometry(
      geom,
      null,
      false,
      'default_front',
      METERS_PER_MM
    );
    geom.dispose();
    if (polygons.length === 0) {
      throw new Error('El archivo STL no contiene triángulos válidos.');
    }
    const res = model.importRawFaces(polygons, MESH_IMPORT_OPTIONS);
    return wrapImportedAsObject(model, file.name, res);
  }

  if (ext === 'glb' || ext === 'gltf') {
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(file.content, '', resolve, reject);
    });
    gltf.scene.updateMatrixWorld(true);

    const polygons: RawPoly[] = [];
    gltf.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) {
        const matId = registerThreeMaterial(model, mesh.material);
        const tris = extractTrianglesFromBufferGeometry(
          mesh.geometry,
          mesh.matrixWorld,
          true,
          matId
        );
        polygons.push(...tris);
      }
    });

    if (polygons.length === 0) {
      throw new Error('El archivo glTF/GLB no contiene mallas 3D.');
    }
    const res = model.importRawFaces(polygons, MESH_IMPORT_OPTIONS);
    return wrapImportedAsObject(model, file.name, res);
  }

  if (ext === 'skm' || ext === 'json') {
    const text =
      typeof file.content === 'string' ? file.content : new TextDecoder().decode(file.content);
    const snap = JSON.parse(text) as ModelSnapshot;
    if (!snap || !Array.isArray(snap.vertices) || !Array.isArray(snap.faces)) {
      throw new Error('Archivo SKM/JSON no reconocido.');
    }

    for (const mat of snap.customMaterials || []) {
      if (!model.customMaterials.has(mat.id)) {
        model.customMaterials.set(mat.id, { ...mat });
      }
    }

    const vMap = new Map<string, Vec3>();
    for (const v of snap.vertices) vMap.set(v.id, v.p);

    const polygons: RawPoly[] = [];
    for (const f of snap.faces) {
      const points = f.outerLoop.map((id) => vMap.get(id)).filter(Boolean) as Vec3[];
      if (points.length < 3) continue;
      const holes = (f.holes || [])
        .map((h) => h.map((id) => vMap.get(id)).filter(Boolean) as Vec3[])
        .filter((h) => h.length >= 3);
      polygons.push({
        points,
        holes,
        frontMaterial: f.frontMaterial,
        backMaterial: f.backMaterial,
      });
    }

    if (polygons.length === 0) {
      throw new Error('El archivo SKM/JSON no contiene caras válidas.');
    }
    const res = model.importRawFaces(polygons, { placeOnGround: false, softenCoplanar: false });
    return wrapImportedAsObject(model, file.name, res);
  }

  throw new Error(`Formato no compatible: .${ext}. Usa .obj, .stl, .glb, .gltf o .skm.`);
}
