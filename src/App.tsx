import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BRepModel } from './engine/model';
import {
  FaceDisplayMode,
  ModelSnapshot,
  SelectionState,
  StandardView,
  ToolId,
  UnitType,
  ViewStyleState,
} from './engine/types';
import { deleteSelection } from './engine/transforms';
import { getSelectedCurves, setCurveSegments } from './engine/curves';
import { exportGLBBase64, exportOBJ, exportSTL } from './engine/exporters';
import { importObjectIntoModel } from './engine/importers';
import { intersectFaces, IntersectScope } from './engine/intersect';
import { executeSolidTools } from './engine/solidTools';
import type { SolidOperation } from './engine/solidTools';
import { DEFAULT_JOINT_SETTINGS, JointSettings } from './engine/joints';
import {
  addGroupToSelection,
  clearSelection,
  getSelectedGroupIds,
} from './engine/groups';
import { buildPresetModel, PresetId } from './engine/presets';
import { ViewportManager } from './viewport/ViewportManager';
import { ToolManager } from './viewport/tools/ToolManager';
import { MarqueeRect } from './viewport/tools/ToolContext';
import { TopMenuBar } from './ui/TopMenuBar';
import { LeftToolbar } from './ui/LeftToolbar';
import { RightPanels, RightPanelTab } from './ui/RightPanels';
import { MeasurementsBox } from './ui/MeasurementsBox';
import { StatusBar } from './ui/StatusBar';
import { SearchPalette } from './ui/SearchPalette';
import { ContextMenu, ContextMenuState } from './ui/ContextMenu';
import { SolidToolsDialog, SolidGroupOption } from './ui/SolidToolsDialog';
import { UnsavedChangesDialog } from './ui/UnsavedChangesDialog';

declare global {
  interface Window {
    electronAPI?: {
      isElectron: boolean;
      openFile: () => Promise<{ filePath: string; name: string; content: string } | null>;
      saveFile: (p: { content: string; filePath?: string | null }) => Promise<{ filePath: string; name: string } | null>;
      saveFileAs: (p: { content: string; suggestedName?: string }) => Promise<{ filePath: string; name: string } | null>;
      exportFile: (p: {
        content: string;
        extension: string;
        filterName: string;
        isBase64?: boolean;
      }) => Promise<{ filePath: string; name: string } | null>;
      importObject: () => Promise<{
        name: string;
        extension: string;
        content: string;
        isBase64: boolean;
      } | null>;
      resetCurrentPath: () => Promise<void>;
      setWindowTitle: (title: string) => Promise<void>;
    };
  }
}

type PendingDiscardAction =
  | { type: 'new' }
  | { type: 'preset'; id: PresetId }
  | { type: 'open' };

