import React, { useEffect } from 'react';
import type { IntersectScope } from '../engine/intersect';

export interface ContextMenuState {
  x: number;
  y: number;
  faceId?: string;
  edgeId?: string;
  guideId?: string;
  dimensionId?: string;
}

interface ContextMenuProps {
  menu: ContextMenuState | null;
  selectionCount: number;
  canCreateObject: boolean;
  canExplodeObject: boolean;
  canIntersectFaces: boolean;
  canIntersectSelection: boolean;
  canIntersectContext: boolean;
  canOpenSolidTools: boolean;
  canCutPlane: boolean;
  canCreateJoint: boolean;
  contextGroupId?: string;
  onClose: () => void;
  onCreateObject: () => void;
  onExplodeObject: (groupId?: string) => void;
  onIntersectFaces: (scope?: IntersectScope) => void;
  onOpenSolidTools: () => void;
  onCutPlane: () => void;
  onCreateJoint: () => void;
  onDelete: () => void;
  onReverseFace: () => void;
  onSelectConnected: () => void;
  onPushPullFace: () => void;
  onOffsetFace: () => void;
  onChamferEdge: () => void;
  onFilletEdge: () => void;
  onZoomExtents: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  menu,
  selectionCount,
  canCreateObject,
  canExplodeObject,
  canIntersectFaces,
  canIntersectSelection,
  canIntersectContext,
  canOpenSolidTools,
  canCutPlane,
  canCreateJoint,
  contextGroupId,
  onClose,
  onCreateObject,
  onExplodeObject,
  onIntersectFaces,
  onOpenSolidTools,
  onCutPlane,
  onCreateJoint,
  onDelete,
  onReverseFace,
  onSelectConnected,
  onPushPullFace,
  onOffsetFace,
  onChamferEdge,
  onFilletEdge,
  onZoomExtents,
}) => {
  useEffect(() => {
    if (!menu) return;
    const handle = () => onClose();
    window.addEventListener('click', handle);
    return () => window.removeEventListener('click', handle);
  }, [menu, onClose]);

  if (!menu) return null;

  return (
    <div
      className="context-menu"
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      {menu.faceId && (
        <>
          <button type="button" onClick={() => { onPushPullFace(); onClose(); }}>
            Empujar/Tirar cara
          </button>
          <button type="button" onClick={() => { onOffsetFace(); onClose(); }}>
            Equidistancia en cara
          </button>
          <button type="button" onClick={() => { onReverseFace(); onClose(); }}>
            Invertir cara
          </button>
          <div className="menu-sep" />
        </>
      )}
      {menu.edgeId && (
        <>
          <button type="button" onClick={() => { onChamferEdge(); onClose(); }}>
            Chaflán en arista
          </button>
          <button type="button" onClick={() => { onFilletEdge(); onClose(); }}>
            Redondear arista
          </button>
          <div className="menu-sep" />
        </>
      )}
      {(menu.faceId || menu.edgeId) && (
        <button type="button" onClick={() => { onSelectConnected(); onClose(); }}>
          Seleccionar todo lo conectado
        </button>
      )}
      {(canCreateObject || canExplodeObject || contextGroupId) && (
        <>
          {canCreateObject && (
            <button type="button" onClick={() => { onCreateObject(); onClose(); }}>
              Crear objeto con la selección
            </button>
          )}
          {(canExplodeObject || contextGroupId) && (
            <button type="button" onClick={() => { onExplodeObject(contextGroupId); onClose(); }}>
              Explotar objeto
            </button>
          )}
          <div className="menu-sep" />
        </>
      )}
      {canIntersectFaces && (
        <>
          <div className="context-submenu-wrap">
            <button
              type="button"
              className="context-submenu-parent"
              onClick={() => { onIntersectFaces(); onClose(); }}
            >
              <span>Intersecar caras</span>
              <span className="context-submenu-arrow">▸</span>
            </button>
            <div className="context-submenu-panel">
              <button
                type="button"
                disabled={!canIntersectSelection}
                onClick={() => { onIntersectFaces('selection'); onClose(); }}
              >
                Con la selección
              </button>
              <button
                type="button"
                disabled={!canIntersectContext}
                onClick={() => { onIntersectFaces('context'); onClose(); }}
              >
                Con el contexto
              </button>
              <button
                type="button"
                onClick={() => { onIntersectFaces('model'); onClose(); }}
              >
                Con el modelo
              </button>
            </div>
          </div>
          <div className="menu-sep" />
        </>
      )}
      {canCutPlane && (
        <>
          <button type="button" onClick={() => { onCutPlane(); onClose(); }}>
            Cortar por plano...
          </button>
          {canCreateJoint && (
            <button type="button" onClick={() => { onCreateJoint(); onClose(); }}>
              Unión entre piezas...
            </button>
          )}
          <div className="menu-sep" />
        </>
      )}
      {canOpenSolidTools && (
        <>
          <button type="button" onClick={() => { onOpenSolidTools(); onClose(); }}>
            Herramientas de sólidos...
          </button>
          <div className="menu-sep" />
        </>
      )}
      {(selectionCount > 0 || menu.faceId || menu.edgeId || menu.guideId || menu.dimensionId) && (
        <>
          <button type="button" onClick={() => { onDelete(); onClose(); }}>
            {selectionCount > 1 ? `Borrar selección (${selectionCount})` : 'Borrar'}
          </button>
          <div className="menu-sep" />
        </>
      )}
      <button type="button" onClick={() => { onZoomExtents(); onClose(); }}>
        Ver todo (Zoom Extensión)
      </button>
    </div>
  );
};
