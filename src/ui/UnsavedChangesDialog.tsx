import React, { useEffect } from 'react';

interface UnsavedChangesDialogProps {
  open: boolean;
  fileName: string;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

/**
 * Pregunta qué hacer con los cambios sin guardar antes de descartar el modelo
 * actual (por ejemplo, al crear uno nuevo con Archivo > Nuevo).
 */
export const UnsavedChangesDialog: React.FC<UnsavedChangesDialogProps> = ({
  open,
  fileName,
  onSave,
  onDiscard,
  onCancel,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="dialog-backdrop">
      <div className="unsaved-dialog" role="dialog" aria-modal="true" aria-labelledby="unsaved-title">
        <h2 id="unsaved-title">¿Guardar los cambios?</h2>
        <p>
          El modelo «{fileName}» tiene cambios sin guardar. Si creas uno nuevo, esos cambios se
          perderán.
        </p>
        <div className="unsaved-dialog-actions">
          <button type="button" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="danger" onClick={onDiscard}>
            No guardar
          </button>
          <button type="button" className="primary" onClick={onSave} autoFocus>
            Guardar
          </button>
        </div>
      </div>
    </div>
  );
};
