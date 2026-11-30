import React, { useEffect, useState } from 'react';
import { Palette, Info, Sliders, Camera, HelpCircle, X } from 'lucide-react';
import { BUILTIN_MATERIALS, getMaterialDef } from '../engine/materials';
import { BRepModel } from '../engine/model';
import {
  FaceDisplayMode,
  SelectionState,
  StandardView,
  UnitType,
  ViewStyleState,
} from '../engine/types';
import { formatArea, formatLength } from '../engine/math';
import { MAX_CURVE_SEGMENTS, getSelectedCurves, minCurveSegments } from '../engine/curves';
import {
  JOINT_TYPE_LABELS,
  JointSettings,
  JointType,
} from '../engine/joints';

export type RightPanelTab = 'materials' | 'info' | 'styles' | 'views' | 'help' | null;

interface RightPanelsProps {
  activeTab: RightPanelTab;
  onChangeTab: (tab: RightPanelTab) => void;
  activeMaterialId: string;
  onSelectMaterial: (matId: string) => void;
  onCreateCustomColor: (hex: string) => void;
  model: BRepModel;
  selection: SelectionState;
  units: UnitType;
  styleState: ViewStyleState;
  isPerspective: boolean;
  onUpdateStyle: (patch: Partial<ViewStyleState>) => void;
  onSetView: (view: StandardView) => void;
  onTogglePerspective: () => void;
  onZoomExtents: () => void;
  onReverseSelectedFaces: () => void;
  onCreateObject: () => void;
  onExplodeObject: () => void;
  /** Cambia el número de segmentos de las curvas (círculos, polígonos, arcos) seleccionadas. */
  onSetCurveSegments: (segments: number) => void;
  jointActive: boolean;
  jointSettings: JointSettings;
  onJointSettingsChange: (settings: JointSettings) => void;
}

/** Campo numérico para cambiar los segmentos; aplica con Enter o con el botón. */
const SegmentsField: React.FC<{ value: number | null; min: number; onApply: (n: number) => void }> = ({
  value,
  min,
  onApply,
}) => {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => setText(value === null ? '' : String(value)), [value]);
  const n = parseInt(text, 10);
  const valid = Number.isFinite(n) && n >= min && n <= MAX_CURVE_SEGMENTS && n !== value;
  const apply = () => {
    if (valid) onApply(n);
  };
  return (
    <div className="segments-field">
      <label htmlFor="curve-segments">Segmentos</label>
      <input
        id="curve-segments"
        type="number"
        min={min}
        max={MAX_CURVE_SEGMENTS}
        step={1}
        value={text}
        placeholder={value === null ? 'varios' : undefined}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') apply();
          if (e.key === 'Escape') setText(value === null ? '' : String(value));
        }}
      />
      <button type="button" className="tray-btn" disabled={!valid} onClick={apply}>
        Aplicar
      </button>
    </div>
  );
};

/** Campo numérico del panel de unión: edita en mm (o número de segmentos) y aplica al confirmar. */
const JointNumberField: React.FC<{
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  step: number;
  /** 1000 para longitudes en metros mostradas en mm; 1 para número de segmentos. */
  displayScale: number;
  integer?: boolean;
}> = ({ label, value, onChange, min, step, displayScale, integer = false }) => {
  const toText = (v: number) => String(Math.round(v * displayScale * 1000) / 1000);
  const [text, setText] = useState(toText(value));
  useEffect(() => setText(toText(value)), [value, displayScale]);
  const apply = () => {
    const n = parseFloat(text.replace(',', '.'));
    if (!Number.isFinite(n)) {
      setText(toText(value));
      return;
    }
    const next = integer ? Math.round(n) : n / displayScale;
    if (next < min) {
      setText(toText(value));
      return;
    }
    onChange(next);
    setText(toText(next));
  };
  return (
    <div className="joint-field">
      <label>{label}</label>
      <input
        type="number"
        min={min * displayScale}
        step={step}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            apply();
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === 'Escape') setText(toText(value));
        }}
      />
    </div>
  );
};

