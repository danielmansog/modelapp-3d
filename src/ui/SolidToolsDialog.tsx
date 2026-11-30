import React, { useEffect, useState } from 'react';
import type { SolidOperation } from '../engine/solidTools';

export interface SolidGroupOption {
  id: string;
  name: string;
}

interface SolidToolsDialogProps {
  open: boolean;
  groups: SolidGroupOption[];
  initialTargetId?: string;
  error?: string | null;
  onClose: () => void;
  onRun: (
    operation: SolidOperation,
    targetGroupId: string,
    cutterGroupId: string
  ) => void;
}

export const SolidToolsDialog: React.FC<SolidToolsDialogProps> = ({
  open,
  groups,
  initialTargetId,
  error,
  onClose,
  onRun,
}) => {
  const [targetId, setTargetId] = useState('');
  const [cutterId, setCutterId] = useState('');
  const groupIdsKey = groups.map((group) => group.id).join('|');

  useEffect(() => {
    if (!open) return;
    const ids = groups.map((group) => group.id);
    const preferredTarget =
      initialTargetId && ids.includes(initialTargetId) ? initialTargetId : ids[0] || '';
    setTargetId(preferredTarget);
    setCutterId(ids.find((id) => id !== preferredTarget) || '');
    // Sólo reiniciar al abrir o cambiar la lista de objetos, no en cada render del padre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, groupIdsKey, initialTargetId]);

  const changeTarget = (id: string) => {
    setTargetId(id);
    if (cutterId === id) {
      setCutterId(groups.find((group) => group.id !== id)?.id || '');
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const pairValid = Boolean(targetId && cutterId && targetId !== cutterId);
  const canUnion = groups.length >= 2;
  const targetName = groups.find((group) => group.id === targetId)?.name || 'el objeto';
  const cutterName = groups.find((group) => group.id === cutterId)?.name || 'el cortador';

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="solid-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="solid-tools-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="solid-tools-title">Herramientas de sólidos</h2>
        <p>
          Operan sobre objetos cerrados. Unir usa todos los objetos seleccionados. El resto de
          operaciones usan el objeto principal y el cortador que elijas aquí.
        </p>

        <div className="solid-dialog-selects">
          <label>
            <span>Objeto principal (se conserva)</span>
            <select value={targetId} onChange={(e) => changeTarget(e.target.value)}>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Objeto cortador</span>
            <select value={cutterId} onChange={(e) => setCutterId(e.target.value)}>
              {groups.map((group) => (
                <option key={group.id} value={group.id} disabled={group.id === targetId}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="solid-dialog-grid">
          <button
            type="button"
            disabled={!canUnion}
            onClick={() => onRun('union', targetId, cutterId)}
          >
            <strong>Unir</strong>
            <span>Envolvente exterior sin caras interiores</span>
          </button>
          <button
            type="button"
            disabled={!pairValid}
            onClick={() => onRun('subtract', targetId, cutterId)}
          >
            <strong>Restar</strong>
            <span>Quita «{cutterName}» de «{targetName}»</span>
          </button>
          <button
            type="button"
            disabled={!pairValid}
            onClick={() => onRun('trim', targetId, cutterId)}
          >
            <strong>Recortar</strong>
            <span>Resta, pero conserva el cortador</span>
          </button>
          <button
            type="button"
            disabled={!pairValid}
            onClick={() => onRun('intersect', targetId, cutterId)}
          >
            <strong>Intersecar</strong>
            <span>Sólo el volumen común</span>
          </button>
          <button
            type="button"
            className="wide"
            disabled={!pairValid}
            onClick={() => onRun('split', targetId, cutterId)}
          >
            <strong>Dividir</strong>
            <span>Separa el resto de cada objeto y la intersección en objetos distintos</span>
          </button>
        </div>

        {error && <div className="solid-dialog-error">{error}</div>}

        <div className="solid-dialog-actions">
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
};
