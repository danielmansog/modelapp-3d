import React, { useState } from 'react';
import { ToolId } from '../engine/types';
import {
  ArcIcon,
  ChamferIcon,
  FilletIcon,
  CircleIcon,
  CutPlaneIcon,
  DimensionIcon,
  EraserIcon,
  LineIcon,
  MoreDotsIcon,
  MoveIcon,
  OffsetIcon,
  OrbitIcon,
  PaintIcon,
  PanIcon,
  PolygonIcon,
  ProtractorIcon,
  PushPullIcon,
  RectangleIcon,
  RevolveIcon,
  RotateIcon,
  ScaleIcon,
  SearchIcon,
  SelectIcon,
  TapeIcon,
  ZoomIcon,
  JointIcon,
} from './Icons';

interface ToolButtonMeta {
  id: ToolId;
  label: string;
  shortcut: string;
  icon: React.ReactNode;
}

const PRIMARY_TOOLS: ToolButtonMeta[] = [
  { id: 'select', label: 'Seleccionar', shortcut: 'Espacio', icon: <SelectIcon /> },
  { id: 'eraser', label: 'Borrar', shortcut: 'E', icon: <EraserIcon /> },
  { id: 'line', label: 'Línea', shortcut: 'L', icon: <LineIcon /> },
  { id: 'rectangle', label: 'Rectángulo', shortcut: 'R', icon: <RectangleIcon /> },
  { id: 'pushpull', label: 'Empujar/Tirar', shortcut: 'P', icon: <PushPullIcon /> },
  { id: 'move', label: 'Mover', shortcut: 'M', icon: <MoveIcon /> },
  { id: 'rotate', label: 'Rotar', shortcut: 'Q', icon: <RotateIcon /> },
  { id: 'scale', label: 'Escala', shortcut: 'S', icon: <ScaleIcon /> },
  { id: 'pan', label: 'Desplazar', shortcut: 'H', icon: <PanIcon /> },
  { id: 'orbit', label: 'Orbitar', shortcut: 'O', icon: <OrbitIcon /> },
  { id: 'paint', label: 'Pintar', shortcut: 'B', icon: <PaintIcon /> },
  { id: 'tape', label: 'Medir', shortcut: 'T', icon: <TapeIcon /> },
  { id: 'circle', label: 'Círculo', shortcut: 'C', icon: <CircleIcon /> },
  { id: 'zoom', label: 'Zoom', shortcut: 'Z', icon: <ZoomIcon /> },
  { id: 'protractor', label: 'Transportador', shortcut: '', icon: <ProtractorIcon /> },
];

const EXTRA_TOOLS: ToolButtonMeta[] = [
  { id: 'arc', label: 'Arco de 2 puntos', shortcut: 'A', icon: <ArcIcon /> },
  { id: 'offset', label: 'Equidistancia', shortcut: 'F', icon: <OffsetIcon /> },
  { id: 'polygon', label: 'Polígono', shortcut: '', icon: <PolygonIcon /> },
  { id: 'dimension', label: 'Acotación', shortcut: '', icon: <DimensionIcon /> },
  { id: 'chamfer', label: 'Chaflán', shortcut: '', icon: <ChamferIcon /> },
  { id: 'fillet', label: 'Redondear arista', shortcut: '', icon: <FilletIcon /> },
  { id: 'revolve', label: 'Revolución', shortcut: '', icon: <RevolveIcon /> },
  { id: 'cut', label: 'Cortar por plano', shortcut: '', icon: <CutPlaneIcon /> },
  { id: 'joint', label: 'Unión entre piezas', shortcut: '', icon: <JointIcon /> },
];

interface LeftToolbarProps {
  activeTool: ToolId;
  onSelectTool: (id: ToolId) => void;
  onOpenSearch: () => void;
}

export const LeftToolbar: React.FC<LeftToolbarProps> = ({
  activeTool,
  onSelectTool,
  onOpenSearch,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);

  const isExtraActive = EXTRA_TOOLS.some((t) => t.id === activeTool);

  return (
    <div className="left-toolbar-dock">
      {/* Standalone Search button card at top-left, matching screenshot */}
      <button
        type="button"
        className="search-card-btn"
        onClick={onOpenSearch}
        title="Buscar herramienta o comando (Ctrl+K)"
      >
        <SearchIcon size={21} />
      </button>

      {/* Main vertical tool strip */}
      <div className="tool-strip">
        {PRIMARY_TOOLS.map((tool) => {
          const active = activeTool === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              className={`tool-btn ${active ? 'active' : ''}`}
              onClick={() => {
                setMoreOpen(false);
                onSelectTool(tool.id);
              }}
              title={tool.shortcut ? `${tool.label} (${tool.shortcut})` : tool.label}
            >
              {tool.icon}
            </button>
          );
        })}

        <div className="tool-more-wrap">
          <button
            type="button"
            className={`tool-btn ${isExtraActive || moreOpen ? 'active' : ''}`}
            onClick={() => setMoreOpen((v) => !v)}
            title="Más herramientas (Arco, Equidistancia, Polígono, Acotación, Chaflán, Redondeo, Revolución, Cortar por plano, Unión)"
          >
            <MoreDotsIcon />
          </button>

          {moreOpen && (
            <div className="tool-flyout">
              {EXTRA_TOOLS.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  className={`flyout-item ${activeTool === tool.id ? 'active' : ''}`}
                  onClick={() => {
                    onSelectTool(tool.id);
                    setMoreOpen(false);
                  }}
                >
                  <span className="flyout-icon">{tool.icon}</span>
                  <span className="flyout-label">{tool.label}</span>
                  {tool.shortcut && <kbd className="flyout-kbd">{tool.shortcut}</kbd>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
