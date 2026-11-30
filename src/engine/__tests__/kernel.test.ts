import { describe, expect, it } from 'vitest';
import { BRepModel } from '../model';
import { executePushPull } from '../pushPull';
import { executeOffset } from '../offset';
import { deleteSelection, moveEntities, rotateEntities, scaleEntities } from '../transforms';
import { exportOBJ, exportSTL } from '../exporters';
import { importObjectIntoModel } from '../importers';
import { parsePairMeasurement, parseSingleMeasurement } from '../math';
import { runInference } from '../inference';
import { CameraController } from '../../viewport/CameraController';

function makeRect(model: BRepModel, x1: number, y1: number, x2: number, y2: number, z = 0) {
  return model.addPolygonFace([
    { x: x1, y: y1, z },
    { x: x2, y: y1, z },
    { x: x2, y: y2, z },
    { x: x1, y: y2, z },
  ]);
}

describe('BRepModel & DCEL Face Kernel', () => {
  it('crea un rectángulo plano con 4 vértices, 4 aristas y 1 cara con área exacta', () => {
    const model = new BRepModel();
    const face = makeRect(model, 0, 0, 4, 3);
    expect(face).not.toBeNull();
    expect(model.vertices.size).toBe(4);
    expect(model.edges.size).toBe(4);
    expect(model.faces.size).toBe(1);
    expect(model.computeFaceArea(face!.id)).toBeCloseTo(12, 5);
  });

  it('divide una cara en 2 al dibujar una línea cruzándola y la fusiona al borrarla', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 4, 2);
    expect(model.faces.size).toBe(1);

    const splitEdges = model.addEdge({ x: 2, y: 0, z: 0 }, { x: 2, y: 2, z: 0 });
    expect(splitEdges.length).toBe(1);
    expect(model.faces.size).toBe(2);

    const areas = Array.from(model.faces.values()).map((f) => model.computeFaceArea(f.id));
    expect(areas[0]).toBeCloseTo(4, 5);
    expect(areas[1]).toBeCloseTo(4, 5);

    // Al borrar la arista divisoria, las dos caras coplanares se fusionan en 1
    model.deleteEdge(splitEdges[0].id);
    expect(model.faces.size).toBe(1);
    const mergedFace = Array.from(model.faces.values())[0];
    expect(model.computeFaceArea(mergedFace.id)).toBeCloseTo(8, 5);
  });

  it('crea un hueco interno al dibujar un rectángulo anidado dentro de una cara', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 10, 10);
    makeRect(model, 3, 3, 7, 7);

    expect(model.faces.size).toBe(2);
    const faces = Array.from(model.faces.values()).sort(
      (a, b) => model.computeFaceArea(b.id) - model.computeFaceArea(a.id)
    );
    expect(faces[0].holes.length).toBe(1);
    expect(model.computeFaceArea(faces[0].id)).toBeCloseTo(84, 5); // 100 - 16
    expect(model.computeFaceArea(faces[1].id)).toBeCloseTo(16, 5);
  });

  it('Empujar/Tirar extruye un rectángulo en un cubo cerrado de 6 caras y permite estirarlo', () => {
    const model = new BRepModel();
    const base = makeRect(model, 0, 0, 2, 2);
    expect(base).not.toBeNull();

    const res = executePushPull(model, base!.id, 3);
    expect(res.newFaceId).not.toBeNull();
    expect(model.vertices.size).toBe(8);
    expect(model.edges.size).toBe(12);
    expect(model.faces.size).toBe(6);

    const topFace = model.faces.get(res.newFaceId!)!;
    expect(topFace.normal.z).toBeCloseTo(1, 5);
    expect(model.getFaceCentroid(topFace.id)!.z).toBeCloseTo(3, 5);

    // Pure slide on top face of box (+2m more -> z=5)
    const res2 = executePushPull(model, topFace.id, 2);
    expect(model.faces.size).toBe(6);
    const topAfter = model.faces.get(res2.newFaceId!)!;
    expect(model.getFaceCentroid(topAfter.id)!.z).toBeCloseTo(5, 5);
  });

  it('Empujar/Tirar hacia atrás a través de un sólido perfora un hueco pasante limpio', () => {
    const model = new BRepModel();
    const base = makeRect(model, 0, 0, 6, 4);
    const box = executePushPull(model, base!.id, 1); // slab height = 1
    const topId = box.newFaceId!;

    // Dibujar rectángulo interior en la cara superior (Z=1)
    model.addEdgeLoop(
      [
        { x: 2, y: 1, z: 1 },
        { x: 4, y: 1, z: 1 },
        { x: 4, y: 3, z: 1 },
        { x: 2, y: 3, z: 1 },
      ],
      true
    );
    expect(model.faces.size).toBe(7);

    // Encontrar la cara interior pequeña en Z=1
    const innerTop = Array.from(model.faces.values()).find((f) => {
      const c = model.getFaceCentroid(f.id);
      return c && Math.abs(c.z - 1) < 1e-4 && model.computeFaceArea(f.id) < 5;
    });
    expect(innerTop).toBeDefined();
    void topId;

    // Empujar -1m para perforar hasta Z=0
    executePushPull(model, innerTop!.id, -1);

    // Top and bottom should each have a hole, and 4 tunnel walls -> 4 outer walls + 4 tunnel walls + top + bottom = 10 faces!
    expect(model.faces.size).toBe(10);
    const holedFaces = Array.from(model.faces.values()).filter((f) => f.holes.length === 1);
    expect(holedFaces.length).toBe(2);
    expect(model.computeFaceArea(holedFaces[0].id)).toBeCloseTo(20, 4); // 24 - 4
  });

  it('Equidistancia (Offset) divide la cara en marco con hueco y cara interior', () => {
    const model = new BRepModel();
    const rect = makeRect(model, 0, 0, 10, 10)!;
    const off = executeOffset(model, rect.id, 1);
    expect(off.success).toBe(true);
    expect(model.faces.size).toBe(2);

    const areas = Array.from(model.faces.values())
      .map((f) => model.computeFaceArea(f.id))
      .sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(36, 4); // 100 - 64 (marco exterior)
    expect(areas[1]).toBeCloseTo(64, 4); // 8x8 (cara interior)
  });

  it('Mover, Rotar y Escalar transforman la geometría correctamente', () => {
    const model = new BRepModel();
    const rect = makeRect(model, 0, 0, 2, 2)!;
    const sel = {
      edges: new Set(model.getFaceBoundingEdgeIds(rect)),
      faces: new Set([rect.id]),
      guides: new Set<string>(),
    };

    moveEntities(model, sel, { x: 5, y: 0, z: 0 }, false);
    expect(model.getFaceCentroid(rect.id)!.x).toBeCloseTo(6, 5);

    rotateEntities(model, sel, { x: 6, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, Math.PI / 2, false);
    expect(model.computeFaceArea(rect.id)).toBeCloseTo(4, 5);

    scaleEntities(model, sel, { x: 6, y: 1, z: 0 }, { x: 2, y: 2, z: 1 });
    expect(model.computeFaceArea(rect.id)).toBeCloseTo(16, 5);
  });

  it('Exportadores OBJ y STL generan salida válida y parseo de medidas funciona', () => {
    const model = new BRepModel();
    const rect = makeRect(model, 0, 0, 2, 2)!;
    executePushPull(model, rect.id, 2);

    const obj = exportOBJ(model);
    expect(obj).toContain('v ');
    expect(obj).toContain('f ');

    const stl = exportSTL(model);
    expect(stl).toContain('solid ModelApp3D');
    expect(stl).toContain('facet normal');
    expect(stl).toContain('endsolid ModelApp3D');

    expect(parseSingleMeasurement('250cm', 'm')).toBeCloseTo(2.5, 5);
    expect(parseSingleMeasurement('1500 mm', 'm')).toBeCloseTo(1.5, 5);
    expect(parsePairMeasurement('3.5, 2', 'm')).toEqual([3.5, 2]);
  });

  it('exporta STL y OBJ en milímetros y los reimporta conservando el tamaño', async () => {
    const model = new BRepModel();
    const rect = makeRect(model, 0, 0, 0.2, 0.2)!;
    executePushPull(model, rect.id, 0.2);

    // Un cubo de 200 mm debe escribirse como 200, no como 0.2 (metros).
    const stl = exportSTL(model);
    expect(stl).toContain('vertex 200.000000 0.000000 0.000000');

    const mStl = new BRepModel();
    await importObjectIntoModel(mStl, {
      name: 'cubo.stl',
      extension: 'stl',
      content: stl,
    });
    const stlBox = mStl.getBoundingBox()!;
    expect(stlBox.max.x - stlBox.min.x).toBeCloseTo(0.2, 5);
    expect(stlBox.max.y - stlBox.min.y).toBeCloseTo(0.2, 5);
    expect(stlBox.max.z - stlBox.min.z).toBeCloseTo(0.2, 5);

    const obj = exportOBJ(model);
    expect(obj).toContain('v 200.000000 0.000000 0.000000');

    const mObj = new BRepModel();
    await importObjectIntoModel(mObj, {
      name: 'cubo.obj',
      extension: 'obj',
      content: obj,
    });
    const objBox = mObj.getBoundingBox()!;
    expect(objBox.max.x - objBox.min.x).toBeCloseTo(0.2, 5);
    expect(objBox.max.y - objBox.min.y).toBeCloseTo(0.2, 5);
    expect(objBox.max.z - objBox.min.z).toBeCloseTo(0.2, 5);
  });

  it('deleteSelection borra múltiples caras y aristas seleccionadas dejando intacto el resto', () => {
    const model = new BRepModel();
    const r1 = makeRect(model, 0, 0, 2, 2)!;
    const r2 = makeRect(model, 5, 0, 7, 2)!;
    const r3 = makeRect(model, 10, 0, 12, 2)!;
    const gInf = model.addGuide({ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const gFin = model.addGuide({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 });
    const dim = model.addDimension({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, '2 m');

    expect(model.faces.size).toBe(3);
    expect(model.edges.size).toBe(12);
    expect(model.guides.size).toBe(2);
    expect(model.dimensions.size).toBe(1);

    const sel = {
      faces: new Set([r1.id, r2.id]),
      edges: new Set([
        ...model.getFaceBoundingEdgeIds(r1),
        ...model.getFaceBoundingEdgeIds(r2),
      ]),
      guides: new Set<string>([gInf.id, gFin.id]),
      dimensions: new Set<string>([dim.id]),
    };

    deleteSelection(model, sel);
    expect(model.faces.size).toBe(1);
    expect(model.edges.size).toBe(4);
    expect(model.guides.size).toBe(0);
    expect(model.dimensions.size).toBe(0);
    expect(model.faces.has(r3.id)).toBe(true);
  });

  it('crea guías paralelas infinitas y detecta inferencias en ejes del mundo e intersecciones entre guías', () => {
    const model = new BRepModel();
    const g1 = model.addGuide({ x: 2, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const g2 = model.addGuide({ x: 0, y: 3, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(g1.finiteEnd).toBeUndefined();
    expect(g2.finiteEnd).toBeUndefined();

    const cam = new CameraController(1200, 800);
    // Project point (0, 5, 0) on the Green +Y axis to NDC
    const greenScreen = cam.projectToScreen({ x: 0, y: 5, z: 0 }, 1200, 800);
    const ndcX1 = (greenScreen.x / 1200) * 2 - 1;
    const ndcY1 = 1 - (greenScreen.y / 800) * 2;
    const axisInf = runInference(ndcX1, ndcY1, 1200, 800, cam, model);
    expect(axisInf.type).toBe('axis_y');
    expect(axisInf.axisDir).toEqual({ x: 0, y: 1, z: 0 });

    // Project guide-guide intersection (2, 3, 0) to NDC
    const intScreen = cam.projectToScreen({ x: 2, y: 3, z: 0 }, 1200, 800);
    const ndcX2 = (intScreen.x / 1200) * 2 - 1;
    const ndcY2 = 1 - (intScreen.y / 800) * 2;
    const intInf = runInference(ndcX2, ndcY2, 1200, 800, cam, model);
    expect(intInf.type).toBe('intersection');
    expect(intInf.point.x).toBeCloseTo(2, 3);
    expect(intInf.point.y).toBeCloseTo(3, 3);
  });

  it('calcula el punto medio de cada tramo cuando una guía cruza una arista', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 6, 6);
    model.addGuide({ x: 2, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const cam = new CameraController(1200, 800);
    const inferAt = (p: { x: number; y: number; z: number }) => {
      const s = cam.projectToScreen(p, 1200, 800);
      return runInference((s.x / 1200) * 2 - 1, 1 - (s.y / 800) * 2, 1200, 800, cam, model);
    };

    // Punto medio entre el extremo x=0 y el cruce de la guía en x=2
    const left = inferAt({ x: 1, y: 0, z: 0 });
    expect(left.type).toBe('midpoint');
    expect(left.point.x).toBeCloseTo(1, 5);
    expect(left.label).toBe('Punto medio del tramo');

    // El punto medio original de toda la arista sigue disponible
    const center = inferAt({ x: 3, y: 0, z: 0 });
    expect(center.type).toBe('midpoint');
    expect(center.point.x).toBeCloseTo(3, 5);
    expect(center.label).toBe('Punto medio');

    // Tramo entre el cruce y el otro extremo
    const right = inferAt({ x: 4, y: 0, z: 0 });
    expect(right.type).toBe('midpoint');
    expect(right.point.x).toBeCloseTo(4, 5);
    expect(right.label).toBe('Punto medio del tramo');
  });

  it('las líneas guía se enganchan como las aristas aunque estén sobre una cara', () => {
    const model = new BRepModel();
    makeRect(model, 0, 0, 6, 6);
    const infinite = model.addGuide({ x: 3, y: 0, z: 0 }, { x: 0, y: 1, z: 0 });
    const measured = model.addGuide({ x: 1, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 5, y: 1, z: 0 });
    const cam = new CameraController(1200, 800);
    const toNDC = (p: { x: number; y: number; z: number }) => {
      const s = cam.projectToScreen(p, 1200, 800);
      return [(s.x / 1200) * 2 - 1, 1 - (s.y / 800) * 2] as const;
    };

    // Over the face, on the infinite guide: guide wins over the face
    const [ax, ay] = toNDC({ x: 3, y: 4.2, z: 0 });
    const a = runInference(ax, ay, 1200, 800, cam, model);
    expect(a.type).toBe('guide');
    expect(a.entityId).toBe(infinite.id);
    expect(a.point.x).toBeCloseTo(3, 3);

    // Measured (finite) guide segment also locks
    const [bx, by] = toNDC({ x: 4.3, y: 1, z: 0 });
    const b = runInference(bx, by, 1200, 800, cam, model);
    expect(b.type).toBe('guide');
    expect(b.entityId).toBe(measured.id);

    // Away from guides the face is still reported
    const [cx, cy] = toNDC({ x: 4.5, y: 4.5, z: 0 });
    expect(runInference(cx, cy, 1200, 800, cam, model).type).toBe('on_face');
  });

  it('importa objetos 3D en formatos OBJ, STL y SKM preservando caras y suavizando diagonales coplanares', async () => {
    // 1. OBJ con quads y vértices desplazados en Z (-5..0 -> se apoya en Z=0)
    const objContent = `
v 0 0 5
v 2 0 5
v 2 2 5
v 0 2 5
v 0 0 7
v 2 0 7
v 2 2 7
v 0 2 7
f 4 3 2 1
f 5 6 7 8
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
`;
    const mObj = new BRepModel();
    const resObj = await importObjectIntoModel(mObj, {
      name: 'caja.obj',
      extension: 'obj',
      content: objContent,
    });
    expect(resObj.faceCount).toBe(6);
    expect(mObj.faces.size).toBe(6);
    expect(mObj.edges.size).toBe(12);
    expect(mObj.getBoundingBox()!.min.z).toBeCloseTo(0, 4);

    // 2. STL round-trip (12 triángulos -> suaviza las 6 diagonales coplanares y deja 12 aristas vivas)
    const stlText = exportSTL(mObj);
    const mStl = new BRepModel();
    const resStl = await importObjectIntoModel(mStl, {
      name: 'caja.stl',
      extension: 'stl',
      content: stlText,
    });
    expect(resStl.faceCount).toBe(12);
    const softEdges = Array.from(mStl.edges.values()).filter((e) => e.soft);
    const hardEdges = Array.from(mStl.edges.values()).filter((e) => !e.soft);
    expect(softEdges.length).toBe(6);
    expect(hardEdges.length).toBe(12);

    // 3. Importar un objeto SKM/JSON dentro de un modelo que ya tiene geometría
    const existingModel = new BRepModel();
    makeRect(existingModel, 10, 10, 12, 12);
    const skmJson = JSON.stringify(mObj.serialize());
    const resSkm = await importObjectIntoModel(existingModel, {
      name: 'extra.skm',
      extension: 'skm',
      content: skmJson,
    });
    expect(resSkm.faceCount).toBe(6);
    expect(existingModel.faces.size).toBe(7); // 1 existente + 6 importadas
  });
});
