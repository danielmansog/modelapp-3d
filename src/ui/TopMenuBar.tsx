import React, { useEffect, useRef, useState } from 'react';
import { Undo2, Redo2, Box } from 'lucide-react';
import { FaceDisplayMode, StandardView, ViewStyleState } from '../engine/types';
import { PRESETS, PresetId } from '../engine/presets';

interface TopMenuBarProps {
  fileName: string;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canCreateObject: boolean;
  canExplodeObject: boolean;
  canIntersectFaces: boolean;
  canOpenSolidTools: boolean;
  isPerspective: boolean;
  styleState: ViewStyleState;
  onNew: () => void;
  onLoadPreset: (id: PresetId) => void;
  onOpen: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onImport: () => void;
  onExport: (fmt: 'obj' | 'stl' | 'glb') => void;
  onUndo: () => void;
  onRedo: () => void;
  onSelectAll: () => void;
  onDeleteSelected: () => void;
  onCreateObject: () => void;
  onExplodeObject: () => void;
  onIntersectFaces: () => void;
  onOpenSolidTools: () => void;
  onReverseSelectedFaces: () => void;
  onToggleStyle: (patch: Partial<ViewStyleState>) => void;
  onSetFaceMode: (mode: FaceDisplayMode) => void;
  onTogglePerspective: () => void;
  onSetView: (view: StandardView) => void;
  onZoomExtents: () => void;
  onClearGuides: () => void;
}

type MenuId = 'archivo' | 'edicion' | 'ver' | 'camara' | 'plantillas' | null;

