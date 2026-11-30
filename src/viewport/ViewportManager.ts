import * as THREE from 'three';
import { BRepModel } from '../engine/model';
import {
  Face,
  InferenceResult,
  SelectionState,
  Vec3,
  ViewStyleState,
} from '../engine/types';
import { triangulateFace } from '../engine/exporters';
import { computeSmoothVertexNormals } from '../engine/smoothing';
import { getMaterialDef } from '../engine/materials';
import { add3, cross3, dot3, normalize3, planeBasis, projectTo2D, scale3, sub3 } from '../engine/math';
import { CameraController } from './CameraController';
import { createThreeMaterial } from './ProceduralTextures';
import { computeSceneFingerprint } from './sceneFingerprint';

export interface OverlayState {
  inference: InferenceResult | null;
  previewEdges: { a: Vec3; b: Vec3; color: string; dashed?: boolean }[];
  previewQuads: [Vec3, Vec3, Vec3, Vec3][];
  previewLoop: Vec3[] | null;
  previewColor: string;
  hoveredFaceId: string | null;
  hoveredEdgeId: string | null;
  protractorRing?: { origin: Vec3; normal: Vec3; radius: number; startDir?: Vec3; currentDir?: Vec3; color?: string } | null;
  scaleBox?: { min: Vec3; max: Vec3; handles: Vec3[]; hoveredHandleIdx: number } | null;
}

export class ViewportManager {
  container: HTMLElement;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  cameraController: CameraController;

  private axesGroup = new THREE.Group();
  private gridGroup = new THREE.Group();
  private modelGroup = new THREE.Group();
  private edgesGroup = new THREE.Group();
  private guidesGroup = new THREE.Group();
  private overlayGroup = new THREE.Group();
  private selectionGroup = new THREE.Group();
  private hoverGroup = new THREE.Group();

  // Cached static geometry (see rebuildModel)
  private staticFingerprint = '';
  private staticModel: BRepModel | null = null;
  private staticStyleKey = '';
  private selectionFingerprint = '';
  private hoverFingerprint = '';
  private faceTris = new Map<string, { positions: Vec3[]; indices: number[] }>();
  private edgeMat = new THREE.LineBasicMaterial({ color: '#1F1F1F' });
  private profileMat = new THREE.LineBasicMaterial({ color: '#111111' });
  private selectedEdgeMat = new THREE.LineBasicMaterial({ color: '#0066FF' });
  private selectedFaceMat = ViewportManager.makeHighlightMat('#1A73E8', 0.28);
  private hoverMat = ViewportManager.makeHighlightMat('#3B82F6', 0.14);