export const RightPanels: React.FC<RightPanelsProps> = ({
  activeTab,
  onChangeTab,
  activeMaterialId,
  onSelectMaterial,
  onCreateCustomColor,
  model,
  selection,
  units,
  styleState,
  isPerspective,
  onUpdateStyle,
  onSetView,
  onTogglePerspective,
  onZoomExtents,
  onReverseSelectedFaces,
  onCreateObject,
  onExplodeObject,
  onSetCurveSegments,
  jointActive,
  jointSettings,
  onJointSettingsChange,
}) => {
  const [matCategory, setMatCategory] = useState<string>('Todos');
  const [customHex, setCustomHex] = useState('#3B82F6');

  const toggle = (tab: Exclude<RightPanelTab, null>) => {
    onChangeTab(activeTab === tab ? null : tab);
  };

  const categories = ['Todos', 'Colores', 'Madera', 'Piedra y Ladrillo', 'Metal y Vidrio', 'Superficies'];
  const allMats = [...BUILTIN_MATERIALS, ...Array.from(model.customMaterials.values())];
  const visibleMats =
    matCategory === 'Todos' ? allMats : allMats.filter((m) => m.category === matCategory);

  // Compute selection info
  let infoTitle = 'Ninguna entidad seleccionada';
  let infoDetails: { k: string; v: string }[] = [
    { k: 'Vértices totales', v: String(model.vertices.size) },
    { k: 'Aristas totales', v: String(model.edges.size) },
    { k: 'Caras totales', v: String(model.faces.size) },
  ];

  const selectedGroupIds = Array.from(selection.groups || []).filter((id) =>
    model.groups.has(id)
  );
  const hasSelectedGroups = selectedGroupIds.length > 0;
  const selectedCurves = getSelectedCurves(model, selection);
  const curveSegmentsValue =
    selectedCurves.length > 0 && selectedCurves.every((c) => c.curve.segments === selectedCurves[0].curve.segments)
      ? selectedCurves[0].curve.segments
      : null;
  const curveMinSegments = selectedCurves.some((c) => c.curve.kind === 'circle')
    ? minCurveSegments('circle')
    : minCurveSegments('arc');
  // Selección formada exactamente por una curva (y, como mucho, las caras que encierra).
  const singleCurve =
    !hasSelectedGroups && selectedCurves.length === 1 && selection.edges.size === selectedCurves[0].edgeIds.length
      ? selectedCurves[0].curve
      : null;
  const hasAnySelection =
    selection.faces.size > 0 ||
    selection.edges.size > 0 ||
    selection.guides.size > 0 ||
    (selection.dimensions?.size ?? 0) > 0;

  if (hasSelectedGroups) {
    const groups = selectedGroupIds.map((id) => model.groups.get(id)!);
    const groupFaces = groups.reduce((sum, g) => sum + g.faceIds.length, 0);
    const groupEdges = groups.reduce((sum, g) => sum + g.edgeIds.length, 0);
    infoTitle = groups.length === 1 ? 'Objeto (1)' : `Objetos (${groups.length})`;
    infoDetails = [
      ...(groups.length === 1
        ? [{ k: 'Nombre', v: groups[0].name }]
        : [{ k: 'Nombres', v: groups.map((g) => g.name).join(', ') }]),
      { k: 'Caras', v: String(groupFaces) },
      { k: 'Aristas', v: String(groupEdges) },
    ];
  } else if (singleCurve) {
    const deg = (singleCurve.sweep * 180) / Math.PI;
    infoTitle = singleCurve.kind === 'arc' ? 'Arco (1)' : 'Círculo / polígono (1)';
    infoDetails = [
      { k: 'Radio', v: formatLength(singleCurve.radius, units) },
      ...(singleCurve.kind === 'arc' ? [{ k: 'Ángulo', v: `${deg.toFixed(1)}°` }] : []),
      ...(selection.faces.size > 0 ? [{ k: 'Caras', v: String(selection.faces.size) }] : []),
    ];
  } else if (selection.faces.size === 1 && selection.edges.size === 0) {
    const fId = Array.from(selection.faces)[0];
    const f = model.faces.get(fId);
    if (f) {
      infoTitle = 'Cara (1)';
      const mat = getMaterialDef(f.frontMaterial, model.customMaterials);
      infoDetails = [
        { k: 'Área', v: formatArea(model.computeFaceArea(fId), units) },
        { k: 'Material frente', v: mat.name },
        { k: 'Huecos internos', v: String(f.holes.length) },
        {
          k: 'Normal',
          v: `(${f.normal.x.toFixed(2)}, ${f.normal.y.toFixed(2)}, ${f.normal.z.toFixed(2)})`,
        },
      ];
    }
  } else if (selection.edges.size === 1 && selection.faces.size === 0) {
    const eId = Array.from(selection.edges)[0];
    infoTitle = 'Arista (1)';
    infoDetails = [
      { k: 'Longitud', v: formatLength(model.computeEdgeLength(eId), units) },
      { k: 'Caras unidas', v: String(model.getFacesForEdge(eId).length) },
    ];
  } else if (selection.faces.size > 0 || selection.edges.size > 0) {
    infoTitle = 'Selección múltiple';
    let totalArea = 0;
    for (const fId of selection.faces) totalArea += model.computeFaceArea(fId);
    let totalLen = 0;
    for (const eId of selection.edges) totalLen += model.computeEdgeLength(eId);
    infoDetails = [
      { k: 'Caras', v: String(selection.faces.size) },
      { k: 'Aristas', v: String(selection.edges.size) },
      ...(selection.faces.size > 0 ? [{ k: 'Área acumulada', v: formatArea(totalArea, units) }] : []),
      ...(selection.edges.size > 0 ? [{ k: 'Longitud acumulada', v: formatLength(totalLen, units) }] : []),
    ];
  }

  return (
    <div className="right-dock-wrap">
      {jointActive && (
        <aside className="right-tray joint-panel">
          <div className="tray-header">
            <span>Unión entre piezas</span>
          </div>
          <div className="tray-body">
            <div className="tray-sublabel">Tipo de encaje</div>
            <select
              className="tray-select"
              value={jointSettings.type}
              onChange={(e) =>
                onJointSettingsChange({
                  ...jointSettings,
                  type: e.target.value as JointType,
                })
              }
            >
              {(Object.keys(JOINT_TYPE_LABELS) as JointType[]).map((type) => (
                <option key={type} value={type}>
                  {JOINT_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
            <JointNumberField
              label="Tamaño (mm)"
              value={jointSettings.size}
              min={0.001}
              step={0.5}
              displayScale={1000}
              onChange={(size) => onJointSettingsChange({ ...jointSettings, size })}
            />
            <JointNumberField
              label="Profundidad (mm)"
              value={jointSettings.depth}
              min={0.001}
              step={0.5}
              displayScale={1000}
              onChange={(depth) => onJointSettingsChange({ ...jointSettings, depth })}
            />
            <JointNumberField
              label="Holgura por lado (mm)"
              value={jointSettings.clearance}
              min={0}
              step={0.05}
              displayScale={1000}
              onChange={(clearance) =>
                onJointSettingsChange({ ...jointSettings, clearance })
              }
            />
            <JointNumberField
              label="Chaflán de entrada (mm)"
              value={jointSettings.chamfer}
              min={0}
              step={0.1}
              displayScale={1000}
              onChange={(chamfer) => onJointSettingsChange({ ...jointSettings, chamfer })}
            />
            <JointNumberField
              label="Segmentos"
              value={jointSettings.segments}
              min={3}
              step={1}
              displayScale={1}
              integer
              onChange={(segments) => onJointSettingsChange({ ...jointSettings, segments })}
            />
            <div className="joint-hint">
              Clic en la cara A, clic en la cara enfrentada de B, punto del encaje y Enter o clic
              para aplicar. Las flechas alinean la orientación con X/Y/Z.
            </div>
          </div>
        </aside>
      )}
      {activeTab && (
        <aside className="right-tray">
          <div className="tray-header">
            <span>
              {activeTab === 'materials' && 'Materiales'}
              {activeTab === 'info' && 'Información de entidad'}
              {activeTab === 'styles' && 'Estilos y Sombras'}
              {activeTab === 'views' && 'Vistas de Cámara'}
              {activeTab === 'help' && 'Atajos de Teclado'}
            </span>
            <button type="button" className="tray-close" onClick={() => onChangeTab(null)}>
              <X size={14} />
            </button>
          </div>

          <div className="tray-body">
            {activeTab === 'materials' && (
              <>
                <select
                  className="tray-select"
                  value={matCategory}
                  onChange={(e) => setMatCategory(e.target.value)}
                >
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <div className="mat-grid">
                  {visibleMats.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`mat-swatch ${activeMaterialId === m.id ? 'active' : ''}`}
                      onClick={() => onSelectMaterial(m.id)}
                      title={m.name}
                    >
                      <span
                        className="mat-color-box"
                        style={{
                          background: m.color,
                          opacity: m.opacity ?? 1,
                        }}
                      />
                      <span className="mat-name">{m.name}</span>
                    </button>
                  ))}
                </div>
                <div className="custom-color-row">
                  <input
                    type="color"
                    value={customHex}
                    onChange={(e) => setCustomHex(e.target.value)}
                  />
                  <button
                    type="button"
                    className="tray-btn"
                    onClick={() => onCreateCustomColor(customHex)}
                  >
                    Añadir color
                  </button>
                </div>
              </>
            )}

            {activeTab === 'info' && (
              <div className="info-list">
                <div className="info-title">{infoTitle}</div>
                {infoDetails.map((row) => (
                  <div key={row.k} className="info-row">
                    <span>{row.k}</span>
                    <strong>{row.v}</strong>
                  </div>
                ))}
                {selectedCurves.length > 0 && (
                  <SegmentsField value={curveSegmentsValue} min={curveMinSegments} onApply={onSetCurveSegments} />
                )}
                {hasAnySelection && (
                  <button type="button" className="tray-btn" onClick={onCreateObject}>
                    Crear objeto con la selección
                  </button>
                )}
                {hasSelectedGroups && (
                  <button type="button" className="tray-btn" onClick={onExplodeObject}>
                    Explotar objeto
                  </button>
                )}
                {selection.faces.size > 0 && (
                  <button type="button" className="tray-btn" onClick={onReverseSelectedFaces}>
                    Invertir caras seleccionadas
                  </button>
                )}
              </div>
            )}

            {activeTab === 'styles' && (
              <div className="styles-panel">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={styleState.showAxes}
                    onChange={(e) => onUpdateStyle({ showAxes: e.target.checked })}
                  />
                  Mostrar ejes (X, Y, Z)
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={styleState.showGrid}
                    onChange={(e) => onUpdateStyle({ showGrid: e.target.checked })}
                  />
                  Rejilla en suelo
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={styleState.showShadows}
                    onChange={(e) => onUpdateStyle({ showShadows: e.target.checked })}
                  />
                  Sombras solares
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={styleState.showProfiles}
                    onChange={(e) => onUpdateStyle({ showProfiles: e.target.checked })}
                  />
                  Perfiles marcados
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={styleState.xray}
                    onChange={(e) => onUpdateStyle({ xray: e.target.checked })}
                  />
                  Rayos X (transparencia)
                </label>

                <div className="tray-sublabel">Modo de visualización</div>
                <select
                  className="tray-select"
                  value={styleState.faceMode}
                  onChange={(e) => onUpdateStyle({ faceMode: e.target.value as FaceDisplayMode })}
                >
                  <option value="shaded_textures">Sombreado con texturas</option>
                  <option value="shaded">Sombreado simple</option>
                  <option value="monochrome">Monocromo</option>
                  <option value="wireframe">Alambre</option>
                </select>

                <div className="tray-sublabel">Azimut solar ({styleState.sunAzimuth}°)</div>
                <input
                  type="range"
                  min={0}
                  max={360}
                  value={styleState.sunAzimuth}
                  onChange={(e) => onUpdateStyle({ sunAzimuth: Number(e.target.value) })}
                />
                <div className="tray-sublabel">Elevación solar ({styleState.sunElevation}°)</div>
                <input
                  type="range"
                  min={10}
                  max={85}
                  value={styleState.sunElevation}
                  onChange={(e) => onUpdateStyle({ sunElevation: Number(e.target.value) })}
                />
              </div>
            )}

            {activeTab === 'views' && (
              <div className="views-panel">
                <div className="views-grid">
                  <button type="button" className="tray-btn" onClick={() => onSetView('iso')}>Isométrica</button>
                  <button type="button" className="tray-btn" onClick={() => onSetView('top')}>Planta</button>
                  <button type="button" className="tray-btn" onClick={() => onSetView('front')}>Frontal</button>
                  <button type="button" className="tray-btn" onClick={() => onSetView('back')}>Posterior</button>
                  <button type="button" className="tray-btn" onClick={() => onSetView('left')}>Izquierda</button>
                  <button type="button" className="tray-btn" onClick={() => onSetView('right')}>Derecha</button>
                </div>
                <button type="button" className="tray-btn" onClick={onZoomExtents}>
                  Zoom Extensión (Ver todo)
                </button>
                <button type="button" className="tray-btn" onClick={onTogglePerspective}>
                  Cámara: {isPerspective ? 'Perspectiva' : 'Paralela'}
                </button>
              </div>
            )}

            {activeTab === 'help' && (
              <div className="help-shortcuts">
                <div><kbd>Espacio</kbd> Seleccionar</div>
                <div><kbd>E</kbd> Borrar</div>
                <div><kbd>L</kbd> Línea / Lápiz</div>
                <div><kbd>R</kbd> Rectángulo</div>
                <div><kbd>P</kbd> Empujar / Tirar</div>
                <div><kbd>F</kbd> Equidistancia</div>
                <div><kbd>M</kbd> Mover (Ctrl: Copiar)</div>
                <div><kbd>Q</kbd> Rotar</div>
                <div><kbd>S</kbd> Escalar</div>
                <div><kbd>C</kbd> Círculo</div>
                <div><kbd>A</kbd> Arco</div>
                <div><kbd>B</kbd> Pintar</div>
                <div><kbd>T</kbd> Medir / Guía</div>
                <div><kbd>O</kbd> Orbitar (o botón central)</div>
                <div><kbd>H</kbd> Desplazar (o Shift+central)</div>
                <div><kbd>← ↑ →</kbd> Bloquear eje Y / Z / X</div>
                <div><kbd>Ctrl+K</kbd> Buscar comando</div>
              </div>
            )}
          </div>
        </aside>
      )}

      <div className="right-rail">
        <button
          type="button"
          className={`rail-btn ${activeTab === 'materials' ? 'active' : ''}`}
          onClick={() => toggle('materials')}
          title="Materiales"
        >
          <Palette size={17} />
        </button>
        <button
          type="button"
          className={`rail-btn ${activeTab === 'info' ? 'active' : ''}`}
          onClick={() => toggle('info')}
          title="Información de entidad"
        >
          <Info size={17} />
        </button>
        <button
          type="button"
          className={`rail-btn ${activeTab === 'styles' ? 'active' : ''}`}
          onClick={() => toggle('styles')}
          title="Estilos y Sombras"
        >
          <Sliders size={17} />
        </button>
        <button
          type="button"
          className={`rail-btn ${activeTab === 'views' ? 'active' : ''}`}
          onClick={() => toggle('views')}
          title="Vistas de Cámara"
        >
          <Camera size={17} />
        </button>
        <button
          type="button"
          className={`rail-btn ${activeTab === 'help' ? 'active' : ''}`}
          onClick={() => toggle('help')}
          title="Atajos de teclado"
        >
          <HelpCircle size={17} />
        </button>
      </div>
    </div>
  );
};