export const TopMenuBar: React.FC<TopMenuBarProps> = ({
  fileName,
  dirty,
  canUndo,
  canRedo,
  canCreateObject,
  canExplodeObject,
  canIntersectFaces,
  canOpenSolidTools,
  isPerspective,
  styleState,
  onNew,
  onLoadPreset,
  onOpen,
  onSave,
  onSaveAs,
  onImport,
  onExport,
  onUndo,
  onRedo,
  onSelectAll,
  onDeleteSelected,
  onCreateObject,
  onExplodeObject,
  onIntersectFaces,
  onOpenSolidTools,
  onReverseSelectedFaces,
  onToggleStyle,
  onSetFaceMode,
  onTogglePerspective,
  onSetView,
  onZoomExtents,
  onClearGuides,
}) => {
  const [openMenu, setOpenMenu] = useState<MenuId>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, []);

  const act = (fn: () => void) => {
    fn();
    setOpenMenu(null);
  };

  return (
    <header className="top-menubar" ref={barRef}>
      <div className="menubar-left">
        <div className="app-brand" title="ModelApp 3D">
          <Box size={14} strokeWidth={2.2} color="#1D4ED8" />
          <span>ModelApp</span>
        </div>

        <div className="menu-items">
          <div className="menu-anchor">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'archivo' ? 'open' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'archivo' ? null : 'archivo')}
            >
              Archivo
            </button>
            {openMenu === 'archivo' && (
              <div className="menu-dropdown">
                <button type="button" onClick={() => act(onNew)}>
                  <span>Nuevo</span><kbd>Ctrl+N</kbd>
                </button>
                <button type="button" onClick={() => act(onOpen)}>
                  <span>Abrir (.skm / .json)...</span><kbd>Ctrl+O</kbd>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(onSave)}>
                  <span>Guardar</span><kbd>Ctrl+S</kbd>
                </button>
                <button type="button" onClick={() => act(onSaveAs)}>
                  <span>Guardar como...</span><kbd>Ctrl+Shift+S</kbd>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(onImport)}>
                  <span>Importar objeto 3D (.obj, .stl, .glb, .skm)...</span><kbd>Ctrl+I</kbd>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(() => onExport('obj'))}>
                  <span>Exportar Wavefront (.obj)...</span>
                </button>
                <button type="button" onClick={() => act(() => onExport('stl'))}>
                  <span>Exportar Impresión 3D (.stl)...</span>
                </button>
                <button type="button" onClick={() => act(() => onExport('glb'))}>
                  <span>Exportar glTF Binario (.glb)...</span>
                </button>
              </div>
            )}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'edicion' ? 'open' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'edicion' ? null : 'edicion')}
            >
              Edición
            </button>
            {openMenu === 'edicion' && (
              <div className="menu-dropdown">
                <button type="button" disabled={!canUndo} onClick={() => act(onUndo)}>
                  <span>Deshacer</span><kbd>Ctrl+Z</kbd>
                </button>
                <button type="button" disabled={!canRedo} onClick={() => act(onRedo)}>
                  <span>Rehacer</span><kbd>Ctrl+Y</kbd>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(onSelectAll)}>
                  <span>Seleccionar todo</span><kbd>Ctrl+A</kbd>
                </button>
                <button type="button" onClick={() => act(onDeleteSelected)}>
                  <span>Eliminar selección</span><kbd>Supr</kbd>
                </button>
                <div className="menu-sep" />
                <button
                  type="button"
                  disabled={!canCreateObject}
                  onClick={() => act(onCreateObject)}
                >
                  <span>Crear objeto</span><kbd>Ctrl+G</kbd>
                </button>
                <button
                  type="button"
                  disabled={!canExplodeObject}
                  onClick={() => act(onExplodeObject)}
                >
                  <span>Explotar objeto</span><kbd>Ctrl+Shift+G</kbd>
                </button>
                <button
                  type="button"
                  disabled={!canIntersectFaces}
                  onClick={() => act(onIntersectFaces)}
                >
                  <span>Intersecar caras</span>
                </button>
                <button
                  type="button"
                  disabled={!canOpenSolidTools}
                  onClick={() => act(onOpenSolidTools)}
                >
                  <span>Herramientas de sólidos...</span>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(onReverseSelectedFaces)}>
                  <span>Invertir caras seleccionadas</span>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(onClearGuides)}>
                  <span>Eliminar todas las guías</span>
                </button>
              </div>
            )}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'ver' ? 'open' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'ver' ? null : 'ver')}
            >
              Ver
            </button>
            {openMenu === 'ver' && (
              <div className="menu-dropdown">
                <button type="button" onClick={() => act(() => onToggleStyle({ showAxes: !styleState.showAxes }))}>
                  <span>{styleState.showAxes ? '✓ ' : ''}Ejes</span>
                </button>
                <button type="button" onClick={() => act(() => onToggleStyle({ showGrid: !styleState.showGrid }))}>
                  <span>{styleState.showGrid ? '✓ ' : ''}Rejilla de suelo</span>
                </button>
                <button type="button" onClick={() => act(() => onToggleStyle({ showShadows: !styleState.showShadows }))}>
                  <span>{styleState.showShadows ? '✓ ' : ''}Sombras</span>
                </button>
                <button type="button" onClick={() => act(() => onToggleStyle({ showProfiles: !styleState.showProfiles }))}>
                  <span>{styleState.showProfiles ? '✓ ' : ''}Perfiles</span>
                </button>
                <button type="button" onClick={() => act(() => onToggleStyle({ xray: !styleState.xray }))}>
                  <span>{styleState.xray ? '✓ ' : ''}Rayos X</span>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(() => onSetFaceMode('shaded_textures'))}>
                  <span>{styleState.faceMode === 'shaded_textures' ? '● ' : ''}Sombreado con texturas</span>
                </button>
                <button type="button" onClick={() => act(() => onSetFaceMode('shaded'))}>
                  <span>{styleState.faceMode === 'shaded' ? '● ' : ''}Sombreado simple</span>
                </button>
                <button type="button" onClick={() => act(() => onSetFaceMode('monochrome'))}>
                  <span>{styleState.faceMode === 'monochrome' ? '● ' : ''}Monocromo</span>
                </button>
                <button type="button" onClick={() => act(() => onSetFaceMode('wireframe'))}>
                  <span>{styleState.faceMode === 'wireframe' ? '● ' : ''}Alambre (Wireframe)</span>
                </button>
              </div>
            )}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'camara' ? 'open' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'camara' ? null : 'camara')}
            >
              Cámara
            </button>
            {openMenu === 'camara' && (
              <div className="menu-dropdown">
                <button type="button" onClick={() => act(onTogglePerspective)}>
                  <span>{isPerspective ? '✓ ' : ''}Perspectiva</span>
                </button>
                <button type="button" onClick={() => act(onTogglePerspective)}>
                  <span>{!isPerspective ? '✓ ' : ''}Proyección paralela</span>
                </button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(() => onSetView('iso'))}><span>Isométrica</span></button>
                <button type="button" onClick={() => act(() => onSetView('top'))}><span>Planta (Superior)</span></button>
                <button type="button" onClick={() => act(() => onSetView('front'))}><span>Frontal</span></button>
                <button type="button" onClick={() => act(() => onSetView('back'))}><span>Posterior</span></button>
                <button type="button" onClick={() => act(() => onSetView('left'))}><span>Izquierda</span></button>
                <button type="button" onClick={() => act(() => onSetView('right'))}><span>Derecha</span></button>
                <div className="menu-sep" />
                <button type="button" onClick={() => act(onZoomExtents)}>
                  <span>Ver todo (Zoom Extensión)</span><kbd>Shift+Z</kbd>
                </button>
              </div>
            )}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className={`menu-trigger ${openMenu === 'plantillas' ? 'open' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'plantillas' ? null : 'plantillas')}
            >
              Plantillas
            </button>
            {openMenu === 'plantillas' && (
              <div className="menu-dropdown">
                {PRESETS.map((p) => (
                  <button key={p.id} type="button" onClick={() => act(() => onLoadPreset(p.id))}>
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="menubar-right">
        <span className="file-pill">
          {fileName}
          {dirty ? ' *' : ''}
        </span>
        <button
          type="button"
          className="mini-icon-btn"
          disabled={!canUndo}
          onClick={onUndo}
          title="Deshacer (Ctrl+Z)"
        >
          <Undo2 size={14} />
        </button>
        <button
          type="button"
          className="mini-icon-btn"
          disabled={!canRedo}
          onClick={onRedo}
          title="Rehacer (Ctrl+Y)"
        >
          <Redo2 size={14} />
        </button>
      </div>
    </header>
  );
};