  private static makeHighlightMat(color: string, opacity: number): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
  }

  private sunLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private shadowGround: THREE.Mesh;

  private animId = 0;
  private materialCache = new Map<string, THREE.MeshStandardMaterial>();
  private lastStyle: ViewStyleState = {
    showAxes: true,
    showGrid: false,
    showShadows: true,
    showProfiles: true,
    showGuides: true,
    xray: false,
    faceMode: 'shaded_textures',
    sunAzimuth: 135,
    sunElevation: 52,
  };

  constructor(container: HTMLElement) {
    this.container = container;
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Exact SketchUp viewport gray from user's screenshot (#CDCDCB)
    this.scene.background = new THREE.Color('#CDCDCB');

    this.cameraController = new CameraController(width, height);

    // Lighting for crisp architectural shading
    this.hemiLight = new THREE.HemisphereLight('#FFFFFF', '#B5B5B2', 0.92);
    this.hemiLight.position.set(0, 0, 50);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#FFFDF7', 1.15);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 180;
    const d = 35;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    this.fillLight = new THREE.DirectionalLight('#E8EEF5', 0.42);
    this.fillLight.position.set(-25, 30, 15);
    this.scene.add(this.fillLight);

    // Invisible shadow-receiving ground plane at Z = -0.002
    const groundGeo = new THREE.PlaneGeometry(400, 400);
    const groundMat = new THREE.ShadowMaterial({ opacity: 0.16 });
    this.shadowGround = new THREE.Mesh(groundGeo, groundMat);
    this.shadowGround.position.z = -0.002;
    this.shadowGround.receiveShadow = true;
    this.scene.add(this.shadowGround);

    this.scene.add(this.axesGroup);
    this.scene.add(this.gridGroup);
    this.scene.add(this.modelGroup);
    this.scene.add(this.edgesGroup);
    this.scene.add(this.selectionGroup);
    this.scene.add(this.hoverGroup);
    this.scene.add(this.guidesGroup);
    this.scene.add(this.overlayGroup);

    this.buildAxes();
    this.buildGrid();
    this.applyStyle(this.lastStyle);
    this.startLoop();
  }

  private buildAxes(): void {
    this.axesGroup.clear();
    const len = 800;

    const addAxisLine = (
      start: [number, number, number],
      end: [number, number, number],
      color: string,
      dashed: boolean
    ) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...start),
        new THREE.Vector3(...end),
      ]);
      if (dashed) {
        const mat = new THREE.LineDashedMaterial({
          color,
          dashSize: 0.14,
          gapSize: 0.14,
          transparent: true,
          opacity: 0.72,
        });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        line.userData.dashBase = [mat.dashSize, mat.gapSize];
        line.renderOrder = 1;
        this.axesGroup.add(line);
      } else {
        const mat = new THREE.LineBasicMaterial({ color });
        const line = new THREE.Line(geo, mat);
        line.renderOrder = 1;
        this.axesGroup.add(line);
      }
    };

    // Exact SketchUp Z-up RGB axes: +X Red, +Y Green, +Z Blue
    addAxisLine([0, 0, 0], [len, 0, 0], '#B81D1D', false);
    addAxisLine([0, 0, 0], [-len, 0, 0], '#B81D1D', true);

    addAxisLine([0, 0, 0], [0, len, 0], '#1D9A1D', false);
    addAxisLine([0, 0, 0], [0, -len, 0], '#1D9A1D', true);

    addAxisLine([0, 0, 0], [0, 0, len], '#1D39B8', false);
    addAxisLine([0, 0, 0], [0, 0, -len], '#1D39B8', true);
  }

  private buildGrid(): void {
    this.gridGroup.clear();
    const size = 40;
    const step = 1;
    const pts: THREE.Vector3[] = [];
    for (let i = -size; i <= size; i += step) {
      if (i === 0) continue;
      pts.push(new THREE.Vector3(-size, i, -0.001), new THREE.Vector3(size, i, -0.001));
      pts.push(new THREE.Vector3(i, -size, -0.001), new THREE.Vector3(i, size, -0.001));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: '#B5B5B2',
      transparent: true,
      opacity: 0.65,
    });
    this.gridGroup.add(new THREE.LineSegments(geo, mat));
  }

  applyStyle(style: ViewStyleState): void {
    this.lastStyle = { ...style };
    this.axesGroup.visible = style.showAxes;
    this.gridGroup.visible = style.showGrid;
    this.guidesGroup.visible = style.showGuides;

    this.sunLight.castShadow = style.showShadows;
    this.shadowGround.visible = style.showShadows;
    const az = THREE.MathUtils.degToRad(style.sunAzimuth);
    const el = THREE.MathUtils.degToRad(style.sunElevation);
    const r = 60;
    this.sunLight.position.set(
      r * Math.cos(el) * Math.cos(az),
      r * Math.cos(el) * Math.sin(az),
      r * Math.sin(el)
    );
  }

  private getMat(
    matId: string,
    isBackFace: boolean,
    model: BRepModel,
    style: ViewStyleState
  ): THREE.MeshStandardMaterial {
    const showTextures = style.faceMode === 'shaded_textures';
    const monochrome = style.faceMode === 'monochrome';
    const key = `${matId}_${isBackFace ? 'b' : 'f'}_${showTextures}_${monochrome}_${style.xray}`;
    if (this.materialCache.has(key)) return this.materialCache.get(key)!;

    const def = getMaterialDef(matId, model.customMaterials);
    const mat = createThreeMaterial(def, {
      showTextures,
      monochrome,
      xray: style.xray,
      isBackFace,
    });
    this.materialCache.set(key, mat);
    return mat;
  }

  /**
   * Rebuilds the scene from the model. Geometry is merged into one mesh per
   * material (front/back) and cached: when only the selection or the hovered
   * face changed, just the light overlay layers are rebuilt. This keeps large
   * imported meshes (100k+ faces) interactive.
   */
  rebuildModel(
    model: BRepModel,
    selection: SelectionState,
    style: ViewStyleState,
    hoveredFaceId: string | null = null,
    opts: { geometryUnchanged?: boolean } = {}
  ): void {
    this.applyStyle(style);

    // `geometryUnchanged` lets selection/hover-only refreshes skip the O(n) fingerprint.
    const styleKey = `${style.faceMode}|${style.xray}|${style.showShadows}|${style.showProfiles}`;
    const canReuse =
      opts.geometryUnchanged && this.staticFingerprint !== '' && this.staticModel === model && this.staticStyleKey === styleKey;
    const staticFp = canReuse ? this.staticFingerprint : `${computeSceneFingerprint(model)}|${styleKey}`;
    if (staticFp !== this.staticFingerprint || this.staticModel !== model) {
      this.buildStaticGeometry(model, style);
      this.staticFingerprint = staticFp;
      this.staticModel = model;
      this.staticStyleKey = styleKey;
      this.selectionFingerprint = '';
      this.hoverFingerprint = '';
    }

    const selFp = `${staticFp}#${this.hashSelection(selection)}`;
    if (selFp !== this.selectionFingerprint) {
      this.buildSelectionLayer(model, selection, style);
      this.selectionFingerprint = selFp;
    }

    const showHover =
      style.faceMode !== 'wireframe' && !!hoveredFaceId && !selection.faces.has(hoveredFaceId);
    const hoverFp = `${staticFp}#${showHover ? hoveredFaceId : ''}`;
    if (hoverFp !== this.hoverFingerprint) {
      this.disposeGroup(this.hoverGroup);
      if (showHover && hoveredFaceId) {
        const geom = this.buildFlatGeometry(model, [hoveredFaceId]);
        if (geom) this.hoverGroup.add(new THREE.Mesh(geom, this.hoverMat));
      }
      this.hoverFingerprint = hoverFp;
    }

    this.disposeGroup(this.guidesGroup);

    // 3. Guides & Dimensions
    for (const g of model.guides.values()) {
      const start = g.finiteEnd
        ? new THREE.Vector3(g.origin.x, g.origin.y, g.origin.z)
        : new THREE.Vector3(
            g.origin.x - g.dir.x * 800,
            g.origin.y - g.dir.y * 800,
            g.origin.z - g.dir.z * 800
          );
      const end = g.finiteEnd
        ? new THREE.Vector3(g.finiteEnd.x, g.finiteEnd.y, g.finiteEnd.z)
        : new THREE.Vector3(
            g.origin.x + g.dir.x * 800,
            g.origin.y + g.dir.y * 800,
            g.origin.z + g.dir.z * 800
          );
      const geo = new THREE.BufferGeometry().setFromPoints([start, end]);
      const mat = new THREE.LineDashedMaterial({
        color: selection.guides.has(g.id) ? '#0066FF' : '#262626',
        dashSize: 0.14,
        gapSize: 0.12,
      });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      line.userData.dashBase = [mat.dashSize, mat.gapSize];
      this.guidesGroup.add(line);

      if (g.finiteEnd) {
        const ptGeo = new THREE.BufferGeometry().setFromPoints([end]);
        const ptMat = new THREE.PointsMaterial({
          color: selection.guides.has(g.id) ? '#0066FF' : '#111111',
          size: 6,
          sizeAttenuation: false,
        });
        this.guidesGroup.add(new THREE.Points(ptGeo, ptMat));
      }
    }

    for (const dim of model.dimensions.values()) {
      const p1o = add3(dim.p1, dim.offset);
      const p2o = add3(dim.p2, dim.offset);
      const pts = [
        new THREE.Vector3(dim.p1.x, dim.p1.y, dim.p1.z),
        new THREE.Vector3(p1o.x, p1o.y, p1o.z),
        new THREE.Vector3(p1o.x, p1o.y, p1o.z),
        new THREE.Vector3(p2o.x, p2o.y, p2o.z),
        new THREE.Vector3(dim.p2.x, dim.p2.y, dim.p2.z),
        new THREE.Vector3(p2o.x, p2o.y, p2o.z),
      ];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: selection.dimensions?.has(dim.id) ? '#0066FF' : '#1E293B',
      });
      this.guidesGroup.add(new THREE.LineSegments(geo, mat));
    }
  }

  private hashSelection(selection: SelectionState): string {
    let h = 0x811c9dc5 | 0;
    const s = (str: string) => {
      for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
      h = Math.imul(h ^ 0x2f, 16777619);
    };
    for (const id of selection.faces) s(id);
    h = Math.imul(h ^ 0x7c, 16777619);
    for (const id of selection.edges) s(id);
    return `${selection.faces.size}/${selection.edges.size}/${h}`;
  }

  /** Merged front/back meshes per material plus batched edge lines. */
  private buildStaticGeometry(model: BRepModel, style: ViewStyleState): void {
    this.disposeGroup(this.modelGroup);
    this.disposeGroup(this.edgesGroup);
    this.faceTris.clear();

    if (style.faceMode !== 'wireframe') {
      type Bucket = { pos: number[]; nrm: number[]; uv: number[]; idx: number[] };
      const front = new Map<string, Bucket>();
      const back = new Map<string, Bucket>();
      const bucket = (map: Map<string, Bucket>, key: string): Bucket => {
        let b = map.get(key);
        if (!b) {
          b = { pos: [], nrm: [], uv: [], idx: [] };
          map.set(key, b);
        }
        return b;
      };
      const tileCache = new Map<string, number>();
      const smoothNormals = computeSmoothVertexNormals(model);

      for (const face of model.faces.values()) {
        const tri = triangulateFace(model, face);
        if (!tri || tri.indices.length < 3) continue;
        this.faceTris.set(face.id, tri);

        let tile = tileCache.get(face.frontMaterial);
        if (tile === undefined) {
          tile = getMaterialDef(face.frontMaterial, model.customMaterials).tileSize || 1.5;
          tileCache.set(face.frontMaterial, tile);
        }
        const { origin, u, v } = planeBasis(face.normal);

        // Shading normal from the triangulation winding (matches what
        // computeVertexNormals produced per face before batching).
        let nx = 0;
        let ny = 0;
        let nz = 0;
        const P = tri.positions;
        const I = tri.indices;
        for (let i = 0; i + 2 < I.length; i += 3) {
          const a = P[I[i]];
          const b = P[I[i + 1]];
          const c = P[I[i + 2]];
          const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z;
          const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
          nx += e1y * e2z - e1z * e2y;
          ny += e1z * e2x - e1x * e2z;
          nz += e1x * e2y - e1y * e2x;
        }
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;

        const fb = bucket(front, face.frontMaterial);
        const bb = bucket(back, face.backMaterial);
        const baseF = fb.pos.length / 3;
        const baseB = bb.pos.length / 3;
        const vNormals = smoothNormals.get(face.id);
        const useSmooth = !!vNormals && vNormals.length === P.length;
        for (let pi = 0; pi < P.length; pi++) {
          const p = P[pi];
          const p2 = projectTo2D(p, origin, u, v);
          const tu = p2.x / tile;
          const tv = p2.y / tile;
          let sx = nx;
          let sy = ny;
          let sz = nz;
          if (useSmooth) {
            const vn = vNormals![pi];
            const sign = vn.x * nx + vn.y * ny + vn.z * nz >= 0 ? 1 : -1;
            sx = vn.x * sign;
            sy = vn.y * sign;
            sz = vn.z * sign;
          }
          fb.pos.push(p.x, p.y, p.z);
          fb.nrm.push(sx, sy, sz);
          fb.uv.push(tu, tv);
          bb.pos.push(p.x, p.y, p.z);
          bb.nrm.push(-sx, -sy, -sz);
          bb.uv.push(tu, tv);
        }
        for (let i = 0; i + 2 < I.length; i += 3) {
          fb.idx.push(baseF + I[i], baseF + I[i + 1], baseF + I[i + 2]);
          bb.idx.push(baseB + I[i + 2], baseB + I[i + 1], baseB + I[i]);
        }
      }

      const addMeshes = (map: Map<string, Bucket>, isBack: boolean) => {
        for (const [matId, b] of map) {
          const geom = new THREE.BufferGeometry();
          geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.pos), 3));
          geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.nrm), 3));
          geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.uv), 2));
          const vCount = b.pos.length / 3;
          geom.setIndex(
            new THREE.BufferAttribute(vCount > 65535 ? new Uint32Array(b.idx) : new Uint16Array(b.idx), 1)
          );
          geom.computeBoundingSphere();
          const mesh = new THREE.Mesh(geom, this.getMat(matId, isBack, model, style));
          mesh.castShadow = style.showShadows && !style.xray;
          mesh.receiveShadow = style.showShadows;
          this.modelGroup.add(mesh);
        }
      };
      addMeshes(front, false);
      addMeshes(back, true);
    }

    // Edges: crisp + profile lines (selected edges are drawn on top by the selection layer)
    const edgeFaceMap = new Map<string, Face[]>();
    const edgeKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);
    if (style.showProfiles) {
      for (const face of model.faces.values()) {
        const register = (loop: string[]) => {
          for (let i = 0; i < loop.length; i++) {
            const k = edgeKey(loop[i], loop[(i + 1) % loop.length]);
            let arr = edgeFaceMap.get(k);
            if (!arr) {
              arr = [];
              edgeFaceMap.set(k, arr);
            }
            arr.push(face);
          }
        };
        register(face.outerLoop);
        for (const h of face.holes) register(h);
      }
    }

    const normalPts: number[] = [];
    const profilePts: number[] = [];
    for (const edge of model.edges.values()) {
      if (edge.soft && style.faceMode !== 'wireframe') continue;
      const p1 = model.vertices.get(edge.v1)?.p;
      const p2 = model.vertices.get(edge.v2)?.p;
      if (!p1 || !p2) continue;
      let isProfile = false;
      if (style.showProfiles) {
        const adj = edgeFaceMap.get(edgeKey(edge.v1, edge.v2)) || [];
        isProfile =
          adj.length <= 1 || (adj.length === 2 && Math.abs(dot3(adj[0].normal, adj[1].normal)) < 0.75);
      }
      (isProfile ? profilePts : normalPts).push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
    }
    const addLines = (pts: number[], mat: THREE.LineBasicMaterial, order: number) => {
      if (pts.length === 0) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
      const segs = new THREE.LineSegments(geo, mat);
      segs.renderOrder = order;
      this.edgesGroup.add(segs);
    };
    addLines(normalPts, this.edgeMat, 2);
    addLines(profilePts, this.profileMat, 3);
  }

  /** Positions-only merged geometry of the given faces (from the cached triangulation). */
  private buildFlatGeometry(model: BRepModel, faceIds: Iterable<string>): THREE.BufferGeometry | null {
    const pos: number[] = [];
    const idx: number[] = [];
    for (const id of faceIds) {
      let tri = this.faceTris.get(id);
      if (!tri) {
        // Face ids are not part of the scene fingerprint: triangulate unknown ids on demand.
        const face = model.faces.get(id);
        const fresh = face ? triangulateFace(model, face) : null;
        if (!fresh) continue;
        tri = fresh;
        this.faceTris.set(id, tri);
      }
      const base = pos.length / 3;
      for (const p of tri.positions) pos.push(p.x, p.y, p.z);
      for (const i of tri.indices) idx.push(base + i);
    }
    if (idx.length === 0) return null;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geom.setIndex(new THREE.BufferAttribute(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
    return geom;
  }

  private buildSelectionLayer(model: BRepModel, selection: SelectionState, style: ViewStyleState): void {
    this.disposeGroup(this.selectionGroup);
    if (style.faceMode !== 'wireframe' && selection.faces.size > 0) {
      const geom = this.buildFlatGeometry(model, selection.faces);
      if (geom) this.selectionGroup.add(new THREE.Mesh(geom, this.selectedFaceMat));
    }
    if (selection.edges.size > 0) {
      const pts: number[] = [];
      for (const id of selection.edges) {
        const e = model.edges.get(id);
        if (!e) continue;
        const p1 = model.vertices.get(e.v1)?.p;
        const p2 = model.vertices.get(e.v2)?.p;
        if (!p1 || !p2) continue;
        pts.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
      }
      if (pts.length > 0) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
        const segs = new THREE.LineSegments(geo, this.selectedEdgeMat);
        segs.renderOrder = 4;
        this.selectionGroup.add(segs);
      }
    }
  }

  updateOverlay(overlay: OverlayState): void {
    this.disposeGroup(this.overlayGroup);

    // Inference marker dot
    if (overlay.inference && overlay.inference.type !== 'none' && overlay.inference.type !== 'ground') {
      const p = overlay.inference.point;
      const ptGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(p.x, p.y, p.z)]);
      const ptMat = new THREE.PointsMaterial({
        color: overlay.inference.color || '#16A34A',
        size: 9,
        sizeAttenuation: false,
        depthTest: false,
      });
      const pt = new THREE.Points(ptGeo, ptMat);
      pt.renderOrder = 10;
      this.overlayGroup.add(pt);

      // Inference dashed axis line from anchor
      if (overlay.inference.axisOrigin && overlay.inference.axisDir) {
        const o = overlay.inference.axisOrigin;
        const d = overlay.inference.axisDir;
        const a = add3(o, scale3(d, -100));
        const b = add3(o, scale3(d, 100));
        const geo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(a.x, a.y, a.z),
          new THREE.Vector3(b.x, b.y, b.z),
        ]);
        const mat = new THREE.LineDashedMaterial({
          color: overlay.inference.color,
          dashSize: 0.15,
          gapSize: 0.1,
          transparent: true,
          opacity: 0.75,
        });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        line.userData.dashBase = [mat.dashSize, mat.gapSize];
        line.renderOrder = 8;
        this.overlayGroup.add(line);
      }
    }

    // Preview edges
    for (const seg of overlay.previewEdges) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(seg.a.x, seg.a.y, seg.a.z),
        new THREE.Vector3(seg.b.x, seg.b.y, seg.b.z),
      ]);
      if (seg.dashed) {
        const mat = new THREE.LineDashedMaterial({
          color: seg.color,
          dashSize: 0.12,
          gapSize: 0.08,
          depthTest: false,
        });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        line.userData.dashBase = [mat.dashSize, mat.gapSize];
        line.renderOrder = 9;
        this.overlayGroup.add(line);
      } else {
        const mat = new THREE.LineBasicMaterial({ color: seg.color, depthTest: false });
        const line = new THREE.Line(geo, mat);
        line.renderOrder = 9;
        this.overlayGroup.add(line);
      }
    }

    // Preview loop (rectangle, circle, offset, arc)
    if (overlay.previewLoop && overlay.previewLoop.length >= 2) {
      const pts = overlay.previewLoop.map((p) => new THREE.Vector3(p.x, p.y, p.z));
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({ color: overlay.previewColor || '#111111', depthTest: false });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 9;
      this.overlayGroup.add(line);
    }

    // Preview quads (Push/Pull ghost)
    if (overlay.previewQuads.length > 0) {
      const quadLines: THREE.Vector3[] = [];
      for (const q of overlay.previewQuads) {
        for (let i = 0; i < 4; i++) {
          const a = q[i];
          const b = q[(i + 1) % 4];
          quadLines.push(new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(b.x, b.y, b.z));
        }
      }
      const geo = new THREE.BufferGeometry().setFromPoints(quadLines);
      const mat = new THREE.LineBasicMaterial({ color: '#1A73E8', depthTest: false });
      const lines = new THREE.LineSegments(geo, mat);
      lines.renderOrder = 9;
      this.overlayGroup.add(lines);
    }

    // Protractor ring for Rotate / Protractor tool
    if (overlay.protractorRing) {
      const { origin, normal, radius, startDir, currentDir, color } = overlay.protractorRing;
      const { u, v } = planeBasis(normal);
      const ringPts: THREE.Vector3[] = [];
      const steps = 48;
      for (let i = 0; i <= steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        const p = add3(origin, add3(scale3(u, Math.cos(ang) * radius), scale3(v, Math.sin(ang) * radius)));
        ringPts.push(new THREE.Vector3(p.x, p.y, p.z));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(ringPts);
      const mat = new THREE.LineBasicMaterial({ color: color || '#2563EB', depthTest: false });
      const ring = new THREE.Line(geo, mat);
      ring.renderOrder = 10;
      this.overlayGroup.add(ring);

      if (startDir) {
        const end = add3(origin, scale3(normalize3(startDir), radius * 1.15));
        const g = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(origin.x, origin.y, origin.z),
          new THREE.Vector3(end.x, end.y, end.z),
        ]);
        this.overlayGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: '#16A34A', depthTest: false })));
      }
      if (currentDir) {
        const end = add3(origin, scale3(normalize3(currentDir), radius * 1.15));
        const g = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(origin.x, origin.y, origin.z),
          new THREE.Vector3(end.x, end.y, end.z),
        ]);
        this.overlayGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: '#DC2626', depthTest: false })));
      }
    }

    // Scale bounding box & handles
    if (overlay.scaleBox) {
      const { min, max, handles, hoveredHandleIdx } = overlay.scaleBox;
      const box = new THREE.Box3(
        new THREE.Vector3(min.x, min.y, min.z),
        new THREE.Vector3(max.x, max.y, max.z)
      );
      const helper = new THREE.Box3Helper(box, new THREE.Color('#EAB308'));
      this.overlayGroup.add(helper);

      handles.forEach((h, idx) => {
        const size = idx === hoveredHandleIdx ? 12 : 9;
        const color = idx === hoveredHandleIdx ? '#EF4444' : '#22C55E';
        const ptGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(h.x, h.y, h.z)]);
        const ptMat = new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false });
        const pt = new THREE.Points(ptGeo, ptMat);
        pt.renderOrder = 11;
        this.overlayGroup.add(pt);
      });
    }
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.cameraController.resize(w, h);
    this.renderer.setSize(w, h);
  }

  private disposeGroup(group: THREE.Group): void {
    for (const child of group.children) {
      const anyChild = child as THREE.Mesh | THREE.Line;
      if (anyChild.geometry) anyChild.geometry.dispose();
    }
    group.clear();
  }

  /** Rescale dash/gap sizes so dashed lines keep the same on-screen pattern at any zoom. */
  private updateDashScale(): void {
    const k = this.cameraController.dashScale;
    this.scene.traverse((obj) => {
      const base = obj.userData.dashBase as [number, number] | undefined;
      if (!base) return;
      const mat = (obj as THREE.Line).material as THREE.LineDashedMaterial;
      mat.dashSize = base[0] * k;
      mat.gapSize = base[1] * k;
    });
  }

  private startLoop(): void {
    const render = () => {
      this.animId = requestAnimationFrame(render);
      this.updateDashScale();
      this.renderer.render(this.scene, this.cameraController.activeCamera);
    };
    render();
  }

  dispose(): void {
    cancelAnimationFrame(this.animId);
    this.disposeGroup(this.modelGroup);
    this.disposeGroup(this.edgesGroup);
    this.disposeGroup(this.guidesGroup);
    this.disposeGroup(this.overlayGroup);
    this.disposeGroup(this.selectionGroup);
    this.disposeGroup(this.hoverGroup);
    this.faceTris.clear();
    for (const m of [this.edgeMat, this.profileMat, this.selectedEdgeMat, this.selectedFaceMat, this.hoverMat]) m.dispose();
    for (const m of this.materialCache.values()) m.dispose();
    this.materialCache.clear();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
