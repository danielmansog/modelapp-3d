import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { StandardView, ToolId } from '../engine/types';

export interface SearchCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  action: () => void;
}

interface SearchPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectTool: (id: ToolId) => void;
  onSelectView: (v: StandardView) => void;
  onAction: (actionId: string) => void;
}

export const SearchPalette: React.FC<SearchPaletteProps> = ({
  open,
  onClose,
  onSelectTool,
  onSelectView,
  onAction,
}) => {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const commands: SearchCommand[] = useMemo(
    () => [
      { id: 't-select', label: 'Seleccionar', category: 'Herramientas', shortcut: 'Espacio', action: () => onSelectTool('select') },
      { id: 't-eraser', label: 'Borrar', category: 'Herramientas', shortcut: 'E', action: () => onSelectTool('eraser') },
      { id: 't-line', label: 'Línea / Lápiz', category: 'Herramientas', shortcut: 'L', action: () => onSelectTool('line') },
      { id: 't-rect', label: 'Rectángulo', category: 'Herramientas', shortcut: 'R', action: () => onSelectTool('rectangle') },
      { id: 't-pushpull', label: 'Empujar/Tirar', category: 'Herramientas', shortcut: 'P', action: () => onSelectTool('pushpull') },
      { id: 't-offset', label: 'Equidistancia (Offset)', category: 'Herramientas', shortcut: 'F', action: () => onSelectTool('offset') },
      { id: 't-move', label: 'Mover', category: 'Herramientas', shortcut: 'M', action: () => onSelectTool('move') },
      { id: 't-rotate', label: 'Rotar', category: 'Herramientas', shortcut: 'Q', action: () => onSelectTool('rotate') },
      { id: 't-scale', label: 'Escala', category: 'Herramientas', shortcut: 'S', action: () => onSelectTool('scale') },
      { id: 't-circle', label: 'Círculo', category: 'Herramientas', shortcut: 'C', action: () => onSelectTool('circle') },
      { id: 't-arc', label: 'Arco de 2 puntos', category: 'Herramientas', shortcut: 'A', action: () => onSelectTool('arc') },
      { id: 't-polygon', label: 'Polígono', category: 'Herramientas', action: () => onSelectTool('polygon') },
      { id: 't-paint', label: 'Pintar (Materiales)', category: 'Herramientas', shortcut: 'B', action: () => onSelectTool('paint') },
      { id: 't-tape', label: 'Medir / Línea guía', category: 'Herramientas', shortcut: 'T', action: () => onSelectTool('tape') },
      { id: 't-protractor', label: 'Transportador', category: 'Herramientas', action: () => onSelectTool('protractor') },
      { id: 't-dimension', label: 'Acotación', category: 'Herramientas', action: () => onSelectTool('dimension') },
      { id: 't-chamfer', label: 'Chaflán recto en arista', category: 'Herramientas', action: () => onSelectTool('chamfer') },
      { id: 't-fillet', label: 'Redondear arista (chaflán redondeado)', category: 'Herramientas', action: () => onSelectTool('fillet') },
      { id: 't-revolve', label: 'Revolución (perfil alrededor de un eje)', category: 'Herramientas', action: () => onSelectTool('revolve') },
      { id: 't-cut', label: 'Cortar por plano (impresión 3D)', category: 'Herramientas', action: () => onSelectTool('cut') },
      { id: 't-joint', label: 'Unión entre piezas (encaje)', category: 'Herramientas', action: () => onSelectTool('joint') },
      { id: 't-orbit', label: 'Orbitar', category: 'Cámara', shortcut: 'O', action: () => onSelectTool('orbit') },
      { id: 't-pan', label: 'Desplazar', category: 'Cámara', shortcut: 'H', action: () => onSelectTool('pan') },
      { id: 't-zoom', label: 'Zoom', category: 'Cámara', shortcut: 'Z', action: () => onSelectTool('zoom') },
      { id: 'v-iso', label: 'Vista Isométrica', category: 'Cámara', action: () => onSelectView('iso') },
      { id: 'v-top', label: 'Vista Planta (Superior)', category: 'Cámara', action: () => onSelectView('top') },
      { id: 'v-front', label: 'Vista Frontal', category: 'Cámara', action: () => onSelectView('front') },
      { id: 'v-right', label: 'Vista Derecha', category: 'Cámara', action: () => onSelectView('right') },
      { id: 'a-extents', label: 'Zoom Extensión (Ver todo)', category: 'Cámara', shortcut: 'Shift+Z', action: () => onAction('zoomExtents') },
      { id: 'a-shadows', label: 'Alternar Sombras', category: 'Ver', action: () => onAction('toggleShadows') },
      { id: 'a-xray', label: 'Alternar Rayos X', category: 'Ver', action: () => onAction('toggleXray') },
      { id: 'a-grid', label: 'Alternar Rejilla en el suelo', category: 'Ver', action: () => onAction('toggleGrid') },
      { id: 'a-undo', label: 'Deshacer', category: 'Edición', shortcut: 'Ctrl+Z', action: () => onAction('undo') },
      { id: 'a-redo', label: 'Rehacer', category: 'Edición', shortcut: 'Ctrl+Y', action: () => onAction('redo') },
      { id: 'a-create-object', label: 'Crear objeto con la selección', category: 'Edición', shortcut: 'Ctrl+G', action: () => onAction('createObject') },
      { id: 'a-explode-object', label: 'Explotar objeto', category: 'Edición', shortcut: 'Ctrl+Shift+G', action: () => onAction('explodeObject') },
      { id: 'a-intersect-faces', label: 'Intersecar caras', category: 'Edición', action: () => onAction('intersectFaces') },
      { id: 'a-solid-tools', label: 'Herramientas de sólidos...', category: 'Edición', action: () => onAction('solidTools') },
      { id: 'a-import', label: 'Importar objeto 3D...', category: 'Archivo', shortcut: 'Ctrl+I', action: () => onAction('importObject') },
    ],
    [onAction, onSelectTool, onSelectView]
  );

  useEffect(() => {
    if (open) {
      setQuery('');
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const filtered = q
    ? commands.filter(
        (c) =>
          c.label.toLowerCase().includes(q) ||
          c.category.toLowerCase().includes(q) ||
          (c.shortcut && c.shortcut.toLowerCase().includes(q))
      )
    : commands.slice(0, 12);

  return (
    <div className="search-backdrop" onClick={onClose}>
      <div className="search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="search-input-row">
          <Search size={16} color="#475569" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && filtered.length > 0) {
                filtered[0].action();
                onClose();
              }
            }}
            placeholder="Buscar herramientas, vistas o comandos..."
          />
          <kbd className="search-esc">ESC</kbd>
        </div>
        <div className="search-results">
          {filtered.length === 0 ? (
            <div className="search-empty">No se encontraron resultados</div>
          ) : (
            filtered.map((cmd) => (
              <button
                key={cmd.id}
                type="button"
                className="search-result-item"
                onClick={() => {
                  cmd.action();
                  onClose();
                }}
              >
                <span className="search-res-label">{cmd.label}</span>
                <span className="search-res-meta">
                  <span className="search-res-cat">{cmd.category}</span>
                  {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