const DEFAULT_STYLE: ViewStyleState = {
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

export const App: React.FC = () => {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<BRepModel>(new BRepModel());
  const selectionRef = useRef<SelectionState>({
    edges: new Set(),
    faces: new Set(),
    guides: new Set(),
    dimensions: new Set(),
  });
  const viewportRef = useRef<ViewportManager | null>(null);
  const toolManagerRef = useRef<ToolManager | null>(null);

  const undoStackRef = useRef<ModelSnapshot[]>([]);
  const redoStackRef = useRef<ModelSnapshot[]>([]);

  const [activeTool, setActiveTool] = useState<ToolId>('select');
  const [units, setUnits] = useState<UnitType>('m');
  const unitsRef = useRef<UnitType>('m');
  unitsRef.current = units;

  const [jointSettings, setJointSettingsState] = useState<JointSettings>(() => {
    try {
      const raw = localStorage.getItem('modelapp.jointSettings');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<JointSettings>;
        const type = parsed.type;
        const validType =
          type === 'loosePin' || type === 'dowel' || type === 'rect' || type === 'dovetail';
        const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
        // Holgura y chaflán admiten 0 desde el panel (sin holgura / sin chaflán).
        const nonNegative = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
        if (
          validType &&
          positive(parsed.size) &&
          positive(parsed.depth) &&
          nonNegative(parsed.clearance) &&
          nonNegative(parsed.chamfer) &&
          typeof parsed.segments === 'number' &&
          Number.isFinite(parsed.segments) &&
          parsed.segments >= 3
        ) {
          return { ...DEFAULT_JOINT_SETTINGS, ...parsed, type };
        }
      }
    } catch {
      // localStorage puede no estar disponible (modo privado, SSR…).
    }
    return { ...DEFAULT_JOINT_SETTINGS };
  });
  const jointSettingsRef = useRef(jointSettings);
  jointSettingsRef.current = jointSettings;

  const [styleState, setStyleState] = useState<ViewStyleState>(DEFAULT_STYLE);
  const [isPerspective, setIsPerspective] = useState(true);
  const [activeMaterialId, setActiveMaterialId] = useState('col_cream');
  const [rightTab, setRightTab] = useState<RightPanelTab>(null); // Collapsed by default!
  const [searchOpen, setSearchOpen] = useState(false);

  const [vcbLabel, setVcbLabel] = useState('Medidas');
  const [vcbValue, setVcbValue] = useState('');
  const [vcbTyping, setVcbTyping] = useState<string | null>(null);
  const [statusText, setStatusText] = useState(
    'Haz clic para seleccionar. Doble clic: cara+bordes. Triple clic: todo lo conectado.'
  );
  const [tooltip, setTooltip] = useState<{ x: number; y: number; label: string; color: string } | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [solidDialog, setSolidDialog] = useState<{ groupIds: string[]; targetId?: string } | null>(
    null
  );
  const [solidDialogError, setSolidDialogError] = useState<string | null>(null);
  /** Con el diálogo de sólidos abierto se ignoran los atajos globales (deshacer, borrar…). */
  const solidDialogOpenRef = useRef(false);
  solidDialogOpenRef.current = solidDialog !== null;

  const [fileName, setFileName] = useState('Sin título');
  const [filePath, setFilePath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscardAction | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [rev, setRev] = useState(0);

  const syncWindowTitle = useCallback((name: string, isDirty: boolean) => {
    const title = `ModelApp 3D — ${name}${isDirty ? ' *' : ''}`;
    document.title = title;
    window.electronAPI?.setWindowTitle(title);
  }, []);

  const pushUndoSnapshot = useCallback((snap?: ModelSnapshot) => {
    const snapshot = snap || modelRef.current.serialize();
    undoStackRef.current.push(snapshot);
    if (undoStackRef.current.length > 60) {
      undoStackRef.current.shift();
    }
    redoStackRef.current = [];
  }, []);

  // Track latest snapshot before mutation
  const lastStableSnapRef = useRef<ModelSnapshot>(modelRef.current.serialize());

  const refreshView = useCallback(() => {
    viewportRef.current?.rebuildModel(modelRef.current, selectionRef.current, styleState);
    setRev((r) => r + 1);
  }, [styleState]);

  const handleModelMutated = useCallback(
    (recordUndo = true) => {
      if (recordUndo) {
        pushUndoSnapshot(lastStableSnapRef.current);
        lastStableSnapRef.current = modelRef.current.serialize();
      } else {
        lastStableSnapRef.current = modelRef.current.serialize();
      }
      setDirty(true);
      syncWindowTitle(fileName, true);
      setRev((r) => r + 1);
    },
    [fileName, pushUndoSnapshot, syncWindowTitle]
  );

  // Initialize Viewport & ToolManager once
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;

    const vp = new ViewportManager(host);
    viewportRef.current = vp;

    const tm = new ToolManager(
      modelRef.current,
      selectionRef.current,
      vp,
      DEFAULT_STYLE,
      () => unitsRef.current,
      {
        onModelMutated: (push) => handleModelMutated(push),
        onSelectionChanged: () => setRev((r) => r + 1),
        onVCBChange: (label, val) => {
          setVcbLabel(label);
          setVcbValue(val);
        },
        onStatusChange: (text) => setStatusText(text),
        onInferenceTooltip: (info) => setTooltip(info),
        onMarqueeChange: (rect) => setMarquee(rect),
        onMaterialPicked: (matId) => {
          setActiveMaterialId(matId);
          tm.setActiveMaterial(matId);
          setStatusText('Material capturado con cuentagotas');
        },
        onJointSettingsChanged: (settings) => {
          setJointSettingsState(settings);
          try {
            localStorage.setItem('modelapp.jointSettings', JSON.stringify(settings));
          } catch {
            // Sin persistencia disponible.
          }
        },
        onToolRequest: (toolId) => {
          tm.setTool(toolId);
          setActiveTool(toolId);
        },
        onContextMenu: (info) => setContextMenu(info),
      }
    );
    toolManagerRef.current = tm;
    tm.setJointSettings(jointSettingsRef.current);
    vp.rebuildModel(modelRef.current, selectionRef.current, DEFAULT_STYLE);

    const onResize = () => vp.resize();
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      vp.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectTool = useCallback((id: ToolId) => {
    toolManagerRef.current?.setTool(id);
    setActiveTool(id);
    setVcbTyping(null);
    if (id === 'paint') {
      setRightTab('materials');
    }
  }, []);

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    toolManagerRef.current?.beforeModelReplace();
    redoStackRef.current.push(modelRef.current.serialize());
    modelRef.current.deserialize(prev);
    lastStableSnapRef.current = prev;
    clearSelection(selectionRef.current);
    viewportRef.current?.rebuildModel(modelRef.current, selectionRef.current, styleState);
    toolManagerRef.current?.afterModelReplace();
    setRev((r) => r + 1);
  }, [styleState]);

  const handleRedo = useCallback(() => {
    const next = redoStackRef.current.pop();
    if (!next) return;
    toolManagerRef.current?.beforeModelReplace();
    undoStackRef.current.push(modelRef.current.serialize());
    modelRef.current.deserialize(next);
    lastStableSnapRef.current = next;
    clearSelection(selectionRef.current);
    viewportRef.current?.rebuildModel(modelRef.current, selectionRef.current, styleState);
    toolManagerRef.current?.afterModelReplace();
    setRev((r) => r + 1);
  }, [styleState]);

  const startNewDocument = useCallback(() => {
    modelRef.current.clear();
    clearSelection(selectionRef.current);
    undoStackRef.current = [];
    redoStackRef.current = [];
    lastStableSnapRef.current = modelRef.current.serialize();
    setFileName('Sin título');
    setFilePath(null);
    setDirty(false);
    window.electronAPI?.resetCurrentPath();
    syncWindowTitle('Sin título', false);
    viewportRef.current?.cameraController.setStandardView('iso', null);
    refreshView();
  }, [refreshView, syncWindowTitle]);

  const handleNew = useCallback(() => {
    if (dirty) {
      setPendingDiscard({ type: 'new' });
      return;
    }
    startNewDocument();
  }, [dirty, startNewDocument]);

  const applyPreset = useCallback(
    (id: PresetId) => {
      const built = buildPresetModel(id);
      modelRef.current.deserialize(built.serialize());
      clearSelection(selectionRef.current);
      undoStackRef.current = [];
      redoStackRef.current = [];
      lastStableSnapRef.current = modelRef.current.serialize();
      setFileName(`Plantilla (${id})`);
      setFilePath(null);
      setDirty(false);
      syncWindowTitle(`Plantilla (${id})`, false);
      const bbox = modelRef.current.getBoundingBox();
      viewportRef.current?.cameraController.setStandardView('iso', bbox);
      refreshView();
    },
    [refreshView, syncWindowTitle]
  );

  const handleLoadPreset = useCallback(
    (id: PresetId) => {
      if (dirty) {
        setPendingDiscard({ type: 'preset', id });
        return;
      }
      applyPreset(id);
    },
    [applyPreset, dirty]
  );

  const openDocument = useCallback(async () => {
    if (window.electronAPI) {
      const res = await window.electronAPI.openFile();
      if (!res) return;
      const parsed = JSON.parse(res.content) as ModelSnapshot;
      modelRef.current.deserialize(parsed);
      setUnits(modelRef.current.units || 'm');
      clearSelection(selectionRef.current);
      undoStackRef.current = [];
      redoStackRef.current = [];
      lastStableSnapRef.current = modelRef.current.serialize();
      setFileName(res.name);
      setFilePath(res.filePath);
      setDirty(false);
      syncWindowTitle(res.name, false);
      viewportRef.current?.cameraController.zoomExtents(modelRef.current.getBoundingBox());
      refreshView();
    } else {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.skm,.json';
      input.onchange = async () => {
        const f = input.files?.[0];
        if (!f) return;
        const text = await f.text();
        modelRef.current.deserialize(JSON.parse(text));
        lastStableSnapRef.current = modelRef.current.serialize();
        setFileName(f.name);
        setDirty(false);
        refreshView();
      };
      input.click();
    }
  }, [refreshView, syncWindowTitle]);

  const handleOpen = useCallback(() => {
    if (dirty) {
      setPendingDiscard({ type: 'open' });
      return;
    }
    void openDocument();
  }, [dirty, openDocument]);

  const downloadBlob = (content: string | Blob, name: string) => {
    const blob = content instanceof Blob ? content : new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSave = useCallback(async (): Promise<boolean> => {
    modelRef.current.units = units;
    const json = JSON.stringify(modelRef.current.serialize(), null, 2);
    if (window.electronAPI) {
      const res = await window.electronAPI.saveFile({ content: json, filePath });
      if (res) {
        setFilePath(res.filePath);
        setFileName(res.name);
        setDirty(false);
        syncWindowTitle(res.name, false);
        return true;
      }
      return false;
    }
    downloadBlob(json, `${fileName === 'Sin título' ? 'modelo' : fileName}.skm`);
    setDirty(false);
    return true;
  }, [fileName, filePath, syncWindowTitle, units]);

  const handleSaveAs = useCallback(async () => {
    modelRef.current.units = units;
    const json = JSON.stringify(modelRef.current.serialize(), null, 2);
    if (window.electronAPI) {
      const res = await window.electronAPI.saveFileAs({ content: json, suggestedName: `${fileName}.skm` });
      if (res) {
        setFilePath(res.filePath);
        setFileName(res.name);
        setDirty(false);
        syncWindowTitle(res.name, false);
      }
    } else {
      downloadBlob(json, 'modelo.skm');
    }
  }, [fileName, syncWindowTitle, units]);

  const runPendingDiscard = useCallback(() => {
    const action = pendingDiscard;
    setPendingDiscard(null);
    if (!action) return;
    if (action.type === 'new') startNewDocument();
    else if (action.type === 'preset') applyPreset(action.id);
    else void openDocument();
  }, [applyPreset, openDocument, pendingDiscard, startNewDocument]);

  const handleDiscardSave = useCallback(async () => {
    const saved = await handleSave();
    if (!saved) return; // El usuario canceló el diálogo de guardado.
    runPendingDiscard();
  }, [handleSave, runPendingDiscard]);

  const handleDiscardCancel = useCallback(() => setPendingDiscard(null), []);

  const handleExport = useCallback(async (fmt: 'obj' | 'stl' | 'glb') => {
    if (fmt === 'obj') {
      const data = exportOBJ(modelRef.current);
      if (window.electronAPI) {
        await window.electronAPI.exportFile({ content: data, extension: 'obj', filterName: 'Wavefront OBJ' });
      } else {
        downloadBlob(data, 'modelo.obj');
      }
    } else if (fmt === 'stl') {
      const data = exportSTL(modelRef.current);
      if (window.electronAPI) {
        await window.electronAPI.exportFile({ content: data, extension: 'stl', filterName: 'STL 3D Print' });
      } else {
        downloadBlob(data, 'modelo.stl');
      }
    } else {
      const b64 = await exportGLBBase64(modelRef.current);
      if (window.electronAPI) {
        await window.electronAPI.exportFile({
          content: b64,
          extension: 'glb',
          filterName: 'glTF Binario',
          isBase64: true,
        });
      } else {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        downloadBlob(new Blob([bytes], { type: 'model/gltf-binary' }), 'modelo.glb');
      }
    }
  }, []);

  const handleImportPayload = useCallback(
    async (name: string, extension: string, content: string | ArrayBuffer) => {
      try {
        setStatusText(`Importando ${name}…`);
        // Let the status paint before the (possibly long) synchronous import work.
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        const wasEmpty = modelRef.current.faces.size === 0 && modelRef.current.edges.size === 0;
        const res = await importObjectIntoModel(modelRef.current, { name, extension, content });

        clearSelection(selectionRef.current);
        if (res.groupId) {
          addGroupToSelection(modelRef.current, res.groupId, selectionRef.current);
        } else {
          for (const eId of res.edgeIds) selectionRef.current.edges.add(eId);
          for (const fId of res.faceIds) selectionRef.current.faces.add(fId);
        }

        handleModelMutated(true);
        refreshView();
        if (wasEmpty && res.bbox) {
          viewportRef.current?.cameraController.zoomExtents(res.bbox);
        }
        const objectName = modelRef.current.groups.get(res.groupId || '')?.name || name;
        setStatusText(`Objeto importado: ${objectName} (${res.faceCount} caras)`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Error al importar el archivo 3D.';
        setStatusText(`Error de importación: ${msg}`);
      }
    },
    [handleModelMutated, refreshView]
  );

  const handleImport = useCallback(async () => {
    if (window.electronAPI?.importObject) {
      const res = await window.electronAPI.importObject();
      if (!res) return;
      let payload: string | ArrayBuffer = res.content;
      if (res.isBase64) {
        const bin = atob(res.content);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        payload = bytes.buffer;
      }
      await handleImportPayload(res.name, res.extension, payload);
    } else {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.obj,.stl,.glb,.gltf,.skm,.json';
      input.onchange = async () => {
        const f = input.files?.[0];
        if (!f) return;
        const ext = f.name.split('.').pop()?.toLowerCase() || '';
        const isBinary = ext === 'stl' || ext === 'glb';
        const content = isBinary ? await f.arrayBuffer() : await f.text();
        await handleImportPayload(f.name, ext, content);
      };
      input.click();
    }
  }, [handleImportPayload]);

  const handleDeleteSelected = useCallback(() => {
    if (
      selectionRef.current.edges.size === 0 &&
      selectionRef.current.faces.size === 0 &&
      selectionRef.current.guides.size === 0 &&
      (selectionRef.current.dimensions?.size ?? 0) === 0 &&
      (selectionRef.current.groups?.size ?? 0) === 0
    ) {
      return;
    }
    deleteSelection(modelRef.current, selectionRef.current);
    clearSelection(selectionRef.current);
    handleModelMutated(true);
    refreshView();
  }, [handleModelMutated, refreshView]);

  const handleCreateObject = useCallback(() => {
    const selection = selectionRef.current;
    const total =
      selection.edges.size +
      selection.faces.size +
      selection.guides.size +
      (selection.dimensions?.size ?? 0) +
      (selection.groups?.size ?? 0);
    if (total === 0) {
      setStatusText('Selecciona elementos para crear un objeto.');
      return;
    }

    const group = modelRef.current.createGroup(selection);
    if (!group) {
      setStatusText('No se pudo crear el objeto con la selección actual.');
      return;
    }

    clearSelection(selection);
    addGroupToSelection(modelRef.current, group.id, selection);
    handleModelMutated(true);
    refreshView();
    setStatusText(
      `Objeto creado: ${group.name} (${group.faceIds.length} caras, ${group.edgeIds.length} aristas)`
    );
  }, [handleModelMutated, refreshView]);

  /** Caras de la selección actual, incluyendo las de los objetos seleccionados completos. */
  const collectSelectedFaceIds = useCallback((): Set<string> => {
    const model = modelRef.current;
    const selection = selectionRef.current;
    const faces = new Set<string>();
    for (const faceId of selection.faces) {
      if (model.faces.has(faceId)) faces.add(faceId);
    }
    for (const groupId of getSelectedGroupIds(model, selection)) {
      const group = model.groups.get(groupId);
      if (!group) continue;
      for (const faceId of group.faceIds) {
        if (model.faces.has(faceId)) faces.add(faceId);
      }
    }
    return faces;
  }, []);

  const handleSetCurveSegments = useCallback(
    (segments: number) => {
      const selection = selectionRef.current;
      const curves = getSelectedCurves(modelRef.current, selection);
      if (curves.length === 0) {
        setStatusText('Selecciona un círculo, polígono o arco para cambiar sus segmentos.');
        return;
      }
      let changed = 0;
      let error: string | null = null;
      for (const layout of curves) {
        const res = setCurveSegments(modelRef.current, layout.curve.id, segments);
        if (!res.ok) {
          error = res.error;
          continue;
        }
        // La selección pasa de las aristas antiguas a las regeneradas.
        for (const eid of layout.edgeIds) selection.edges.delete(eid);
        for (const eid of res.edgeIds) selection.edges.add(eid);
        changed++;
      }
      for (const fid of Array.from(selection.faces)) {
        if (!modelRef.current.faces.has(fid)) selection.faces.delete(fid);
      }
      if (changed > 0) {
        handleModelMutated(true);
        refreshView();
      }
      if (error) setStatusText(changed > 0 ? `${changed} curva(s) actualizadas. ${error}` : error);
      else setStatusText(`Segmentos cambiados a ${segments}.`);
    },
    [handleModelMutated, refreshView]
  );

  const handleExplodeObject = useCallback(
    (onlyGroupId?: string) => {
      const groupIds = onlyGroupId
        ? new Set([onlyGroupId])
        : getSelectedGroupIds(modelRef.current, selectionRef.current);
      if (groupIds.size === 0) {
        setStatusText('Selecciona un objeto para explotarlo.');
        return;
      }

      const exploded = {
        edges: [] as string[],
        faces: [] as string[],
        guides: [] as string[],
        dimensions: [] as string[],
      };
      const explodedNames: string[] = [];
      for (const groupId of groupIds) {
        const group = modelRef.current.groups.get(groupId);
        if (!group) continue;
        explodedNames.push(group.name);
        const res = modelRef.current.explodeGroup(groupId);
        if (!res) continue;
        exploded.edges.push(...res.edgeIds);
        exploded.faces.push(...res.faceIds);
        exploded.guides.push(...res.guideIds);
        exploded.dimensions.push(...res.dimensionIds);
      }

      if (explodedNames.length === 0) {
        setStatusText('No se pudo explotar el objeto seleccionado.');
        return;
      }

      clearSelection(selectionRef.current);
      for (const id of exploded.edges) {
        if (modelRef.current.edges.has(id)) selectionRef.current.edges.add(id);
      }
      for (const id of exploded.faces) {
        if (modelRef.current.faces.has(id)) selectionRef.current.faces.add(id);
      }
      for (const id of exploded.guides) {
        if (modelRef.current.guides.has(id)) selectionRef.current.guides.add(id);
      }
      for (const id of exploded.dimensions) {
        if (modelRef.current.dimensions.has(id)) selectionRef.current.dimensions!.add(id);
      }

      handleModelMutated(true);
      refreshView();
      setStatusText(
        explodedNames.length === 1
          ? `Objeto explotado: ${explodedNames[0]}`
          : `Objetos explotados: ${explodedNames.join(', ')}`
      );
    },
    [handleModelMutated, refreshView]
  );

  const handleIntersectFaces = useCallback(
    (requestedScope?: IntersectScope, extraFaceId?: string) => {
      const model = modelRef.current;
      const selectedFaces = collectSelectedFaceIds();
      if (extraFaceId && model.faces.has(extraFaceId)) selectedFaces.add(extraFaceId);
      const scope: IntersectScope =
        requestedScope ??
        (selectedFaces.size >= 2 ? 'selection' : selectedFaces.size === 1 ? 'context' : 'model');

      if (model.faces.size < 2) {
        setStatusText('Se necesitan al menos dos caras para intersecar.');
        return;
      }
      if (scope === 'selection' && selectedFaces.size < 2) {
        setStatusText('Selecciona al menos dos caras (o dos objetos) para intersecar la selección.');
        return;
      }
      if (scope === 'context' && selectedFaces.size === 0) {
        setStatusText('Selecciona una o más caras para intersecarlas con el resto del modelo.');
        return;
      }

      const result = intersectFaces(model, { scope, selectedFaces });
      if (result.createdEdges === 0 && result.createdFaces === 0 && result.splitFaces === 0) {
        setStatusText('No se han encontrado intersecciones nuevas entre las caras.');
        return;
      }

      // Las caras y aristas originales pueden haber cambiado de id al dividirse.
      clearSelection(selectionRef.current);
      handleModelMutated(true);
      refreshView();
      const scopeLabel =
        scope === 'selection' ? 'selección' : scope === 'context' ? 'contexto' : 'modelo';
      setStatusText(
        `Intersecar caras (${scopeLabel}): ${result.createdEdges} aristas y ${result.createdFaces} caras nuevas` +
          (result.splitFaces > 0 ? `; ${result.splitFaces} caras divididas.` : '.')
      );
    },
    [collectSelectedFaceIds, handleModelMutated, refreshView]
  );

  const handleOpenSolidTools = useCallback((fromGroupId?: string) => {
    const model = modelRef.current;
    const ids = new Set(getSelectedGroupIds(model, selectionRef.current));
    if (fromGroupId && model.groups.has(fromGroupId)) ids.add(fromGroupId);
    const existing = Array.from(ids).filter((id) => model.groups.has(id));
    if (existing.length < 2) {
      setStatusText(
        'Selecciona al menos dos objetos cerrados para usar las herramientas de sólidos.'
      );
      return;
    }
    const targetId =
      fromGroupId && existing.includes(fromGroupId) ? fromGroupId : existing[0];
    setSolidDialogError(null);
    setSolidDialog({ groupIds: existing, targetId });
  }, []);

  const handleRunSolidTools = useCallback(
    (operation: SolidOperation, targetGroupId: string, cutterGroupId: string) => {
      if (!solidDialog) return;
      const groupIds =
        operation === 'union' ? solidDialog.groupIds : [targetGroupId, cutterGroupId];
      // La operación trabaja sobre una copia y restaura el modelo si falla al aplicarse; aun así,
      // ante un error inesperado se vuelve al estado previo y se informa en el diálogo.
      const backup = modelRef.current.serialize();
      let result: ReturnType<typeof executeSolidTools>;
      try {
        result = executeSolidTools(modelRef.current, {
          operation,
          groupIds,
          targetGroupId,
          cutterGroupId,
        });
      } catch (error) {
        modelRef.current.deserialize(backup);
        refreshView();
        const message = `Error inesperado en la operación de sólidos: ${(error as Error).message}`;
        setSolidDialogError(message);
        setStatusText(message);
        return;
      }

      if (!result.ok) {
        setSolidDialogError(result.error || 'No se pudo completar la operación de sólidos.');
        setStatusText(result.error || 'No se pudo completar la operación de sólidos.');
        return;
      }

      setSolidDialogError(null);
      clearSelection(selectionRef.current);
      for (const groupId of result.resultGroupIds) {
        addGroupToSelection(modelRef.current, groupId, selectionRef.current);
      }
      handleModelMutated(true);
      refreshView();
      setSolidDialog(null);
      setStatusText(result.message || 'Operación de sólidos completada.');
    },
    [handleModelMutated, refreshView, solidDialog]
  );

  const handleReverseSelectedFaces = useCallback(() => {
    if (selectionRef.current.faces.size === 0) return;
    for (const fid of selectionRef.current.faces) {
      modelRef.current.reverseFace(fid);
    }
    handleModelMutated(true);
    refreshView();
  }, [handleModelMutated, refreshView]);

  const handleSelectAll = useCallback(() => {
    clearSelection(selectionRef.current);
    for (const id of modelRef.current.edges.keys()) selectionRef.current.edges.add(id);
    for (const id of modelRef.current.faces.keys()) selectionRef.current.faces.add(id);
    for (const id of modelRef.current.guides.keys()) selectionRef.current.guides.add(id);
    for (const id of modelRef.current.dimensions.keys()) selectionRef.current.dimensions!.add(id);
    if (!selectionRef.current.groups) selectionRef.current.groups = new Set();
    for (const id of modelRef.current.groups.keys()) selectionRef.current.groups.add(id);
    refreshView();
  }, [refreshView]);

  const handleUpdateStyle = useCallback((patch: Partial<ViewStyleState>) => {
    setStyleState((prev) => {
      const next = { ...prev, ...patch };
      toolManagerRef.current?.setStyle(next);
      return next;
    });
  }, []);

  const handleJointSettingsChange = useCallback((settings: JointSettings) => {
    setJointSettingsState(settings);
    try {
      localStorage.setItem('modelapp.jointSettings', JSON.stringify(settings));
    } catch {
      // Sin persistencia disponible.
    }
    toolManagerRef.current?.setJointSettings(settings);
  }, []);

  const handleSetView = useCallback((view: StandardView) => {
    const bbox = modelRef.current.getBoundingBox();
    viewportRef.current?.cameraController.setStandardView(view, bbox);
  }, []);

  const handleZoomExtents = useCallback(() => {
    viewportRef.current?.cameraController.zoomExtents(modelRef.current.getBoundingBox());
  }, []);

  const handleTogglePerspective = useCallback(() => {
    setIsPerspective((prev) => {
      const next = !prev;
      viewportRef.current?.cameraController.setPerspective(next);
      return next;
    });
  }, []);

  // Global keyboard shortcuts & SketchUp auto-VCB numeric capture
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // El diálogo de sólidos atiende su propio Escape; el resto de teclas no debe tocar el modelo.
      if (solidDialogOpenRef.current) return;
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (e.shiftKey) handleSaveAs();
        else handleSave();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        handleOpen();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        handleNew();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        handleImport();
        return;
      }
      if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (e.shiftKey) handleExplodeObject();
        else handleCreateObject();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !inInput) {
        e.preventDefault();
        handleSelectAll();
        return;
      }

      // Un <select> enfocado no es un campo de texto: Escape le quita el foco para
      // que los atajos y la escritura al cuadro de medidas vuelvan a funcionar.
      if (target?.tagName === 'SELECT' && e.key === 'Escape') {
        target.blur();
        return;
      }

      if (inInput) return;

      if (e.key === 'Escape') {
        setVcbTyping(null);
        toolManagerRef.current?.cancelCurrent();
        return;
      }
      const isDeleteKey = e.key === 'Delete' || e.key === 'Del' || e.code === 'Delete';
      const isBackspace = e.key === 'Backspace';
      if (isBackspace && vcbTyping !== null) {
        e.preventDefault();
        setVcbTyping((prev) => (prev && prev.length > 1 ? prev.slice(0, -1) : null));
        return;
      }
      if (isDeleteKey || isBackspace) {
        e.preventDefault();
        if (vcbTyping !== null) setVcbTyping(null);
        handleDeleteSelected();
        return;
      }

      if (e.key === 'Enter' && vcbTyping !== null) {
        e.preventDefault();
        toolManagerRef.current?.submitVCB(vcbTyping);
        setVcbTyping(null);
        return;
      }
      if (e.key === 'Enter') {
        if (toolManagerRef.current?.confirmCurrent()) e.preventDefault();
        return;
      }

      // Capture numeric typing directly into VCB (SketchUp style!)
      if (!e.ctrlKey && !e.altKey && !e.metaKey && /^[0-9.,;\-]$/.test(e.key)) {
        e.preventDefault();
        setVcbTyping((prev) => (prev === null ? e.key : prev + e.key));
        return;
      }
      // Con una medida a medio escribir, las letras son unidades o sufijos ("50cm", "48s"),
      // no atajos de herramienta.
      if (vcbTyping !== null && !e.ctrlKey && !e.altKey && !e.metaKey && /^[a-zA-Z ]$/.test(e.key)) {
        e.preventDefault();
        setVcbTyping((prev) => (prev ?? '') + e.key);
        return;
      }

      // Arrow keys lock inference axes
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        toolManagerRef.current?.toggleAxisLock('x');
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        toolManagerRef.current?.toggleAxisLock('y');
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        toolManagerRef.current?.toggleAxisLock('z');
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        toolManagerRef.current?.toggleAxisLock(null);
        return;
      }

      if (e.shiftKey && e.key.toLowerCase() === 'z') {
        handleZoomExtents();
        return;
      }

      // Tool hotkeys
      const k = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        selectTool('select');
      } else if (k === 'e') selectTool('eraser');
      else if (k === 'l') selectTool('line');
      else if (k === 'r') selectTool('rectangle');
      else if (k === 'p') selectTool('pushpull');
      else if (k === 'f') selectTool('offset');
      else if (k === 'm') selectTool('move');
      else if (k === 'q') selectTool('rotate');
      else if (k === 's') selectTool('scale');
      else if (k === 'h') selectTool('pan');
      else if (k === 'o') selectTool('orbit');
      else if (k === 'b') selectTool('paint');
      else if (k === 't') selectTool('tape');
      else if (k === 'c') selectTool('circle');
      else if (k === 'a') selectTool('arc');
      else if (k === 'z') selectTool('zoom');
    };

    // Tras elegir una opción, el <select> conservaría el foco y se tragaría los
    // atajos y los números del cuadro de medidas: se suelta en cuanto cambia.
    const releaseSelect = (e: Event) => {
      if (e.target instanceof HTMLSelectElement) e.target.blur();
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('change', releaseSelect, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('change', releaseSelect, true);
    };
  }, [
    handleCreateObject,
    handleDeleteSelected,
    handleExplodeObject,
    handleImport,
    handleNew,
    handleOpen,
    handleRedo,
    handleSave,
    handleSaveAs,
    handleSelectAll,
    handleUndo,
    handleZoomExtents,
    selectTool,
    vcbTyping,
  ]);

  const handlePaletteAction = useCallback(
    (actionId: string) => {
      if (actionId === 'zoomExtents') handleZoomExtents();
      else if (actionId === 'toggleShadows') handleUpdateStyle({ showShadows: !styleState.showShadows });
      else if (actionId === 'toggleXray') handleUpdateStyle({ xray: !styleState.xray });
      else if (actionId === 'toggleGrid') handleUpdateStyle({ showGrid: !styleState.showGrid });
      else if (actionId === 'undo') handleUndo();
      else if (actionId === 'redo') handleRedo();
      else if (actionId === 'importObject') handleImport();
      else if (actionId === 'createObject') handleCreateObject();
      else if (actionId === 'explodeObject') handleExplodeObject();
      else if (actionId === 'intersectFaces') handleIntersectFaces();
      else if (actionId === 'solidTools') handleOpenSolidTools();
    },
    [
      handleCreateObject,
      handleExplodeObject,
      handleImport,
      handleIntersectFaces,
      handleOpenSolidTools,
      handleRedo,
      handleUndo,
      handleUpdateStyle,
      handleZoomExtents,
      styleState.showGrid,
      styleState.showShadows,
      styleState.xray,
    ]
  );

  void rev;

  const selectedElementCount =
    selectionRef.current.edges.size +
    selectionRef.current.faces.size +
    selectionRef.current.guides.size +
    (selectionRef.current.dimensions?.size ?? 0);
  const selectedGroupIds = getSelectedGroupIds(modelRef.current, selectionRef.current);
  const selectedFaceIdsForIntersect = collectSelectedFaceIds();
  const canIntersectFaces = modelRef.current.faces.size >= 2;
  const contextGroupId = contextMenu
    ? modelRef.current.getGroupForEntity({
        edgeId: contextMenu.edgeId,
        faceId: contextMenu.faceId,
        guideId: contextMenu.guideId,
        dimensionId: contextMenu.dimensionId,
      })?.id
    : undefined;

  const solidToolCandidateIds = new Set(selectedGroupIds);
  if (contextGroupId) solidToolCandidateIds.add(contextGroupId);
  const canOpenSolidTools = solidToolCandidateIds.size >= 2;
  const canCutPlane = selectedGroupIds.size > 0 || Boolean(contextGroupId);
  const canCreateJoint = selectedGroupIds.size > 0 || Boolean(contextGroupId);
  const solidDialogGroups: SolidGroupOption[] = solidDialog
    ? solidDialog.groupIds
        .map((id) => modelRef.current.groups.get(id))
        .filter(Boolean)
        .map((group) => ({ id: group!.id, name: group!.name }))
    : [];

  return (
    <div className="app-shell">
      <TopMenuBar
        fileName={fileName}
        dirty={dirty}
        canUndo={undoStackRef.current.length > 0}
        canRedo={redoStackRef.current.length > 0}
        canCreateObject={selectedElementCount > 0}
        canExplodeObject={selectedGroupIds.size > 0}
        canIntersectFaces={canIntersectFaces}
        canOpenSolidTools={selectedGroupIds.size >= 2}
        isPerspective={isPerspective}
        styleState={styleState}
        onNew={handleNew}
        onLoadPreset={handleLoadPreset}
        onOpen={handleOpen}
        onSave={handleSave}
        onSaveAs={handleSaveAs}
        onImport={handleImport}
        onExport={handleExport}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSelectAll={handleSelectAll}
        onDeleteSelected={handleDeleteSelected}
        onCreateObject={handleCreateObject}
        onExplodeObject={() => handleExplodeObject()}
        onIntersectFaces={() => handleIntersectFaces()}
        onOpenSolidTools={() => handleOpenSolidTools()}
        onReverseSelectedFaces={handleReverseSelectedFaces}
        onToggleStyle={handleUpdateStyle}
        onSetFaceMode={(mode: FaceDisplayMode) => handleUpdateStyle({ faceMode: mode })}
        onTogglePerspective={handleTogglePerspective}
        onSetView={handleSetView}
        onZoomExtents={handleZoomExtents}
        onClearGuides={() => {
          modelRef.current.guides.clear();
          handleModelMutated(true);
          refreshView();
        }}
      />

      <main
        className="viewport-stage"
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            setDragActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node)) {
            setDragActive(false);
          }
        }}
        onDrop={async (e) => {
          e.preventDefault();
          setDragActive(false);
          const f = e.dataTransfer?.files?.[0];
          if (!f) return;
          const ext = f.name.split('.').pop()?.toLowerCase() || '';
          const isBinary = ext === 'stl' || ext === 'glb';
          const content = isBinary ? await f.arrayBuffer() : await f.text();
          await handleImportPayload(f.name, ext, content);
        }}
      >
        <div ref={canvasHostRef} className="viewport-canvas-host" />

        {dragActive && (
          <div className="drop-import-overlay">
            <div className="drop-import-card">
              Suelta aquí para importar objeto 3D (.obj, .stl, .glb, .gltf, .skm)
            </div>
          </div>
        )}

        <LeftToolbar
          activeTool={activeTool}
          onSelectTool={selectTool}
          onOpenSearch={() => setSearchOpen(true)}
        />

        <RightPanels
          activeTab={rightTab}
          onChangeTab={setRightTab}
          activeMaterialId={activeMaterialId}
          onSelectMaterial={(id) => {
            setActiveMaterialId(id);
            toolManagerRef.current?.setActiveMaterial(id);
            selectTool('paint');
          }}
          onCreateCustomColor={(hex) => {
            const id = `custom_${hex.replace('#', '')}`;
            modelRef.current.customMaterials.set(id, {
              id,
              name: `Color ${hex.toUpperCase()}`,
              category: 'Colores',
              color: hex,
              roughness: 0.72,
              textureType: 'none',
            });
            setActiveMaterialId(id);
            toolManagerRef.current?.setActiveMaterial(id);
            setRev((r) => r + 1);
          }}
          model={modelRef.current}
          selection={selectionRef.current}
          units={units}
          styleState={styleState}
          isPerspective={isPerspective}
          onUpdateStyle={handleUpdateStyle}
          onSetView={handleSetView}
          onTogglePerspective={handleTogglePerspective}
          onZoomExtents={handleZoomExtents}
          onReverseSelectedFaces={handleReverseSelectedFaces}
          onCreateObject={handleCreateObject}
          onExplodeObject={() => handleExplodeObject()}
          onSetCurveSegments={handleSetCurveSegments}
          jointActive={activeTool === 'joint'}
          jointSettings={jointSettings}
          onJointSettingsChange={handleJointSettingsChange}
        />

        {tooltip && tooltip.label && (
          <div
            className="inference-tooltip"
            style={{
              left: tooltip.x,
              top: tooltip.y,
              borderLeftColor: tooltip.color,
            }}
          >
            {tooltip.label}
          </div>
        )}

        {marquee && (
          <div
            className={`marquee-box ${marquee.crossing ? 'crossing' : ''}`}
            style={{
              left: Math.min(marquee.x1, marquee.x2),
              top: Math.min(marquee.y1, marquee.y2),
              width: Math.abs(marquee.x2 - marquee.x1),
              height: Math.abs(marquee.y2 - marquee.y1),
            }}
          />
        )}

        <StatusBar
          statusText={statusText}
          units={units}
          onChangeUnits={(u) => {
            setUnits(u);
            modelRef.current.units = u;
          }}
          faceCount={modelRef.current.faces.size}
          edgeCount={modelRef.current.edges.size}
        />

        <MeasurementsBox
          label={vcbLabel}
          value={vcbValue}
          editingValue={vcbTyping}
          onChangeEditing={(val) => setVcbTyping(val)}
          onSubmit={(val) => {
            toolManagerRef.current?.submitVCB(val);
            setVcbTyping(null);
          }}
          onCancelEditing={() => setVcbTyping(null)}
        />
      </main>

      <SearchPalette
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectTool={selectTool}
        onSelectView={handleSetView}
        onAction={handlePaletteAction}
      />

      <ContextMenu
        menu={contextMenu}
        selectionCount={selectedElementCount}
        canCreateObject={selectedElementCount > 0}
        canExplodeObject={selectedGroupIds.size > 0}
        canIntersectFaces={canIntersectFaces}
        canIntersectSelection={selectedFaceIdsForIntersect.size >= 2}
        canIntersectContext={selectedFaceIdsForIntersect.size >= 1 || Boolean(contextMenu?.faceId)}
        canOpenSolidTools={canOpenSolidTools}
        canCutPlane={canCutPlane}
        canCreateJoint={canCreateJoint}
        contextGroupId={contextGroupId}
        onCreateObject={handleCreateObject}
        onExplodeObject={(groupId) => handleExplodeObject(groupId)}
        onIntersectFaces={(scope) => handleIntersectFaces(scope, contextMenu?.faceId)}
        onOpenSolidTools={() => handleOpenSolidTools(contextGroupId)}
        onCutPlane={() => selectTool('cut')}
        onCreateJoint={() => selectTool('joint')}
        onClose={() => setContextMenu(null)}
        onDelete={() => {
          const sel = selectionRef.current;
          const totalSelected =
            sel.edges.size +
            sel.faces.size +
            sel.guides.size +
            (sel.dimensions?.size ?? 0) +
            (sel.groups?.size ?? 0);
          const clickedInSelection =
            (contextMenu?.edgeId && sel.edges.has(contextMenu.edgeId)) ||
            (contextMenu?.faceId && sel.faces.has(contextMenu.faceId)) ||
            (contextMenu?.guideId && sel.guides.has(contextMenu.guideId)) ||
            (contextMenu?.dimensionId && sel.dimensions?.has(contextMenu.dimensionId)) ||
            (contextGroupId && selectedGroupIds.has(contextGroupId));

          if (
            totalSelected > 0 &&
            (totalSelected > 1 ||
              clickedInSelection ||
              (!contextMenu?.edgeId &&
                !contextMenu?.faceId &&
                !contextMenu?.guideId &&
                !contextMenu?.dimensionId))
          ) {
            handleDeleteSelected();
          } else if (contextMenu?.edgeId) {
            modelRef.current.deleteEdge(contextMenu.edgeId);
            handleModelMutated(true);
            refreshView();
          } else if (contextMenu?.guideId) {
            modelRef.current.guides.delete(contextMenu.guideId);
            handleModelMutated(true);
            refreshView();
          } else if (contextMenu?.dimensionId) {
            modelRef.current.dimensions.delete(contextMenu.dimensionId);
            handleModelMutated(true);
            refreshView();
          } else if (contextMenu?.faceId) {
            modelRef.current.deleteFace(contextMenu.faceId);
            handleModelMutated(true);
            refreshView();
          }
        }}
        onReverseFace={() => {
          if (contextMenu?.faceId) {
            modelRef.current.reverseFace(contextMenu.faceId);
            handleModelMutated(true);
            refreshView();
          }
        }}
        onSelectConnected={() => {
          clearSelection(selectionRef.current);
          if (contextGroupId) {
            addGroupToSelection(modelRef.current, contextGroupId, selectionRef.current);
          } else {
            const conn = modelRef.current.getConnectedGeometry({
              faceId: contextMenu?.faceId,
              edgeId: contextMenu?.edgeId,
            });
            for (const id of conn.edges) selectionRef.current.edges.add(id);
            for (const id of conn.faces) selectionRef.current.faces.add(id);
          }
          refreshView();
        }}
        onPushPullFace={() => selectTool('pushpull')}
        onOffsetFace={() => selectTool('offset')}
        onChamferEdge={() => selectTool('chamfer')}
        onFilletEdge={() => selectTool('fillet')}
        onZoomExtents={handleZoomExtents}
      />

      <SolidToolsDialog
        open={solidDialog !== null}
        groups={solidDialogGroups}
        initialTargetId={solidDialog?.targetId}
        error={solidDialogError}
        onClose={() => {
          setSolidDialog(null);
          setSolidDialogError(null);
        }}
        onRun={handleRunSolidTools}
      />

      <UnsavedChangesDialog
        open={pendingDiscard !== null}
        fileName={fileName}
        onSave={handleDiscardSave}
        onDiscard={runPendingDiscard}
        onCancel={handleDiscardCancel}
      />
    </div>
  );
};
